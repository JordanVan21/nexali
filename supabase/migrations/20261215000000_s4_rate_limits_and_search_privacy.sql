-- Security S4: per-user rate limits and user-search hardening.
--
--   SEC-08  search_nexali_users: name search needs >= 3 characters (was 2)
--           and is rate limited, so the directory can't be listed cheaply.
--           Exact-email lookup is kept; the rate limit bounds it as an
--           account-existence oracle.
--   SEC-15  Per-user rate limits on search_nexali_users, send_friend_request
--           and submit_split_expense.
--   SEC-11  consume_reauth_attempt(): bounds password re-entry attempts made
--           through the delete-user Edge Function.
--
-- Design
--   * One counter table, reachable only through SECURITY DEFINER functions:
--     RLS on, no policies, every client privilege revoked.
--   * _consume_rate_limit() is internal: no client EXECUTE. It takes no user
--     id; identity is auth.uid() and a null uid is rejected.
--   * Over the limit raises SQLSTATE 'PT429', which PostgREST returns as
--     HTTP 429, with a generic message.
--   * send_friend_request and submit_split_expense keep their existing bodies:
--     each is renamed to an internal *_unthrottled function (client EXECUTE
--     revoked) and replaced by a thin wrapper that checks the limit first.
--     Their client-facing signatures, return types and behavior are unchanged.
--   * A call that fails later in the same transaction rolls back its counter
--     increment too, so only calls that succeed (or are throttled) count.
--     Notification spam needs successful calls, so that is the case covered.
--
-- Account deletion: user_id cascades from auth.users.

-- ---------------------------------------------------------------------------
-- Counter table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "public"."rate_limit_counters" (
  "user_id" "uuid" NOT NULL REFERENCES "auth"."users"("id") ON DELETE CASCADE,
  "action" "text" NOT NULL CHECK ("action" ~ '^[a-z_]{1,40}$'),
  "window_start" timestamptz NOT NULL,
  "hit_count" integer NOT NULL DEFAULT 0 CHECK ("hit_count" >= 0),
  PRIMARY KEY ("user_id", "action", "window_start")
);

ALTER TABLE "public"."rate_limit_counters" OWNER TO "postgres";
ALTER TABLE "public"."rate_limit_counters" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."rate_limit_counters" FROM PUBLIC, "anon", "authenticated";

-- ---------------------------------------------------------------------------
-- Internal helper: atomic check-and-increment in a fixed window
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "public"."_consume_rate_limit"("p_action" "text", "p_limit" integer, "p_window" interval)
RETURNS "void"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_window_start timestamptz;
  v_count integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_window IS NULL OR p_window <= interval '0' THEN
    RAISE EXCEPTION '_consume_rate_limit: invalid limit or window';
  END IF;

  v_window_start := date_bin(p_window, now(), timestamptz '2000-01-01 00:00:00+00');

  -- The conditional DO UPDATE stops concurrent calls from pushing the count
  -- past the limit: when the row is already full, no row is returned.
  INSERT INTO public.rate_limit_counters (user_id, action, window_start, hit_count)
  VALUES (v_uid, p_action, v_window_start, 1)
  ON CONFLICT (user_id, action, window_start) DO UPDATE
    SET hit_count = public.rate_limit_counters.hit_count + 1
    WHERE public.rate_limit_counters.hit_count < p_limit
  RETURNING hit_count INTO v_count;

  -- Keep only recent windows for this user (the longest window is 1 day).
  DELETE FROM public.rate_limit_counters
  WHERE user_id = v_uid AND window_start < now() - interval '2 days';

  IF v_count IS NULL THEN
    RAISE EXCEPTION 'Too many requests. Please wait a moment and try again.'
      USING ERRCODE = 'PT429';
  END IF;
END;
$$;

ALTER FUNCTION "public"."_consume_rate_limit"("text", integer, interval) OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."_consume_rate_limit"("text", integer, interval) FROM PUBLIC, "anon", "authenticated";

