-- Security review hardening (2026-12-15).
--
--   SEC-26  Split Expenses input limits. Split text is shown to the other
--           participants, so it is bounded like the S3 limits on other
--           tables: receipt merchant <= 120 chars (same as transactions,
--           where it is copied), item description <= 200 chars. The
--           submit_split_expense wrapper also bounds the payload: <= 256 KB,
--           <= 20 participants, <= 20 receipts, <= 200 items and <= 20
--           adjustments per receipt. Production data checked first (largest:
--           9-char merchant, 21-char description, 3 items).
--   SEC-28  reports_summary: p_months_count capped at 60. Body otherwise
--           identical to 20260915000000_financial_aggregate_functions.sql.

-- ---------------------------------------------------------------------------
-- SEC-26: text length constraints
-- ---------------------------------------------------------------------------
ALTER TABLE "public"."split_receipts"
  ADD CONSTRAINT "split_receipts_merchant_length" CHECK ("merchant" IS NULL OR char_length("merchant") <= 120) NOT VALID;
ALTER TABLE "public"."split_receipts" VALIDATE CONSTRAINT "split_receipts_merchant_length";

ALTER TABLE "public"."split_receipt_items"
  ADD CONSTRAINT "split_receipt_items_description_length" CHECK (char_length("description") <= 200) NOT VALID;
ALTER TABLE "public"."split_receipt_items" VALIDATE CONSTRAINT "split_receipt_items_description_length";

-- ---------------------------------------------------------------------------
-- SEC-26: payload bounds, checked in the throttled wrapper (S4) before the
-- rate limit is spent and before any row is written.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "public"."submit_split_expense"("p_payload" "jsonb")
RETURNS "jsonb"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
DECLARE
  v_receipt jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'submit_split_expense requires an authenticated user';
  END IF;

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Invalid split expense' USING ERRCODE = '22023';
  END IF;
  IF octet_length(p_payload::text) > 262144 THEN
    RAISE EXCEPTION 'This split expense is too large' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_payload->'participants') = 'array' AND jsonb_array_length(p_payload->'participants') > 20 THEN
    RAISE EXCEPTION 'A split expense can have at most 20 people' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_payload->'receipts') = 'array' THEN
    IF jsonb_array_length(p_payload->'receipts') > 20 THEN
      RAISE EXCEPTION 'A split expense can have at most 20 receipts' USING ERRCODE = '22023';
    END IF;
    FOR v_receipt IN SELECT value FROM jsonb_array_elements(p_payload->'receipts') LOOP
      IF jsonb_typeof(v_receipt->'items') = 'array' AND jsonb_array_length(v_receipt->'items') > 200 THEN
        RAISE EXCEPTION 'A receipt can have at most 200 items' USING ERRCODE = '22023';
      END IF;
      IF jsonb_typeof(v_receipt->'adjustments') = 'array' AND jsonb_array_length(v_receipt->'adjustments') > 20 THEN
        RAISE EXCEPTION 'A receipt can have at most 20 adjustments' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;

  PERFORM public._consume_rate_limit('split_submit_hour', 30, interval '1 hour');
  PERFORM public._consume_rate_limit('split_submit_day', 200, interval '1 day');
  RETURN public._submit_split_expense_unthrottled(p_payload);
END;
$$;

ALTER FUNCTION "public"."submit_split_expense"("jsonb") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."submit_split_expense"("jsonb") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."submit_split_expense"("jsonb") TO "authenticated";

