-- Receipt scanning: per-user daily quota for the scan-receipt Edge Function.
--
-- Every scan is a paid AWS Textract AnalyzeExpense call, so each user gets
-- a fixed number of scans per UTC day. The counter is only reachable
-- through consume_receipt_scan_quota(): RLS is enabled with no policies and
-- no table grant to anon/authenticated, matching the RPC-only surface used
-- by the Split Expenses tables.
--
-- Identity comes only from auth.uid(); the function takes no user id and
-- no limit parameter, so calling it directly can only ever spend the
-- caller's own quota.
--
-- Account deletion: user_id cascades from auth.users, so rows are removed
-- when the delete-user Edge Function deletes the auth user. Nothing here is
-- financial data, so delete_user_everything() is not changed.

CREATE TABLE IF NOT EXISTS "public"."receipt_scan_usage" (
  "user_id" "uuid" NOT NULL REFERENCES "auth"."users"("id") ON DELETE CASCADE,
  "usage_date" "date" NOT NULL,
  "scan_count" integer NOT NULL DEFAULT 0 CHECK ("scan_count" >= 0),
  PRIMARY KEY ("user_id", "usage_date")
);

ALTER TABLE "public"."receipt_scan_usage" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."receipt_scan_usage" FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION "public"."consume_receipt_scan_quota"()
RETURNS "jsonb"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_limit constant integer := 30;
  v_today date := (now() AT TIME ZONE 'utc')::date;
  v_count integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  -- Atomic check-and-increment: the conditional DO UPDATE makes concurrent
  -- scans unable to push the count past the limit.
  INSERT INTO public.receipt_scan_usage (user_id, usage_date, scan_count)
  VALUES (v_uid, v_today, 1)
  ON CONFLICT (user_id, usage_date) DO UPDATE
    SET scan_count = public.receipt_scan_usage.scan_count + 1
    WHERE public.receipt_scan_usage.scan_count < v_limit
  RETURNING scan_count INTO v_count;

  -- Keep only recent history for this user.
  DELETE FROM public.receipt_scan_usage
  WHERE user_id = v_uid AND usage_date < v_today - 30;

  IF v_count IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'remaining', 0, 'limit', v_limit);
  END IF;

  RETURN jsonb_build_object('allowed', true, 'remaining', v_limit - v_count, 'limit', v_limit);
END;
$$;

REVOKE ALL ON FUNCTION "public"."consume_receipt_scan_quota"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."consume_receipt_scan_quota"() FROM "anon";
GRANT EXECUTE ON FUNCTION "public"."consume_receipt_scan_quota"() TO "authenticated";
