-- Split Expenses: split tax, tips, fees and discounts proportionally.
--
-- Previously only item lines were split; tax/tip/fee/discount rows were
-- shown but ignored (the documented v1 limitation in
-- docs/BACKEND_AUDIT_REPORT.md §44.10). Receipts now carry those rows as
-- "adjustments", and each participant's share of them is proportional to
-- their share of the receipt's items:
--
--   share_i = sign(A) * (floor(|A| * itemShare_i / itemsSubtotal) + leftover_i)
--
-- where the leftover cents (always fewer than the number of people on the
-- receipt) go one each to participants in the order they first appear in
-- the receipt's item assignments. This exactly mirrors the frontend's
-- receiptAdjustmentShares() (src/lib/splitExpenses.ts), so the preview the
-- user approves is what gets recorded.
--
-- Effects:
--   * split_receipts.receipt_total_cents = items + adjustments (what the
--     payer is credited with), still required > 0.
--   * split_participants.allocated_total_cents includes adjustment shares,
--     so settlements and the notification's "Your share" include tax.
--   * Generated transactions (creator at submit, others at accept) are
--     item share + adjustment share, one per receipt, only when > 0.
--
-- A payload without "adjustments" behaves exactly as before. Splits that
-- were already submitted are unchanged: they have no adjustment rows, and
-- accept_split_expense() then sums item shares only, as before.
--
-- Same security discipline as the original Split Expenses migrations:
-- RLS on, no direct grants to anon/authenticated, read access only through
-- the existing _can_view_split_receipt() helper, all writes via the
-- SECURITY DEFINER RPCs below.

-- ============================================================================
-- Tables
-- ============================================================================
CREATE TABLE "public"."split_receipt_adjustments" (
    "id" "uuid" NOT NULL DEFAULT "gen_random_uuid"(),
    "receipt_id" "uuid" NOT NULL REFERENCES "public"."split_receipts"("id") ON DELETE CASCADE,
    "position" integer NOT NULL,
    "label" "text" NOT NULL,
    "amount_cents" bigint NOT NULL,
    "created_at" timestamp with time zone NOT NULL DEFAULT "now"(),
    CONSTRAINT "split_receipt_adjustments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "split_receipt_adjustments_amount_nonzero" CHECK ("amount_cents" <> 0),
    CONSTRAINT "split_receipt_adjustments_label_length" CHECK ("char_length"("label") BETWEEN 1 AND 120)
);
ALTER TABLE "public"."split_receipt_adjustments" OWNER TO "postgres";
COMMENT ON TABLE "public"."split_receipt_adjustments" IS 'Tax/tip/fee (positive) and discount (negative) lines on a split receipt, split proportionally to item shares.';

CREATE INDEX "split_receipt_adjustments_receipt_idx" ON "public"."split_receipt_adjustments" ("receipt_id", "position");

ALTER TABLE "public"."split_receipt_adjustments" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."split_receipt_adjustments" FROM PUBLIC;
GRANT ALL ON TABLE "public"."split_receipt_adjustments" TO "service_role";

CREATE TABLE "public"."split_adjustment_allocations" (
    "id" "uuid" NOT NULL DEFAULT "gen_random_uuid"(),
    "receipt_id" "uuid" NOT NULL REFERENCES "public"."split_receipts"("id") ON DELETE CASCADE,
    "user_id" "uuid" NOT NULL REFERENCES "auth"."users"("id") ON DELETE CASCADE,
    "share_cents" bigint NOT NULL,
    CONSTRAINT "split_adjustment_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "split_adjustment_allocations_share_nonzero" CHECK ("share_cents" <> 0),
    CONSTRAINT "split_adjustment_allocations_unique_pair" UNIQUE ("receipt_id", "user_id")
);
ALTER TABLE "public"."split_adjustment_allocations" OWNER TO "postgres";
COMMENT ON TABLE "public"."split_adjustment_allocations" IS 'Authoritative per-participant share of one receipt''s net tax/tip/fee/discount, in integer cents, server-computed. SUM(share_cents) per receipt equals SUM(split_receipt_adjustments.amount_cents) for that receipt.';

