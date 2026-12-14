-- Security phase S1: least-privilege grants (fixes SEC-01, SEC-02, SEC-16, SEC-24;
-- SEC-17 is closed functionally because profiles no longer grant DELETE).
--
-- Problem: Supabase's default privileges give `anon` and `authenticated`
-- ALL privileges (including TRUNCATE) on every table and EXECUTE on every
-- function created in `public`. Earlier migrations only ran
-- `REVOKE ... FROM PUBLIC`, which does not undo those direct grants. As a
-- result, internal SECURITY DEFINER helpers (_compute_split_settlements,
-- _split_expense_summary) were callable by anyone through the Data API
-- (verified 2026-12-14, docs/security/SECURITY_AUDIT.md SEC-01).
--
-- Approach: deny by default, then grant back exactly what the app uses
-- (inventory of every `.from()` / `.rpc()` call in src/ and the Edge
-- Functions, 2026-12-14). Row-level security is unchanged and still
-- enforces per-row ownership; these grants decide which operations can
-- reach RLS at all.
--
-- What does NOT change:
--   * service_role privileges (Edge Functions), postgres ownership.
--   * RLS policies, function bodies.
--   * Trigger functions keep working: EXECUTE is checked when a trigger is
--     created, not each time it fires.
--   * SECURITY DEFINER RPCs still read and write the split/friends tables as
--     their owner, so those tables need no client grants.
--
-- Rollback (if a missed call path breaks): add a forward migration that
-- grants the specific missing privilege. Do not restore blanket grants.

-- ============================================================================
-- 1. New objects start closed.
-- ============================================================================
-- Supabase grants these per-schema by default; remove them.
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON FUNCTIONS FROM "anon", "authenticated";
-- PostgreSQL's built-in default grants EXECUTE on new functions to PUBLIC
-- (inherited by anon/authenticated). A per-schema command cannot revoke a
-- global default, so this one is global for objects created by postgres.
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- ============================================================================
-- 2. Remove all existing client privileges in public.
-- ============================================================================
REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM "anon", "authenticated";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA "public" FROM "anon", "authenticated";
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA "public" FROM PUBLIC, "anon", "authenticated";

-- ============================================================================
-- 3. Grant back exactly what signed-in users need. anon gets nothing.
-- ============================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."transactions" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."budgets" TO "authenticated";
GRANT SELECT, INSERT ON TABLE "public"."categories" TO "authenticated";
GRANT SELECT, UPDATE ON TABLE "public"."profiles" TO "authenticated";
GRANT SELECT, INSERT, UPDATE ON TABLE "public"."notification_preferences" TO "authenticated";
GRANT SELECT ON TABLE "public"."notifications" TO "authenticated";
-- Only marking read / dismissing is a client action (SEC-16).
GRANT UPDATE ("read_at", "dismissed_at") ON TABLE "public"."notifications" TO "authenticated";
GRANT SELECT ON TABLE "public"."v_tx_search" TO "authenticated";

-- Identity sequences for client INSERTs.
GRANT USAGE ON SEQUENCE "public"."transactions_id_seq" TO "authenticated";
GRANT USAGE ON SEQUENCE "public"."budgets_id_seq" TO "authenticated";
GRANT USAGE ON SEQUENCE "public"."categories_id_seq" TO "authenticated";

-- Client-callable functions. Every one either runs as the caller (RLS
-- applies) or is SECURITY DEFINER with auth.uid() identity and null
-- rejection. Deliberately NOT granted: _compute_split_settlements,
-- _split_expense_summary, _can_view_split* (only used by split-table
-- policies, and those tables have no client grants), delete_user_everything
-- (service_role only), evaluate_budget_notifications, and trigger functions.
DO $grant$
DECLARE
  v_names text[] := ARRAY[
    'accept_friend_request', 'accept_split_expense', 'budgets_progress',
    'consume_receipt_scan_quota', 'dashboard_summary', 'decline_friend_request',
    'decline_split_expense', 'get_incoming_friend_request_count',
    'is_valid_tz', -- called by update_user_settings, which runs as the caller
    'list_friends', 'list_incoming_friend_requests', 'remove_friend',
    'reports_summary', 'search_nexali_users', 'send_friend_request',
    'submit_split_expense', 'transaction_category_counts',
    'transactions_activity_summary', 'update_user_settings'
  ];
  v_name text;
  v_fn regprocedure;
  v_found int;
BEGIN
  FOREACH v_name IN ARRAY v_names LOOP
    v_found := 0;
    FOR v_fn IN
      SELECT p.oid::regprocedure FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v_name
    LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_fn);
      v_found := v_found + 1;
    END LOOP;
    IF v_found = 0 THEN
      RAISE EXCEPTION 'least_privilege_grants: expected function public.% does not exist', v_name;
    END IF;
  END LOOP;
END
$grant$;
