-- Privilege matrix check (read-only). Returns one row per violation; an
-- EMPTY result means the database matches the least-privilege allowlist.
--
-- Run locally:     npx supabase db query --local  -f supabase/tests/security/privilege_matrix.sql
-- Run (read-only): npx supabase db query --linked -f supabase/tests/security/privilege_matrix.sql
--
-- When a feature legitimately needs a new client privilege, add it to the
-- allowlist below in the same change as the migration that grants it.

WITH
table_allow(obj, role, priv) AS (
  VALUES
    ('transactions', 'authenticated', 'SELECT'), ('transactions', 'authenticated', 'INSERT'),
    ('transactions', 'authenticated', 'UPDATE'), ('transactions', 'authenticated', 'DELETE'),
    ('budgets', 'authenticated', 'SELECT'), ('budgets', 'authenticated', 'INSERT'),
    ('budgets', 'authenticated', 'UPDATE'), ('budgets', 'authenticated', 'DELETE'),
    ('categories', 'authenticated', 'SELECT'), ('categories', 'authenticated', 'INSERT'),
    ('profiles', 'authenticated', 'SELECT'), ('profiles', 'authenticated', 'UPDATE'),
    ('notification_preferences', 'authenticated', 'SELECT'),
    ('notification_preferences', 'authenticated', 'INSERT'),
    ('notification_preferences', 'authenticated', 'UPDATE'),
    ('notifications', 'authenticated', 'SELECT'),
    ('v_tx_search', 'authenticated', 'SELECT')
),
column_update_allow(obj, col) AS (
  VALUES ('notifications', 'read_at'), ('notifications', 'dismissed_at')
),
function_allow(fn) AS (
  VALUES
    ('accept_friend_request'), ('accept_split_expense'), ('budgets_progress'),
    ('consume_reauth_attempt'), ('consume_receipt_scan_quota'), ('dashboard_summary'), ('decline_friend_request'),
    ('decline_split_expense'), ('get_incoming_friend_request_count'), ('is_valid_tz'),
    ('list_friends'), ('list_incoming_friend_requests'), ('remove_friend'),
    ('reports_summary'), ('search_nexali_users'), ('send_friend_request'),
    ('submit_split_expense'), ('transaction_category_counts'),
    ('transactions_activity_summary'), ('update_user_settings')
),
roles(role) AS (VALUES ('anon'), ('authenticated')),
privs(priv) AS (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')),
rels AS (
  SELECT c.oid, c.relname FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p')
),
table_actual AS (
  SELECT r.relname AS obj, ro.role, p.priv
  FROM rels r CROSS JOIN roles ro CROSS JOIN privs p
  WHERE has_table_privilege(ro.role, r.oid, p.priv)
),
table_violations AS (
  SELECT 'table: unexpected privilege' AS kind, a.obj, a.role, a.priv FROM table_actual a
  WHERE NOT EXISTS (SELECT 1 FROM table_allow t WHERE t.obj = a.obj AND t.role = a.role AND t.priv = a.priv)
    -- table-level UPDATE is never expected where only column UPDATE is allowed
  UNION ALL
  SELECT 'table: missing privilege', t.obj, t.role, t.priv FROM table_allow t
  WHERE NOT EXISTS (SELECT 1 FROM table_actual a WHERE a.obj = t.obj AND a.role = t.role AND a.priv = t.priv)
),
column_violations AS (
  SELECT 'column: unexpected UPDATE' AS kind, c.relname || '.' || att.attname AS obj, ro.role, 'UPDATE' AS priv
  FROM rels c
  JOIN pg_attribute att ON att.attrelid = c.oid AND att.attnum > 0 AND NOT att.attisdropped
  CROSS JOIN roles ro
  WHERE has_column_privilege(ro.role, c.oid, att.attnum, 'UPDATE')
    AND NOT has_table_privilege(ro.role, c.oid, 'UPDATE')
    AND NOT (ro.role = 'authenticated' AND EXISTS (
      SELECT 1 FROM column_update_allow u WHERE u.obj = c.relname AND u.col = att.attname))
  UNION ALL
  SELECT 'column: missing UPDATE', u.obj || '.' || u.col, 'authenticated', 'UPDATE'
  FROM column_update_allow u
  WHERE NOT has_column_privilege('authenticated', ('public.' || u.obj)::regclass, u.col, 'UPDATE')
),
fns AS (
  SELECT p.oid, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
),
function_violations AS (
  SELECT 'function: unexpected EXECUTE' AS kind, f.proname AS obj, ro.role, 'EXECUTE' AS priv
  FROM fns f CROSS JOIN roles ro
  WHERE has_function_privilege(ro.role, f.oid, 'EXECUTE')
    AND NOT (ro.role = 'authenticated' AND f.proname IN (SELECT fn FROM function_allow))
  UNION ALL
  SELECT 'function: missing EXECUTE', fa.fn, 'authenticated', 'EXECUTE'
  FROM function_allow fa
  WHERE NOT EXISTS (
    SELECT 1 FROM fns f WHERE f.proname = fa.fn AND has_function_privilege('authenticated', f.oid, 'EXECUTE'))
),
rls_violations AS (
  SELECT 'table: RLS disabled' AS kind, c.relname AS obj, '-' AS role, '-' AS priv
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND NOT c.relrowsecurity
),
definer_violations AS (
  SELECT 'function: SECURITY DEFINER without search_path' AS kind, p.proname AS obj, '-' AS role, '-' AS priv
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
    AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%')
),
view_violations AS (
  SELECT 'view: not security_invoker' AS kind, c.relname AS obj, '-' AS role, '-' AS priv
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
    AND NOT coalesce(c.reloptions @> ARRAY['security_invoker=on'] OR c.reloptions @> ARRAY['security_invoker=true'], false)
)
SELECT * FROM table_violations
UNION ALL SELECT * FROM column_violations
UNION ALL SELECT * FROM function_violations
UNION ALL SELECT * FROM rls_violations
UNION ALL SELECT * FROM definer_violations
UNION ALL SELECT * FROM view_violations
ORDER BY 1, 2, 3, 4;