-- ---------------------------------------------------------------------------
-- SEC-28: reports_summary month cap
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reports_summary(p_months_count int, p_category_name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_tz text;
  v_now timestamptz := now();
  v_current_month_start timestamptz;
  v_range_start timestamptz;
  v_range_end timestamptz;
  v_prev_range_start timestamptz;
  v_prev_range_end timestamptz;
  v_local_range_start timestamp;
  v_totals jsonb;
  v_previous_totals jsonb;
  v_monthly_buckets jsonb;
  v_category_totals jsonb;
  v_previous_category_totals jsonb;
  v_category_names jsonb;
  v_budgets_in_range jsonb;
  v_total_range_expenses numeric;
  v_total_prev_expenses numeric;
  v_has_any_transactions boolean;
BEGIN
  -- Upper bound added by the 2026-12-15 security review (SEC-28): the app
  -- asks for 1-12 months; a huge value would build that many buckets.
  IF p_months_count IS NULL OR p_months_count < 1 OR p_months_count > 60 THEN
    RAISE EXCEPTION 'p_months_count must be between 1 and 60';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'totals', jsonb_build_object('income', 0, 'expenses', 0, 'net', 0),
      'previousTotals', jsonb_build_object('income', 0, 'expenses', 0, 'net', 0),
      'monthlyBuckets', '[]'::jsonb,
      'categoryTotals', '[]'::jsonb,
      'previousCategoryTotals', '[]'::jsonb,
      'categoryNames', '[]'::jsonb,
      'budgetsInRange', '[]'::jsonb,
      'rangeStart', now(),
      'rangeEnd', now(),
      'hasAnyTransactionsEver', false
    );
  END IF;

  SELECT COALESCE(p.timezone, 'UTC') INTO v_tz FROM public.profiles p WHERE p.id = v_uid;
  v_tz := COALESCE(v_tz, 'UTC');

  v_current_month_start := date_trunc('month', v_now AT TIME ZONE v_tz) AT TIME ZONE v_tz;
  v_range_end := v_current_month_start + interval '1 month';
  v_range_start := v_current_month_start - (p_months_count - 1) * interval '1 month';
  v_prev_range_end := v_range_start;
  v_prev_range_start := v_range_start - p_months_count * interval '1 month';
  v_local_range_start := v_range_start AT TIME ZONE v_tz;

  SELECT jsonb_build_object(
    'income', COALESCE(SUM(t.amount) FILTER (WHERE c.type = 'income'), 0),
    'expenses', COALESCE(SUM(t.amount) FILTER (WHERE c.type = 'expense'), 0),
    'net', COALESCE(SUM(t.amount) FILTER (WHERE c.type = 'income'), 0)
         - COALESCE(SUM(t.amount) FILTER (WHERE c.type = 'expense'), 0)
  ) INTO v_totals
  FROM public.transactions t
  JOIN public.categories c ON c.id = t.category_id
  WHERE t.user_id = v_uid AND t.occurred_at >= v_range_start AND t.occurred_at < v_range_end;

  SELECT jsonb_build_object(
    'income', COALESCE(SUM(t.amount) FILTER (WHERE c.type = 'income'), 0),
    'expenses', COALESCE(SUM(t.amount) FILTER (WHERE c.type = 'expense'), 0),
    'net', COALESCE(SUM(t.amount) FILTER (WHERE c.type = 'income'), 0)
         - COALESCE(SUM(t.amount) FILTER (WHERE c.type = 'expense'), 0)
  ) INTO v_previous_totals
  FROM public.transactions t
  JOIN public.categories c ON c.id = t.category_id
  WHERE t.user_id = v_uid AND t.occurred_at >= v_prev_range_start AND t.occurred_at < v_prev_range_end;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'year', extract(year FROM gs.bucket_start)::int,
      'month', extract(month FROM gs.bucket_start)::int,
      'income', COALESCE(agg.income, 0),
      'expenses', COALESCE(agg.expenses, 0)
    ) ORDER BY gs.bucket_start), '[]'::jsonb)
  INTO v_monthly_buckets
  FROM generate_series(v_local_range_start, v_local_range_start + (p_months_count - 1) * interval '1 month', interval '1 month') AS gs(bucket_start)
  LEFT JOIN (
    SELECT
      date_trunc('month', t.occurred_at AT TIME ZONE v_tz) AS local_month,
      SUM(t.amount) FILTER (WHERE c.type = 'income') AS income,
      SUM(t.amount) FILTER (WHERE c.type = 'expense') AS expenses
    FROM public.transactions t
    JOIN public.categories c ON c.id = t.category_id
    WHERE t.user_id = v_uid AND t.occurred_at >= v_range_start AND t.occurred_at < v_range_end
    GROUP BY 1
  ) agg ON agg.local_month = gs.bucket_start;

  SELECT COALESCE(SUM(t.amount), 0) INTO v_total_range_expenses
  FROM public.transactions t
  JOIN public.categories c ON c.id = t.category_id
  WHERE t.user_id = v_uid AND c.type = 'expense' AND t.occurred_at >= v_range_start AND t.occurred_at < v_range_end;

  SELECT COALESCE(SUM(t.amount), 0) INTO v_total_prev_expenses
  FROM public.transactions t
  JOIN public.categories c ON c.id = t.category_id
  WHERE t.user_id = v_uid AND c.type = 'expense' AND t.occurred_at >= v_prev_range_start AND t.occurred_at < v_prev_range_end;

  -- categoryTotals/previousCategoryTotals: p_category_name (when given)
  -- narrows which category ROWS are returned, but the percent denominator
  -- always stays the period's TOTAL expenses across every category -- this
  -- matches src/lib/financialAnalytics.ts's expenseCategoryTotals() exactly.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', sub.id, 'label', sub.label, 'amount', sub.amount, 'count', sub.cnt,
      'percent', CASE WHEN v_total_range_expenses > 0 THEN round(sub.amount / v_total_range_expenses * 100, 4) ELSE 0 END
    ) ORDER BY sub.amount DESC, sub.label ASC), '[]'::jsonb)
  INTO v_category_totals
  FROM (
    SELECT c.id, c.name AS label, SUM(t.amount) AS amount, COUNT(*) AS cnt
    FROM public.transactions t
    JOIN public.categories c ON c.id = t.category_id
    WHERE t.user_id = v_uid AND c.type = 'expense' AND t.occurred_at >= v_range_start AND t.occurred_at < v_range_end
      AND (p_category_name IS NULL OR p_category_name = 'All Categories' OR c.name = p_category_name)
    GROUP BY c.id, c.name
  ) sub;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', sub.id, 'label', sub.label, 'amount', sub.amount, 'count', sub.cnt,
      'percent', CASE WHEN v_total_prev_expenses > 0 THEN round(sub.amount / v_total_prev_expenses * 100, 4) ELSE 0 END
    ) ORDER BY sub.amount DESC, sub.label ASC), '[]'::jsonb)
  INTO v_previous_category_totals
  FROM (
    SELECT c.id, c.name AS label, SUM(t.amount) AS amount, COUNT(*) AS cnt
    FROM public.transactions t
    JOIN public.categories c ON c.id = t.category_id
    WHERE t.user_id = v_uid AND c.type = 'expense' AND t.occurred_at >= v_prev_range_start AND t.occurred_at < v_prev_range_end
      AND (p_category_name IS NULL OR p_category_name = 'All Categories' OR c.name = p_category_name)
    GROUP BY c.id, c.name
  ) sub;

  SELECT COALESCE(jsonb_agg(DISTINCT c.name ORDER BY c.name), '[]'::jsonb) INTO v_category_names
  FROM public.transactions t
  JOIN public.categories c ON c.id = t.category_id
  WHERE t.user_id = v_uid AND c.type = 'expense';

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'categoryId', sub.category_id,
      'year', extract(year FROM sub.local_month)::int,
      'month', extract(month FROM sub.local_month)::int,
      'spent', sub.spent
    )), '[]'::jsonb)
  INTO v_budgets_in_range
  FROM (
    SELECT t.category_id, date_trunc('month', t.occurred_at AT TIME ZONE v_tz) AS local_month, SUM(t.amount) AS spent
    FROM public.transactions t
    JOIN public.categories c ON c.id = t.category_id
    WHERE t.user_id = v_uid AND c.type = 'expense' AND t.occurred_at >= v_range_start AND t.occurred_at < v_range_end
    GROUP BY t.category_id, date_trunc('month', t.occurred_at AT TIME ZONE v_tz)
  ) sub;

  -- hasAnyTransactionsEver: a real all-time existence check (cheap -- an
  -- index-backed EXISTS, not a full scan), independent of the selected
  -- period -- lets the client tell "brand-new user, truly zero history"
  -- apart from "this user has history, just none in the selected window",
  -- which is a real product distinction (an empty state vs. real all-zero
  -- charts) the previous client-side implementation also preserved.
  SELECT EXISTS(SELECT 1 FROM public.transactions t WHERE t.user_id = v_uid) INTO v_has_any_transactions;

  -- rangeStart/rangeEnd: the exact half-open instant bounds this function
  -- used, so a client-side bounded export query (fetchAllTransactionsWithFilters)
  -- can reuse the IDENTICAL range instead of recomputing it independently
  -- and risking drift from the server's own timezone-aware computation.
  RETURN jsonb_build_object(
    'totals', v_totals,
    'previousTotals', v_previous_totals,
    'monthlyBuckets', v_monthly_buckets,
    'categoryTotals', v_category_totals,
    'previousCategoryTotals', v_previous_category_totals,
    'categoryNames', v_category_names,
    'budgetsInRange', v_budgets_in_range,
    'rangeStart', v_range_start,
    'rangeEnd', v_range_end,
    'hasAnyTransactionsEver', v_has_any_transactions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reports_summary(int, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reports_summary(int, text) TO authenticated;
