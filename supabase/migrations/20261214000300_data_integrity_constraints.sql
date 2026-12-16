-- Security phase S3: data integrity and storage hardening.
-- Fixes SEC-04, SEC-05, SEC-06, SEC-17, SEC-18, SEC-20 (SEC-07 turned out to
-- be a false positive; see section 1)
-- (docs/security/RISK_REGISTER.md).
--
-- Pre-check (read-only, production, 2026-12-14): 0 rows violate any rule
-- below (no foreign-category references, no sub-cent or oversized amounts,
-- longest note/merchant/category/name = 13/9/22/13 chars, the one avatar URL
-- matches the own-folder pattern, largest avatar 2.01 MB, JPEG only).
-- Constraints are added validated, so the migration aborts atomically if
-- that ever stops being true.
--
-- Rollback: a forward migration dropping the specific constraint, trigger or
-- policy. None of these changes alter or delete data.

-- ============================================================================
-- 1. Money. transactions.amount and budgets.amount are already numeric(10,2):
--    values are stored in whole cents and capped at 99,999,999.99 by the type
--    itself, so no extra constraint is needed (SEC-07 was a false positive).
--    Budget years were unbounded.
-- ============================================================================
ALTER TABLE "public"."budgets"
  ADD CONSTRAINT "budgets_year_range" CHECK ("year" BETWEEN 2000 AND 2100);

-- ============================================================================
-- 2. Text length limits (SEC-06). Matched to the UI inputs.
-- ============================================================================
ALTER TABLE "public"."transactions"
  ADD CONSTRAINT "transactions_note_length" CHECK ("note" IS NULL OR char_length("note") <= 500),
  ADD CONSTRAINT "transactions_merchant_length" CHECK ("merchant" IS NULL OR char_length("merchant") <= 120);
ALTER TABLE "public"."categories"
  ADD CONSTRAINT "categories_name_length" CHECK (char_length("name") <= 60);
ALTER TABLE "public"."profiles"
  ADD CONSTRAINT "profiles_full_name_length" CHECK ("full_name" IS NULL OR char_length("full_name") <= 120),
  ADD CONSTRAINT "profiles_phone_length" CHECK ("phone" IS NULL OR char_length("phone") <= 32),
  ADD CONSTRAINT "profiles_location_length" CHECK ("location" IS NULL OR char_length("location") <= 120),
  -- Other users see this URL (friends list, search, splits), so it must point
  -- at the owner's own folder in this project's avatars bucket, not an
  -- arbitrary (tracking) URL. Local dev URLs are allowed for `supabase start`.
  ADD CONSTRAINT "profiles_avatar_url_own_storage" CHECK (
    "avatar_url" IS NULL OR (
      char_length("avatar_url") <= 512 AND
      "avatar_url" ~ ('^(https://[a-z0-9]{20}\.supabase\.co|http://(127\.0\.0\.1|localhost):[0-9]{2,5})/storage/v1/object/public/avatars/'
                      || "id"::text || '/[^/?#]+$')
    )
  );

-- ============================================================================
-- 3. Category ownership (SEC-04). A trigger rather than an RLS policy so the
--    rule also holds for SECURITY DEFINER paths that bypass RLS. Global
--    categories (user_id IS NULL) are allowed for everyone.
-- ============================================================================
CREATE OR REPLACE FUNCTION "public"."tg_enforce_category_owner"()
RETURNS "trigger"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO ''
AS $$
BEGIN
  IF NEW.category_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.categories c
    WHERE c.id = NEW.category_id AND (c.user_id IS NULL OR c.user_id = NEW.user_id)
  ) THEN
    RAISE EXCEPTION 'This category is not available' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION "public"."tg_enforce_category_owner"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."tg_enforce_category_owner"() FROM PUBLIC, "anon", "authenticated";

CREATE TRIGGER "transactions_enforce_category_owner"
  BEFORE INSERT OR UPDATE OF "category_id", "user_id" ON "public"."transactions"
  FOR EACH ROW EXECUTE FUNCTION "public"."tg_enforce_category_owner"();
CREATE TRIGGER "budgets_enforce_category_owner"
  BEFORE INSERT OR UPDATE OF "category_id", "user_id" ON "public"."budgets"
  FOR EACH ROW EXECUTE FUNCTION "public"."tg_enforce_category_owner"();

-- ============================================================================
-- 4. Policies (SEC-17, SEC-18).
-- ============================================================================
-- Account deletion goes through the delete-user Edge Function; deleting only
-- the profile row just breaks the account. (S1 already removed the grant.)
DROP POLICY IF EXISTS "Users can delete their own profile" ON "public"."profiles";

-- Scope every public policy to signed-in users instead of PUBLIC (which
-- includes anon). Behavior is unchanged for authenticated users.
DO $policies$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT tablename, policyname FROM pg_policies
    WHERE schemaname = 'public' AND roles = '{public}'
  LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I TO authenticated', p.policyname, p.tablename);
  END LOOP;
END
$policies$;

-- ============================================================================
-- 5. Pin is_valid_tz's search_path (SEC-20). pg_timezone_names is in
--    pg_catalog, which is always searched.
-- ============================================================================
ALTER FUNCTION "public"."is_valid_tz"("tz" "text") SET "search_path" TO '';

-- ============================================================================
-- 6. Avatar storage (SEC-05): size/type limits enforced by the Storage API,
--    and policies tightened from a name-prefix match to the owner's folder
--    (`<user id>/<file>`, which is how src/lib/storage.ts uploads).
-- ============================================================================
UPDATE "storage"."buckets"
SET "file_size_limit" = 5242880,
    "allowed_mime_types" = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE "id" = 'avatars';

DROP POLICY IF EXISTS "Authenticated Users can upload 1oj01fe_0" ON "storage"."objects";
DROP POLICY IF EXISTS "Authenticated Users can upload 1oj01fe_1" ON "storage"."objects";
DROP POLICY IF EXISTS "Authenticated Users can upload 1oj01fe_2" ON "storage"."objects";
DROP POLICY IF EXISTS "Authenticated Users can upload 1oj01fe_3" ON "storage"."objects";

CREATE POLICY "Avatar owners can upload to their folder" ON "storage"."objects"
  FOR INSERT TO "authenticated"
  WITH CHECK ("bucket_id" = 'avatars' AND ("storage"."foldername"("name"))[1] = (SELECT "auth"."uid"())::text);
CREATE POLICY "Avatar owners can read their folder" ON "storage"."objects"
  FOR SELECT TO "authenticated"
  USING ("bucket_id" = 'avatars' AND ("storage"."foldername"("name"))[1] = (SELECT "auth"."uid"())::text);
CREATE POLICY "Avatar owners can update their folder" ON "storage"."objects"
  FOR UPDATE TO "authenticated"
  USING ("bucket_id" = 'avatars' AND ("storage"."foldername"("name"))[1] = (SELECT "auth"."uid"())::text)
  WITH CHECK ("bucket_id" = 'avatars' AND ("storage"."foldername"("name"))[1] = (SELECT "auth"."uid"())::text);
CREATE POLICY "Avatar owners can delete from their folder" ON "storage"."objects"
  FOR DELETE TO "authenticated"
  USING ("bucket_id" = 'avatars' AND ("storage"."foldername"("name"))[1] = (SELECT "auth"."uid"())::text);
