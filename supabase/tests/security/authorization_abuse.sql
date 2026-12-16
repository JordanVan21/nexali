-- Authorization / abuse-case suite. LOCAL DATABASE ONLY.
--
--   npx supabase db query --local -f supabase/tests/security/authorization_abuse.sql
--
-- Creates two synthetic users, runs each case as the given role, and
-- compares the outcome with the expectation. Everything runs inside one
-- transaction that ALWAYS ends in an exception, so nothing persists. The
-- result is the exception message: "AUTHZ_SUITE PASS n/n" or
-- "AUTHZ_SUITE FAIL ..." with the failing cases.
--
-- Guard: refuses to run if the database already has more than 5 auth users
-- (i.e. is not a fresh local database).
--
-- Kept as a single DO statement (no explicit BEGIN): it runs in its own
-- transaction, and the closing exception rolls all of it back.

DO $suite$
DECLARE
  a uuid := '11111111-1111-4111-8111-111111111111';
  b uuid := '22222222-2222-4222-8222-222222222222';
  b_category int;
  b_tx int;
  a_notification uuid;
  r record;
  v_out text;
  v_state text;
  v_actual text;
  v_pass int := 0;
  v_total int := 0;
  v_fail text := '';
BEGIN
  IF (SELECT count(*) FROM auth.users) > 5 THEN
    RAISE EXCEPTION 'AUTHZ_SUITE refused: this does not look like a fresh local database';
  END IF;

  -- ---------- Seed (as the migration owner) ----------
  INSERT INTO auth.users (id, email, aud, role, instance_id, created_at, updated_at)
  VALUES (a, 'a@test.local', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()),
         (b, 'b@test.local', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now());
  -- handle_new_user() created both profiles if the trigger works.
  INSERT INTO public.categories (name, type, user_id) VALUES ('B private', 'expense', b) RETURNING id INTO b_category;
  INSERT INTO public.transactions (user_id, amount, occurred_at, note) VALUES (b, 42, now(), 'B secret') RETURNING id INTO b_tx;
  INSERT INTO storage.buckets (id, name, public) VALUES ('avatars', 'avatars', true) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.notifications (user_id, type, title, description)
  VALUES (a, 'system', 'Hello', 'Original') RETURNING id INTO a_notification;

  -- ---------- Cases: (name, role, actor, sql returning one text value, expected) ----------
  -- expected: a literal value, or 'ERR:<sqlstate>' for an expected error.
  FOR r IN SELECT * FROM (VALUES
    -- Trigger path (sign-up) still works
    ('signup trigger created profiles', 'postgres', a,
       format('SELECT count(*)::text FROM public.profiles WHERE id IN (%L, %L)', a, b), '2'),

    -- Legitimate app flows for a signed-in user
    ('A inserts own transaction', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.transactions (user_id, amount, occurred_at) VALUES (%L, 10, now()) RETURNING 1) SELECT count(*)::text FROM x', a), '1'),
    ('A reads own transactions via view', 'authenticated', a,
       'SELECT count(*)::text FROM public.v_tx_search', '1'),
    ('A inserts own category', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.categories (name, type, user_id) VALUES (%L, %L, %L) RETURNING 1) SELECT count(*)::text FROM x', 'Mine', 'expense', a), '1'),
    ('A inserts own budget', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.budgets (user_id, amount, month, year) VALUES (%L, 100, 1, 2026) RETURNING 1) SELECT count(*)::text FROM x', a), '1'),
    ('A updates own profile name', 'authenticated', a,
       format('WITH x AS (UPDATE public.profiles SET full_name = %L WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', 'A', a), '1'),
    ('A marks own notification read', 'authenticated', a,
       format('WITH x AS (UPDATE public.notifications SET read_at = now() WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', a_notification), '1'),
    ('A saves settings (update_user_settings -> is_valid_tz, prefs upsert)', 'authenticated', a,
       'SELECT ''ok'' FROM (SELECT public.update_user_settings(''UTC'', ''USD'', ''mdy'', ''standard'', true, false, true, true)) s', 'ok'),
    ('A loads dashboard_summary', 'authenticated', a,
       'SELECT (public.dashboard_summary() IS NOT NULL)::text', 'true'),
    ('A lists friends', 'authenticated', a,
       'SELECT count(*)::text FROM public.list_friends()', '0'),
    ('A consumes receipt scan quota', 'authenticated', a,
       'SELECT (public.consume_receipt_scan_quota()->>''allowed'')', 'true'),

    -- Horizontal access (user A vs user B)
    ('A cannot read B transactions', 'authenticated', a,
       format('SELECT count(*)::text FROM public.transactions WHERE user_id = %L', b), '0'),
    ('A cannot insert a transaction as B', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.transactions (user_id, amount, occurred_at) VALUES (%L, 1, now()) RETURNING 1) SELECT count(*)::text FROM x', b), 'ERR:42501'),
    ('A cannot reassign own transaction to B', 'authenticated', a,
       format('WITH x AS (UPDATE public.transactions SET user_id = %L WHERE user_id = %L RETURNING 1) SELECT count(*)::text FROM x', b, a), 'ERR:42501'),
    ('A cannot delete B transaction', 'authenticated', a,
       format('WITH x AS (DELETE FROM public.transactions WHERE id = %s RETURNING 1) SELECT count(*)::text FROM x', b_tx), '0'),
    ('A cannot update B profile', 'authenticated', a,
       format('WITH x AS (UPDATE public.profiles SET full_name = %L WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', 'pwned', b), '0'),
    ('A cannot see B private category', 'authenticated', a,
       format('SELECT count(*)::text FROM public.categories WHERE id = %s', b_category), '0'),
    -- SEC-04 (S3): records may only use global or own categories
    ('A cannot attach own tx to B category', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.transactions (user_id, amount, occurred_at, category_id) VALUES (%L, 1, now(), %s) RETURNING 1) SELECT count(*)::text FROM x', a, b_category), 'ERR:42501'),
    ('A cannot move own tx to B category', 'authenticated', a,
       format('WITH x AS (UPDATE public.transactions SET category_id = %s WHERE user_id = %L RETURNING 1) SELECT count(*)::text FROM x', b_category, a), 'ERR:42501'),
    ('A cannot budget against B category', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.budgets (user_id, amount, month, year, category_id) VALUES (%L, 5, 2, 2026, %s) RETURNING 1) SELECT count(*)::text FROM x', a, b_category), 'ERR:42501'),
    ('A can use a global category', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.transactions (user_id, amount, occurred_at, category_id) VALUES (%L, 2, now(), (SELECT id FROM public.categories WHERE user_id IS NULL LIMIT 1)) RETURNING 1) SELECT count(*)::text FROM x', a), '1'),

    -- Data integrity (S3)
    -- amount is numeric(10,2): stored in whole cents, capped by the type
    ('sub-cent amount is stored in whole cents', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.transactions (user_id, amount, occurred_at) VALUES (%L, 1.005, now()) RETURNING amount) SELECT amount::text FROM x', a), '1.01'),
    ('oversized amount rejected', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.transactions (user_id, amount, occurred_at) VALUES (%L, 100000000, now()) RETURNING 1) SELECT count(*)::text FROM x', a), 'ERR:22003'),
    ('zero/negative amount rejected', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.transactions (user_id, amount, occurred_at) VALUES (%L, 0, now()) RETURNING 1) SELECT count(*)::text FROM x', a), 'ERR:23514'),
    ('501-char note rejected', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.transactions (user_id, amount, occurred_at, note) VALUES (%L, 1, now(), repeat(%L, 501)) RETURNING 1) SELECT count(*)::text FROM x', a, 'x'), 'ERR:23514'),
    ('external avatar URL rejected', 'authenticated', a,
       format('WITH x AS (UPDATE public.profiles SET avatar_url = %L WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', 'https://evil.example/pixel.gif', a), 'ERR:23514'),
    ('avatar URL in another user folder rejected', 'authenticated', a,
       format('WITH x AS (UPDATE public.profiles SET avatar_url = %L WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', 'https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/avatars/' || b || '/x.jpg', a), 'ERR:23514'),
    ('own-folder avatar URL accepted', 'authenticated', a,
       format('WITH x AS (UPDATE public.profiles SET avatar_url = %L WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', 'https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/avatars/' || a || '/1-x.jpg', a), '1'),
    ('A can upload into own avatar folder', 'authenticated', a,
       format('WITH x AS (INSERT INTO storage.objects (bucket_id, name) VALUES (%L, %L) RETURNING 1) SELECT count(*)::text FROM x', 'avatars', a || '/1-me.jpg'), '1'),
    ('A cannot upload into B avatar folder', 'authenticated', a,
       format('WITH x AS (INSERT INTO storage.objects (bucket_id, name) VALUES (%L, %L) RETURNING 1) SELECT count(*)::text FROM x', 'avatars', b || '/1-x.jpg'), 'ERR:42501'),
    ('A cannot upload a name-prefix lookalike', 'authenticated', a,
       format('WITH x AS (INSERT INTO storage.objects (bucket_id, name) VALUES (%L, %L) RETURNING 1) SELECT count(*)::text FROM x', 'avatars', a || '-flat.jpg'), 'ERR:42501'),

    -- Least privilege (S1)
    ('A cannot TRUNCATE transactions', 'authenticated', a,
       'SELECT count(*)::text FROM (SELECT 1) s WHERE false; TRUNCATE public.transactions', 'ERR:42501'),
    ('A cannot call _compute_split_settlements', 'authenticated', a,
       'SELECT public._compute_split_settlements(gen_random_uuid())::text', 'ERR:42501'),
    ('A cannot call _split_expense_summary', 'authenticated', a,
       'SELECT public._split_expense_summary(gen_random_uuid())::text', 'ERR:42501'),
    ('A cannot call delete_user_everything', 'authenticated', a,
       format('SELECT public.delete_user_everything(%L)::text', b), 'ERR:42501'),
    ('A cannot edit notification text', 'authenticated', a,
       format('WITH x AS (UPDATE public.notifications SET description = %L WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', 'x', a_notification), 'ERR:42501'),
    ('A cannot insert notifications', 'authenticated', a,
       format('WITH x AS (INSERT INTO public.notifications (user_id, type, title, description) VALUES (%L, %L, %L, %L) RETURNING 1) SELECT count(*)::text FROM x', a, 'system', 't', 'd'), 'ERR:42501'),
    ('A cannot delete own profile row', 'authenticated', a,
       format('WITH x AS (DELETE FROM public.profiles WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', a), 'ERR:42501'),
    ('A cannot read split_settlements directly', 'authenticated', a,
       'SELECT count(*)::text FROM public.split_settlements', 'ERR:42501'),
    ('A cannot read friend_requests directly', 'authenticated', a,
       'SELECT count(*)::text FROM public.friend_requests', 'ERR:42501'),
    ('A cannot read receipt_scan_usage', 'authenticated', a,
       'SELECT count(*)::text FROM public.receipt_scan_usage', 'ERR:42501'),

    -- S4: user search (SEC-08) and rate limits (SEC-15, SEC-11)
    ('2-char search returns nothing', 'authenticated', a,
       'SELECT count(*)::text FROM public.search_nexali_users(''te'')', '0'),
    ('exact-email search still finds a user', 'authenticated', a,
       'SELECT count(*)::text FROM public.search_nexali_users(''b@test.local'')', '1'),
    ('exact-email search reveals only that email', 'authenticated', a,
       'SELECT string_agg(coalesce(email, ''NULL''), '','') FROM public.search_nexali_users(''b@test.local'')', 'b@test.local'),
    ('search is throttled after 30 per minute', 'authenticated', a,
       'SELECT count(*)::text FROM generate_series(1, 31) g CROSS JOIN LATERAL public.search_nexali_users(''zzz'' || g) s', 'ERR:PT429'),
    ('A cannot read rate_limit_counters', 'authenticated', a,
       'SELECT count(*)::text FROM public.rate_limit_counters', 'ERR:42501'),
    ('A cannot call _consume_rate_limit', 'authenticated', a,
       'SELECT ''ok'' FROM (SELECT public._consume_rate_limit(''search_users_minute'', 1000000, interval ''1 minute'')) s', 'ERR:42501'),
    ('A cannot call _send_friend_request_unthrottled', 'authenticated', a,
       format('SELECT public._send_friend_request_unthrottled(%L)::text', b), 'ERR:42501'),
    ('A cannot call _submit_split_expense_unthrottled', 'authenticated', a,
       'SELECT public._submit_split_expense_unthrottled(''{}''::jsonb)::text', 'ERR:42501'),
    ('A sends a friend request under the limit', 'authenticated', a,
       format('SELECT (public.send_friend_request(%L) IS NOT NULL)::text', b), 'true'),
    ('seed: A at the friend-request and split hourly limits', 'postgres', a,
       format('WITH x AS (INSERT INTO public.rate_limit_counters (user_id, action, window_start, hit_count) VALUES '
              '(%1$L, ''friend_request_hour'', date_bin(interval ''1 hour'', now(), timestamptz ''2000-01-01 00:00:00+00''), 20), '
              '(%1$L, ''split_submit_hour'', date_bin(interval ''1 hour'', now(), timestamptz ''2000-01-01 00:00:00+00''), 30) '
              'ON CONFLICT (user_id, action, window_start) DO UPDATE SET hit_count = EXCLUDED.hit_count RETURNING 1) '
              'SELECT count(*)::text FROM x', a), '2'),
    ('A friend request is throttled at the limit', 'authenticated', a,
       format('SELECT public.send_friend_request(%L)::text', b), 'ERR:PT429'),
    ('A split submission is throttled at the limit', 'authenticated', a,
       'SELECT public.submit_split_expense(''{}''::jsonb)::text', 'ERR:PT429'),
    ('A limit does not throttle B (B gets the normal pending-request error)', 'authenticated', b,
       format('SELECT public.send_friend_request(%L)::text', a), 'ERR:P0001'),
    ('A can spend a reauth attempt', 'authenticated', a,
       'SELECT ''ok'' FROM (SELECT public.consume_reauth_attempt()) s', 'ok'),
    ('reauth attempts are capped at 5 per hour', 'authenticated', a,
       'SELECT count(*)::text FROM (SELECT public.consume_reauth_attempt() FROM generate_series(1, 5)) s', 'ERR:PT429'),

    -- Security review 2026-12-15: input limits (SEC-26, SEC-28)
    ('split payload with 21 participants rejected', 'authenticated', a,
       'SELECT public.submit_split_expense(jsonb_build_object(''participants'', (SELECT jsonb_agg(jsonb_build_object(''userId'', gen_random_uuid())) FROM generate_series(1, 21))))::text', 'ERR:22023'),
    ('split payload with 21 receipts rejected', 'authenticated', a,
       'SELECT public.submit_split_expense(jsonb_build_object(''receipts'', (SELECT jsonb_agg(''{}''::jsonb) FROM generate_series(1, 21))))::text', 'ERR:22023'),
    ('split receipt with 201 items rejected', 'authenticated', a,
       'SELECT public.submit_split_expense(jsonb_build_object(''receipts'', jsonb_build_array(jsonb_build_object(''items'', (SELECT jsonb_agg(''{}''::jsonb) FROM generate_series(1, 201))))))::text', 'ERR:22023'),
    ('split payload over 256 KB rejected', 'authenticated', a,
       'SELECT public.submit_split_expense(jsonb_build_object(''pad'', repeat(''x'', 300000)))::text', 'ERR:22023'),
    ('non-object split payload rejected', 'authenticated', a,
       'SELECT public.submit_split_expense(''[]''::jsonb)::text', 'ERR:22023'),
    ('split merchant length constraint is validated', 'postgres', a,
       'SELECT convalidated::text FROM pg_constraint WHERE conname = ''split_receipts_merchant_length''', 'true'),
    ('split item description length constraint is validated', 'postgres', a,
       'SELECT convalidated::text FROM pg_constraint WHERE conname = ''split_receipt_items_description_length''', 'true'),
    ('reports_summary accepts 12 months', 'authenticated', a,
       'SELECT (public.reports_summary(12, NULL) IS NOT NULL)::text', 'true'),
    ('reports_summary rejects 61 months', 'authenticated', a,
       'SELECT public.reports_summary(61, NULL)::text', 'ERR:P0001'),

    -- Anonymous caller
    ('anon cannot read categories', 'anon', NULL,
       'SELECT count(*)::text FROM public.categories', 'ERR:42501'),
    ('anon cannot read transactions', 'anon', NULL,
       'SELECT count(*)::text FROM public.transactions', 'ERR:42501'),
    ('anon cannot call dashboard_summary', 'anon', NULL,
       'SELECT public.dashboard_summary()::text', 'ERR:42501'),
    ('anon cannot call search_nexali_users', 'anon', NULL,
       'SELECT count(*)::text FROM public.search_nexali_users(''te'')', 'ERR:42501'),
    ('anon cannot call consume_reauth_attempt', 'anon', NULL,
       'SELECT ''ok'' FROM (SELECT public.consume_reauth_attempt()) s', 'ERR:42501'),
    ('anon cannot call _split_expense_summary', 'anon', NULL,
       'SELECT public._split_expense_summary(gen_random_uuid())::text', 'ERR:42501')
  ) AS t(name, role, actor, sql, expected)
  LOOP
    v_total := v_total + 1;
    BEGIN
      IF r.role <> 'postgres' THEN
        PERFORM set_config('request.jwt.claims',
          json_build_object('sub', r.actor, 'role', r.role)::text, true);
        PERFORM set_config('request.jwt.claim.sub', coalesce(r.actor::text, ''), true);
        EXECUTE format('SET LOCAL ROLE %I', r.role);
      END IF;

      IF position('; TRUNCATE' IN r.sql) > 0 THEN
        EXECUTE split_part(r.sql, '; ', 2);
        v_actual := 'executed';
      ELSE
        EXECUTE r.sql INTO v_out;
        v_actual := coalesce(v_out, 'NULL');
      END IF;
      RESET ROLE;
    EXCEPTION WHEN others THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      v_actual := 'ERR:' || v_state;
      RESET ROLE;
    END;

    IF v_actual = r.expected THEN
      v_pass := v_pass + 1;
    ELSE
      v_fail := v_fail || format(E'\n  - %s: expected %s, got %s', r.name, r.expected, v_actual);
    END IF;
  END LOOP;

  IF v_pass = v_total THEN
    RAISE EXCEPTION 'AUTHZ_SUITE PASS %/% (rolled back)', v_pass, v_total;
  ELSE
    RAISE EXCEPTION 'AUTHZ_SUITE FAIL %/% passed (rolled back)%', v_pass, v_total, v_fail;
  END IF;
END
$suite$;