-- ---------------------------------------------------------------------------
-- SEC-08 + SEC-15: search_nexali_users
-- Same body as 20260920000000, plus the rate limit and a 3-character minimum.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "public"."search_nexali_users"("p_query" "text")
RETURNS TABLE("user_id" "uuid", "full_name" "text", "avatar_url" "text", "email" "text", "relationship_status" "text")
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_query text := lower(trim(p_query));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'search_nexali_users requires an authenticated user';
  END IF;

  -- Below the minimum, return zero rows (not an error) and don't count it.
  IF length(v_query) < 3 THEN
    RETURN;
  END IF;

  PERFORM public._consume_rate_limit('search_users_minute', 30, interval '1 minute');
  PERFORM public._consume_rate_limit('search_users_day', 500, interval '1 day');

  RETURN QUERY
  SELECT
    p.id,
    p.full_name,
    p.avatar_url,
    CASE WHEN lower(trim(u.email)) = v_query THEN u.email::text ELSE NULL END,
    CASE
      WHEN f.id IS NOT NULL THEN 'friends'
      WHEN pr_out.id IS NOT NULL THEN 'outgoing_pending'
      WHEN pr_in.id IS NOT NULL THEN 'incoming_pending'
      ELSE 'none'
    END
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  LEFT JOIN public.friendships f
    ON f.user_one_id = LEAST(v_uid, p.id) AND f.user_two_id = GREATEST(v_uid, p.id)
  LEFT JOIN public.friend_requests pr_out
    ON pr_out.sender_id = v_uid AND pr_out.recipient_id = p.id AND pr_out.status = 'pending'
  LEFT JOIN public.friend_requests pr_in
    ON pr_in.sender_id = p.id AND pr_in.recipient_id = v_uid AND pr_in.status = 'pending'
  WHERE p.id <> v_uid
    AND (
      strpos(lower(coalesce(p.full_name, '')), v_query) > 0
      OR lower(trim(u.email)) = v_query
    )
  ORDER BY p.full_name ASC NULLS LAST, p.id ASC
  LIMIT 20;
END;
$$;

ALTER FUNCTION "public"."search_nexali_users"("p_query" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."search_nexali_users"("p_query" "text") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."search_nexali_users"("p_query" "text") TO "authenticated";

-- ---------------------------------------------------------------------------
-- SEC-15: send_friend_request (notification spam)
-- ---------------------------------------------------------------------------
ALTER FUNCTION "public"."send_friend_request"("uuid") RENAME TO "_send_friend_request_unthrottled";
REVOKE ALL ON FUNCTION "public"."_send_friend_request_unthrottled"("uuid") FROM PUBLIC, "anon", "authenticated";

CREATE FUNCTION "public"."send_friend_request"("p_recipient_id" "uuid")
RETURNS "uuid"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'send_friend_request requires an authenticated user';
  END IF;
  PERFORM public._consume_rate_limit('friend_request_hour', 20, interval '1 hour');
  PERFORM public._consume_rate_limit('friend_request_day', 100, interval '1 day');
  RETURN public._send_friend_request_unthrottled(p_recipient_id);
END;
$$;

ALTER FUNCTION "public"."send_friend_request"("uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."send_friend_request"("uuid") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."send_friend_request"("uuid") TO "authenticated";

-- ---------------------------------------------------------------------------
-- SEC-15: submit_split_expense (notifications to every participant)
-- ---------------------------------------------------------------------------
ALTER FUNCTION "public"."submit_split_expense"("jsonb") RENAME TO "_submit_split_expense_unthrottled";
REVOKE ALL ON FUNCTION "public"."_submit_split_expense_unthrottled"("jsonb") FROM PUBLIC, "anon", "authenticated";

CREATE FUNCTION "public"."submit_split_expense"("p_payload" "jsonb")
RETURNS "jsonb"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'submit_split_expense requires an authenticated user';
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
-- SEC-11: password re-entry attempts for account deletion
-- Called by the delete-user Edge Function with the user's own JWT before it
-- checks the password. Calling it directly only spends the caller's own
-- attempts.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "public"."consume_reauth_attempt"()
RETURNS "void"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO 'public', 'pg_temp'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  PERFORM public._consume_rate_limit('reauth_attempt_hour', 5, interval '1 hour');
END;
$$;

ALTER FUNCTION "public"."consume_reauth_attempt"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."consume_reauth_attempt"() FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."consume_reauth_attempt"() TO "authenticated";