CREATE INDEX "split_adjustment_allocations_user_idx" ON "public"."split_adjustment_allocations" ("user_id");

ALTER TABLE "public"."split_adjustment_allocations" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."split_adjustment_allocations" FROM PUBLIC;
GRANT ALL ON TABLE "public"."split_adjustment_allocations" TO "service_role";

CREATE POLICY "Users can view adjustments on receipts in splits they can view" ON "public"."split_receipt_adjustments"
    FOR SELECT USING ("public"."_can_view_split_receipt"("receipt_id"));

CREATE POLICY "Users can view adjustment allocations in splits they can view" ON "public"."split_adjustment_allocations"
    FOR SELECT USING ("public"."_can_view_split_receipt"("receipt_id"));

COMMENT ON TABLE "public"."split_receipts" IS 'One row per receipt in a split. receipt_total_cents is the amount being split: item line totals plus tax/tip/fee and minus discounts (split_receipt_adjustments).';

-- ============================================================================
-- RPCs (CREATE OR REPLACE of the originals in
-- 20260921000200_split_expenses_rpcs.sql; only the adjustment handling is new)
-- ============================================================================

CREATE OR REPLACE FUNCTION "public"."submit_split_expense"("p_payload" "jsonb")
RETURNS "jsonb"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_idempotency_key uuid;
  v_currency text;
  v_creator_currency text;
  v_existing_id uuid;
  v_split_id uuid;
  v_participants jsonb;
  v_participant jsonb;
  v_participant_ids uuid[] := '{}';
  v_participant_id uuid;
  v_creator_included boolean := false;
  v_other_count int := 0;
  v_status text;
  v_receipts jsonb;
  v_receipt jsonb;
  v_receipt_id uuid;
  v_items jsonb;
  v_item jsonb;
  v_item_id uuid;
  v_category record;
  v_receipt_items_sum bigint;
  v_receipt_total bigint;
  v_participant_ids_in_item uuid[];
  v_n int;
  v_assignment_type text;
  v_payer uuid;
  v_receipt_date date;
  v_position int;
  v_creator_name text;
  v_creator_tx_count int := 0;
  v_gen_row record;
  v_tx_id integer;
  v_occurred_at timestamptz;
  v_target_tz text;
  v_now timestamptz := now();
  -- Tax/tip/fee/discount ("adjustment") handling, added 2026-12-14.
  v_adjustments jsonb;
  v_adjustment jsonb;
  v_adj_amount bigint;
  v_adj_total bigint;
  v_adj_abs bigint;
  v_adj_sign int;
  v_adj_remainder bigint;
  v_order uuid[];
  v_floors bigint[];
  v_order_uid uuid;
  v_item_share bigint;
  v_share bigint;
  v_i int;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'submit_split_expense requires an authenticated user';
  END IF;

  -- ============ Idempotency: replay check FIRST, before any validation
  -- or write, so a retried request never partially re-validates against
  -- possibly-changed state (a friend removed between attempts, etc.) --
  -- it simply returns the original result. ============
  BEGIN
    v_idempotency_key := (p_payload->>'idempotencyKey')::uuid;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'A valid idempotencyKey is required';
  END;
  IF v_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'A valid idempotencyKey is required';
  END IF;

  SELECT id INTO v_existing_id FROM public.split_expenses WHERE created_by = v_uid AND idempotency_key = v_idempotency_key;
  IF v_existing_id IS NOT NULL THEN
    RETURN public._split_expense_summary(v_existing_id);
  END IF;

  -- ============ Currency: creator's own configured currency is
  -- authoritative; the payload's currency must match it (catches a stale
  -- frontend), and every OTHER participant's configured currency must
  -- match too -- no FX conversion exists. ============
  v_currency := p_payload->>'currency';
  SELECT currency INTO v_creator_currency FROM public.profiles WHERE id = v_uid;
  IF v_currency IS NULL OR v_currency <> v_creator_currency THEN
    RAISE EXCEPTION 'Split Expenses currently requires all participants to use the same currency.';
  END IF;

  -- ============ Participants ============
  v_participants := p_payload->'participants';
  IF v_participants IS NULL OR jsonb_typeof(v_participants) <> 'array' OR jsonb_array_length(v_participants) = 0 THEN
    RAISE EXCEPTION 'At least one participant is required';
  END IF;

  FOR v_participant IN SELECT * FROM jsonb_array_elements(v_participants)
  LOOP
    BEGIN
      v_participant_id := (v_participant->>'userId')::uuid;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Every participant requires a valid userId';
    END;
    IF v_participant_id IS NULL THEN
      RAISE EXCEPTION 'Every participant requires a valid userId';
    END IF;
    IF v_participant_id = ANY(v_participant_ids) THEN
      RAISE EXCEPTION 'Duplicate participant in submission';
    END IF;
    v_participant_ids := v_participant_ids || v_participant_id;

    IF v_participant_id = v_uid THEN
      v_creator_included := true;
    ELSE
      -- Re-validated against the REAL, current friendship state --
      -- never the frontend's (possibly stale) Friends list.
      IF NOT EXISTS (
        SELECT 1 FROM public.friendships f
        WHERE f.user_one_id = LEAST(v_uid, v_participant_id) AND f.user_two_id = GREATEST(v_uid, v_participant_id)
      ) THEN
        RAISE EXCEPTION 'One or more participants are not your accepted Nexali friends';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_participant_id AND p.currency = v_creator_currency) THEN
        RAISE EXCEPTION 'Split Expenses currently requires all participants to use the same currency.';
      END IF;
      v_other_count := v_other_count + 1;
    END IF;
  END LOOP;

  IF NOT v_creator_included THEN
    RAISE EXCEPTION 'The split creator must be included as a participant exactly once';
  END IF;

  -- ============ Receipts (top-level presence check before writing anything) ============
  v_receipts := p_payload->'receipts';
  IF v_receipts IS NULL OR jsonb_typeof(v_receipts) <> 'array' OR jsonb_array_length(v_receipts) = 0 THEN
    RAISE EXCEPTION 'At least one receipt is required';
  END IF;

  -- ============ Insert split_expenses + split_participants ============
  -- Creator-only split (no other participants): no approval workflow is
  -- necessary -- immediately 'accepted'. Otherwise 'submitted' (some
  -- participants pending).
  v_status := CASE WHEN v_other_count = 0 THEN 'accepted' ELSE 'submitted' END;

  INSERT INTO public.split_expenses (created_by, currency, status, idempotency_key, submitted_at)
  VALUES (v_uid, v_currency, v_status, v_idempotency_key, v_now)
  RETURNING id INTO v_split_id;

  FOR v_participant IN SELECT * FROM jsonb_array_elements(v_participants)
  LOOP
    v_participant_id := (v_participant->>'userId')::uuid;
    v_position := COALESCE((v_participant->>'position')::int, 0);
    INSERT INTO public.split_participants (split_id, user_id, position, response_status, responded_at)
    VALUES (
      v_split_id, v_participant_id, v_position,
      -- The creator does not approve their own submission.
      CASE WHEN v_participant_id = v_uid THEN 'accepted' ELSE 'pending' END,
      CASE WHEN v_participant_id = v_uid THEN v_now ELSE NULL END
    );
  END LOOP;

  -- ============ Receipts + items + allocations ============
  FOR v_receipt IN SELECT * FROM jsonb_array_elements(v_receipts)
  LOOP
    BEGIN
      v_payer := (v_receipt->>'payerUserId')::uuid;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Each receipt requires a valid payer';
    END;
    IF v_payer IS NULL OR NOT (v_payer = ANY(v_participant_ids)) THEN
      RAISE EXCEPTION 'Each receipt''s payer must be a participant in this split';
    END IF;

    BEGIN
      v_receipt_date := (v_receipt->>'receiptDate')::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Each receipt requires a valid receipt date';
    END;
    IF v_receipt_date IS NULL THEN
      RAISE EXCEPTION 'Each receipt requires a valid receipt date';
    END IF;

    SELECT id, type, user_id INTO v_category FROM public.categories WHERE id = NULLIF(v_receipt->>'categoryId', '')::int;
    IF v_category.id IS NULL THEN
      RAISE EXCEPTION 'Selected category does not exist';
    END IF;
    IF v_category.type <> 'expense' THEN
      RAISE EXCEPTION 'Split Expenses categories must be expense categories';
    END IF;
    IF v_category.user_id IS NOT NULL THEN
      RAISE EXCEPTION 'Split Expenses requires a category available to every participant -- choose a global category';
    END IF;

    v_receipt_total := NULLIF(v_receipt->>'totalCents', '')::bigint;
    IF v_receipt_total IS NULL OR v_receipt_total <= 0 THEN
      RAISE EXCEPTION 'Each receipt requires a positive total';
    END IF;

    v_items := v_receipt->'items';
    IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
      RAISE EXCEPTION 'Each receipt requires at least one item';
    END IF;

    INSERT INTO public.split_receipts (split_id, merchant, receipt_date, category_id, receipt_total_cents, payer_user_id, position)
    VALUES (v_split_id, v_receipt->>'merchant', v_receipt_date, v_category.id, v_receipt_total, v_payer, COALESCE((v_receipt->>'position')::int, 0))
    RETURNING id INTO v_receipt_id;

    v_receipt_items_sum := 0;
    v_order := '{}';
    v_floors := '{}';

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
      v_assignment_type := v_item->>'assignmentType';
      IF v_assignment_type NOT IN ('mine', 'someone_else', 'shared') THEN
        RAISE EXCEPTION 'Invalid item assignment type';
      END IF;

      SELECT array_agg(value::uuid) INTO v_participant_ids_in_item
      FROM jsonb_array_elements_text(COALESCE(v_item->'participantIds', '[]'::jsonb));
      v_n := COALESCE(array_length(v_participant_ids_in_item, 1), 0);

      IF v_assignment_type = 'mine' THEN
        IF v_n <> 1 OR v_participant_ids_in_item[1] <> v_uid THEN
          RAISE EXCEPTION 'A "mine" item must be assigned to exactly the split creator';
        END IF;
      ELSIF v_assignment_type = 'someone_else' THEN
        IF v_n <> 1 THEN
          RAISE EXCEPTION 'A "someone_else" item must be assigned to exactly one participant';
        END IF;
      ELSIF v_assignment_type = 'shared' THEN
        IF v_n < 2 THEN
          RAISE EXCEPTION 'A "shared" item must be assigned to at least two participants';
        END IF;
        IF v_n <> (SELECT count(DISTINCT x) FROM unnest(v_participant_ids_in_item) x) THEN
          RAISE EXCEPTION 'A "shared" item cannot list the same participant twice';
        END IF;
      END IF;

      IF EXISTS (SELECT 1 FROM unnest(v_participant_ids_in_item) x WHERE NOT (x = ANY(v_participant_ids))) THEN
        RAISE EXCEPTION 'An item cannot be assigned to someone outside this split';
      END IF;

      DECLARE
        v_line_total bigint;
      BEGIN
        v_line_total := NULLIF(v_item->>'lineTotalCents', '')::bigint;
        IF v_line_total IS NULL OR v_line_total <= 0 THEN
          RAISE EXCEPTION 'Each item requires a positive line total';
        END IF;

        INSERT INTO public.split_receipt_items (receipt_id, position, description, quantity, line_total_cents, assignment_type)
        VALUES (
          v_receipt_id, COALESCE((v_item->>'position')::int, 0), COALESCE(v_item->>'description', 'Item'),
          COALESCE((v_item->>'quantity')::numeric, 1), v_line_total, v_assignment_type
        )
        RETURNING id INTO v_item_id;

        v_receipt_items_sum := v_receipt_items_sum + v_line_total;

        -- Server-authoritative deterministic equal-cents distribution:
        -- base = floor(total/n), and the first `remainder` participants
        -- IN THE EXACT ARRAY ORDER THE CLIENT SENT for this item each get
        -- one extra cent -- the SAME algorithm as the frontend's
        -- splitCentsEqually(). n=1 (mine/someone_else) degenerates to
        -- "the one participant gets the full amount", so this one
        -- INSERT...SELECT covers all three assignment types uniformly.
        INSERT INTO public.split_item_allocations (item_id, user_id, share_cents)
        SELECT
          v_item_id,
          elem.value::uuid,
          (v_line_total / v_n) + (CASE WHEN elem.ord <= (v_line_total % v_n) THEN 1 ELSE 0 END)
        FROM jsonb_array_elements_text(v_item->'participantIds') WITH ORDINALITY AS elem(value, ord);

        FOR v_order_uid IN
          SELECT elem.value::uuid
          FROM jsonb_array_elements_text(v_item->'participantIds') WITH ORDINALITY AS elem(value, ord)
          ORDER BY elem.ord
        LOOP
          IF NOT (v_order_uid = ANY(v_order)) THEN
            v_order := v_order || v_order_uid;
          END IF;
        END LOOP;
      END;
    END LOOP;

    -- ============ Tax/tip/fee (positive) and discount (negative) rows.
    -- Optional: a payload without "adjustments" behaves exactly as before. ============
    v_adjustments := COALESCE(v_receipt->'adjustments', '[]'::jsonb);
    IF jsonb_typeof(v_adjustments) <> 'array' THEN
      RAISE EXCEPTION 'Invalid tax, tip, fee or discount lines';
    END IF;

    v_adj_total := 0;
    FOR v_adjustment IN SELECT * FROM jsonb_array_elements(v_adjustments)
    LOOP
      BEGIN
        v_adj_amount := (v_adjustment->>'amountCents')::bigint;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'Each tax, tip, fee or discount line requires a whole-cent amount';
      END;
      IF v_adj_amount IS NULL OR v_adj_amount = 0 THEN
        RAISE EXCEPTION 'Each tax, tip, fee or discount line requires a non-zero amount';
      END IF;

      INSERT INTO public.split_receipt_adjustments (receipt_id, position, label, amount_cents)
      VALUES (
        v_receipt_id,
        COALESCE((v_adjustment->>'position')::int, 0),
        left(COALESCE(NULLIF(btrim(v_adjustment->>'label'), ''), 'Adjustment'), 120),
        v_adj_amount
      );
      v_adj_total := v_adj_total + v_adj_amount;
    END LOOP;

    -- receipt_total_cents is now items + adjustments (still required > 0).
    IF v_receipt_items_sum + v_adj_total <> v_receipt_total THEN
      RAISE EXCEPTION 'Receipt items, tax, tips and discounts do not add up to the receipt total';
    END IF;

    -- ============ Proportional allocation of the adjustments, identical to
    -- the frontend's receiptAdjustmentShares(): each participant gets
    -- floor(|A| * itemShare / itemsSubtotal) with A's sign, then the
    -- leftover cents (always fewer than the number of participants on this
    -- receipt, because item shares sum exactly to the items subtotal) go
    -- one each to participants in first-appearance order. ============
    IF v_adj_total <> 0 THEN
      v_adj_abs := abs(v_adj_total);
      v_adj_sign := CASE WHEN v_adj_total < 0 THEN -1 ELSE 1 END;
      v_adj_remainder := v_adj_abs;

      FOR v_i IN 1..COALESCE(array_length(v_order, 1), 0)
      LOOP
        SELECT COALESCE(sum(sia.share_cents), 0) INTO v_item_share
        FROM public.split_item_allocations sia
        JOIN public.split_receipt_items sri ON sri.id = sia.item_id
        WHERE sri.receipt_id = v_receipt_id AND sia.user_id = v_order[v_i];

        v_share := (v_adj_abs * v_item_share) / v_receipt_items_sum;
        v_floors := v_floors || v_share;
        v_adj_remainder := v_adj_remainder - v_share;
      END LOOP;

      FOR v_i IN 1..COALESCE(array_length(v_order, 1), 0)
      LOOP
        v_share := v_floors[v_i] + (CASE WHEN v_i <= v_adj_remainder THEN 1 ELSE 0 END);
        IF v_share <> 0 THEN
          INSERT INTO public.split_adjustment_allocations (receipt_id, user_id, share_cents)
          VALUES (v_receipt_id, v_order[v_i], v_adj_sign * v_share);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- ============ Participant totals: allocated (economic responsibility)
  -- and paid (sum of receipts where they were the payer). ============
  UPDATE public.split_participants sp
  SET allocated_total_cents = COALESCE((
    SELECT sum(sia.share_cents)
    FROM public.split_item_allocations sia
    JOIN public.split_receipt_items sri ON sri.id = sia.item_id
    JOIN public.split_receipts sr ON sr.id = sri.receipt_id
    WHERE sr.split_id = v_split_id AND sia.user_id = sp.user_id
  ), 0) + COALESCE((
    SELECT sum(saa.share_cents)
    FROM public.split_adjustment_allocations saa
    JOIN public.split_receipts sr ON sr.id = saa.receipt_id
    WHERE sr.split_id = v_split_id AND saa.user_id = sp.user_id
  ), 0)
  WHERE sp.split_id = v_split_id;

  UPDATE public.split_participants sp
  SET paid_total_cents = COALESCE((
    SELECT sum(sr.receipt_total_cents)
    FROM public.split_receipts sr
    WHERE sr.split_id = v_split_id AND sr.payer_user_id = sp.user_id
  ), 0)
  WHERE sp.split_id = v_split_id;

  -- Safety-net reconciliation check -- guaranteed true by construction
  -- (one payer per receipt pays exactly that receipt's total; every
  -- item's shares sum to exactly its own line total), verified rather
  -- than assumed.
  IF (SELECT sum(paid_total_cents) FROM public.split_participants WHERE split_id = v_split_id)
     <> (SELECT sum(allocated_total_cents) FROM public.split_participants WHERE split_id = v_split_id) THEN
    RAISE EXCEPTION 'Split totals do not reconcile';
  END IF;

  -- ============ Settlement computation (net across ALL receipts) ============
  PERFORM public._compute_split_settlements(v_split_id);

  -- ============ Creator's own transactions -- created immediately, in
  -- this SAME atomic submission. One transaction per receipt where the
  -- creator's allocated share > 0 (never one per item -- see the RPCs
  -- migration header). If any of this fails, the whole submission rolls
  -- back, including the split/participants/receipts/items/allocations/
  -- settlements already inserted above -- no partial submission. ============
  SELECT COALESCE(timezone, 'UTC') INTO v_target_tz FROM public.profiles WHERE id = v_uid;

  FOR v_gen_row IN
    SELECT sr.id AS receipt_id, sr.merchant, sr.receipt_date, sr.category_id, sum(s.share_cents) AS share_cents
    FROM public.split_receipts sr
    JOIN (
      SELECT sri.receipt_id, sia.share_cents
      FROM public.split_receipt_items sri
      JOIN public.split_item_allocations sia ON sia.item_id = sri.id AND sia.user_id = v_uid
      UNION ALL
      SELECT saa.receipt_id, saa.share_cents
      FROM public.split_adjustment_allocations saa
      WHERE saa.user_id = v_uid
    ) s ON s.receipt_id = sr.id
    WHERE sr.split_id = v_split_id
    GROUP BY sr.id, sr.merchant, sr.receipt_date, sr.category_id
    HAVING sum(s.share_cents) > 0
  LOOP
    IF (v_gen_row.share_cents::numeric / 100) > 99999999.99 THEN
      RAISE EXCEPTION 'Transaction amount exceeds the allowed range';
    END IF;

    -- Receipt calendar date, anchored to noon in the TARGET user's
    -- (here, the creator's own) configured timezone -- never the
    -- submitter's browser timezone -- matching Backend Part 4's
    -- established occurred_at semantics (transactionDate.ts's
    -- occurredAtFromZonedDateInput, replicated server-side here).
    v_occurred_at := (v_gen_row.receipt_date + time '12:00') AT TIME ZONE v_target_tz;

    INSERT INTO public.transactions (user_id, category_id, amount, merchant, occurred_at, note)
    VALUES (v_uid, v_gen_row.category_id, (v_gen_row.share_cents::numeric / 100), v_gen_row.merchant, v_occurred_at, 'Split expense')
    RETURNING id INTO v_tx_id;

    INSERT INTO public.split_generated_transactions (split_id, receipt_id, user_id, transaction_id)
    VALUES (v_split_id, v_gen_row.receipt_id, v_uid, v_tx_id);

    v_creator_tx_count := v_creator_tx_count + 1;
  END LOOP;

  -- ============ Notify every OTHER participant. One actionable
  -- notification per participant (never per receipt), dedupe-keyed so a
  -- retried submission (caught by the idempotency check above in the
  -- normal case) can never double-notify even in a genuine race. Shows
  -- only the recipient's OWN allocated share -- never the group's total
  -- spend or another participant's amount. ============
  SELECT full_name INTO v_creator_name FROM public.profiles WHERE id = v_uid;

  INSERT INTO public.notifications (user_id, type, title, description, dedupe_key, split_expense_id)
  SELECT
    sp.user_id,
    'split_expense',
    'Split Expense',
    COALESCE(v_creator_name, 'A friend') || ' added you to a split expense. Your share is '
      || to_char(sp.allocated_total_cents / 100.0, 'FM999999990.00') || ' ' || v_currency || '.',
    'split:' || v_split_id::text || ':participant:' || sp.user_id::text,
    v_split_id
  FROM public.split_participants sp
  WHERE sp.split_id = v_split_id AND sp.user_id <> v_uid;

  RETURN public._split_expense_summary(v_split_id);
END;
$$;
ALTER FUNCTION "public"."submit_split_expense"("p_payload" "jsonb") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."submit_split_expense"("p_payload" "jsonb") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."submit_split_expense"("p_payload" "jsonb") TO "authenticated";

CREATE OR REPLACE FUNCTION "public"."accept_split_expense"("p_split_id" "uuid")
RETURNS "jsonb"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_participant record;
  v_row record;
  v_tx_id integer;
  v_occurred_at timestamptz;
  v_target_tz text;
  v_all_accepted boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'accept_split_expense requires an authenticated user';
  END IF;

  -- The WHERE clause itself is the cross-user authorization boundary:
  -- auth.uid() = user_id is required to find any row at all -- there is
  -- no way for the creator (or anyone else) to accept on this caller's
  -- behalf.
  SELECT * INTO v_participant FROM public.split_participants WHERE split_id = p_split_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You are not a participant in this split expense';
  END IF;

  IF v_participant.response_status = 'accepted' THEN
    RETURN public._split_expense_summary(p_split_id);
  END IF;
  IF v_participant.response_status = 'declined' THEN
    RAISE EXCEPTION 'This split expense was already declined';
  END IF;

  UPDATE public.split_participants SET response_status = 'accepted', responded_at = now() WHERE id = v_participant.id;

  SELECT COALESCE(timezone, 'UTC') INTO v_target_tz FROM public.profiles WHERE id = v_uid;

  FOR v_row IN
    SELECT sr.id AS receipt_id, sr.merchant, sr.receipt_date, sr.category_id, sum(s.share_cents) AS share_cents
    FROM public.split_receipts sr
    JOIN (
      SELECT sri.receipt_id, sia.share_cents
      FROM public.split_receipt_items sri
      JOIN public.split_item_allocations sia ON sia.item_id = sri.id AND sia.user_id = v_uid
      UNION ALL
      SELECT saa.receipt_id, saa.share_cents
      FROM public.split_adjustment_allocations saa
      WHERE saa.user_id = v_uid
    ) s ON s.receipt_id = sr.id
    WHERE sr.split_id = p_split_id
    GROUP BY sr.id, sr.merchant, sr.receipt_date, sr.category_id
    HAVING sum(s.share_cents) > 0
  LOOP
    IF (v_row.share_cents::numeric / 100) > 99999999.99 THEN
      RAISE EXCEPTION 'Transaction amount exceeds the allowed range';
    END IF;

    v_occurred_at := (v_row.receipt_date + time '12:00') AT TIME ZONE v_target_tz;

    INSERT INTO public.transactions (user_id, category_id, amount, merchant, occurred_at, note)
    VALUES (v_uid, v_row.category_id, (v_row.share_cents::numeric / 100), v_row.merchant, v_occurred_at, 'Split expense')
    RETURNING id INTO v_tx_id;

    -- ON CONFLICT DO NOTHING: the real, DB-level duplicate-transaction
    -- backstop (UNIQUE(receipt_id, user_id)) -- belt-and-suspenders on
    -- top of the already-accepted early-return above.
    INSERT INTO public.split_generated_transactions (split_id, receipt_id, user_id, transaction_id)
    VALUES (p_split_id, v_row.receipt_id, v_uid, v_tx_id)
    ON CONFLICT (receipt_id, user_id) DO NOTHING;
  END LOOP;

  UPDATE public.notifications
  SET read_at = COALESCE(read_at, now()), dismissed_at = COALESCE(dismissed_at, now())
  WHERE split_expense_id = v_participant.split_id AND user_id = v_uid;

  -- Finalize once every non-creator participant has accepted -- unless
  -- someone else already declined (status stays 'needs_attention' --
  -- never silently overwritten back to 'accepted').
  SELECT NOT EXISTS (
    SELECT 1 FROM public.split_participants sp
    JOIN public.split_expenses se ON se.id = sp.split_id
    WHERE sp.split_id = p_split_id AND sp.user_id <> se.created_by AND sp.response_status <> 'accepted'
  ) INTO v_all_accepted;

  IF v_all_accepted THEN
    UPDATE public.split_expenses SET status = 'accepted' WHERE id = p_split_id AND status <> 'needs_attention';
  END IF;

  RETURN public._split_expense_summary(p_split_id);
END;
$$;
ALTER FUNCTION "public"."accept_split_expense"("p_split_id" "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."accept_split_expense"("p_split_id" "uuid") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."accept_split_expense"("p_split_id" "uuid") TO "authenticated";

-- ============================================================================
-- Account deletion: same explicit-delete discipline as the earlier Split
-- Expenses cleanup (adjustment rows on the user's own receipts cascade with
-- split_receipts; this removes their shares on other people's receipts).
-- ============================================================================
CREATE OR REPLACE FUNCTION "public"."delete_user_everything"("p_user_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'delete_user_everything can only be called by the service role';
  end if;

  delete from split_generated_transactions where user_id = p_user_id;
  delete from split_settlements            where from_user_id = p_user_id or to_user_id = p_user_id;
  delete from split_item_allocations       where user_id = p_user_id;
  delete from split_adjustment_allocations where user_id = p_user_id;
  delete from split_receipts               where payer_user_id = p_user_id;
  delete from split_participants           where user_id = p_user_id;
  delete from split_expenses               where created_by = p_user_id;
  delete from friend_requests             where sender_id = p_user_id or recipient_id = p_user_id;
  delete from friendships                 where user_one_id = p_user_id or user_two_id = p_user_id;
  delete from notifications                where user_id = p_user_id;
  delete from notification_preferences    where user_id = p_user_id;
  delete from transactions where user_id = p_user_id;
  delete from budgets      where user_id = p_user_id;
  delete from categories   where user_id = p_user_id;
  delete from profiles     where id      = p_user_id;
end;
$$;

ALTER FUNCTION "public"."delete_user_everything"("p_user_id" "uuid") OWNER TO "postgres";

REVOKE ALL ON FUNCTION "public"."delete_user_everything"("p_user_id" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."delete_user_everything"("p_user_id" "uuid") FROM "anon";
REVOKE ALL ON FUNCTION "public"."delete_user_everything"("p_user_id" "uuid") FROM "authenticated";
GRANT EXECUTE ON FUNCTION "public"."delete_user_everything"("p_user_id" "uuid") TO "service_role";
