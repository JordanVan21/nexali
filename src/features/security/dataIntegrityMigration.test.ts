import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { AVATAR_MAX_BYTES, AVATAR_TYPE_ERROR, validateAvatarFile } from "../../lib/storage";

/**
 * Static guard for the S3 data-integrity migration. Behavioral proof is the
 * local abuse suite (supabase/tests/security/authorization_abuse.sql):
 * 46/46 with this migration, 39/46 without it.
 */
const FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../supabase/migrations/20261214000300_data_integrity_constraints.sql"
);
const sql = readFileSync(FILE, "utf8");

describe("20261214000300_data_integrity_constraints.sql", () => {
  it("enforces category ownership with a definer trigger on transactions and budgets", () => {
    expect(sql).toMatch(/c\.user_id IS NULL OR c\.user_id = NEW\.user_id/);
    expect(sql).toMatch(/SECURITY DEFINER\s*SET "search_path" TO ''/);
    expect(sql).toMatch(/BEFORE INSERT OR UPDATE OF "category_id", "user_id" ON "public"\."transactions"/);
    expect(sql).toMatch(/BEFORE INSERT OR UPDATE OF "category_id", "user_id" ON "public"\."budgets"/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION "public"\."tg_enforce_category_owner"\(\) FROM PUBLIC, "anon", "authenticated";/);
  });

  it("limits user-controlled text, including other-user-visible profile fields", () => {
    for (const name of [
      "transactions_note_length",
      "transactions_merchant_length",
      "categories_name_length",
      "profiles_full_name_length",
      "profiles_phone_length",
      "profiles_location_length",
    ]) {
      expect(sql).toContain(`"${name}"`);
    }
  });

  it("pins avatar_url to the owner's folder in a Supabase avatars bucket", () => {
    expect(sql).toMatch(/"profiles_avatar_url_own_storage"/);
    expect(sql).toContain("/storage/v1/object/public/avatars/'");
    expect(sql).toMatch(/\|\| "id"::text \|\| '\/\[\^\/\?#\]\+\$'/);
  });

  it("limits avatar uploads and scopes storage policies to the owner's folder", () => {
    expect(sql).toMatch(/"file_size_limit" = 5242880/);
    expect(sql).toMatch(/ARRAY\['image\/jpeg', 'image\/png', 'image\/webp'\]/);
    expect(sql.match(/\("storage"\."foldername"\("name"\)\)\[1\] = \(SELECT "auth"\."uid"\(\)\)::text/g)?.length).toBe(5);
    expect(sql).not.toMatch(/CREATE POLICY[^;]*~~/);
  });

  it("drops profile DELETE, scopes public policies to authenticated, pins is_valid_tz", () => {
    expect(sql).toContain('DROP POLICY IF EXISTS "Users can delete their own profile" ON "public"."profiles";');
    expect(sql).toMatch(/ALTER POLICY %I ON public\.%I TO authenticated/);
    expect(sql).toContain(`ALTER FUNCTION "public"."is_valid_tz"("tz" "text") SET "search_path" TO '';`);
  });
});

describe("validateAvatarFile (mirrors the avatars bucket limits)", () => {
  const file = (type: string, size = 1000) => new File([new Uint8Array(size)], "a", { type });

  it("accepts JPEG, PNG and WebP up to 5 MB", () => {
    expect(validateAvatarFile(file("image/jpeg"))).toBeNull();
    expect(validateAvatarFile(file("image/png"))).toBeNull();
    expect(validateAvatarFile(file("image/webp", AVATAR_MAX_BYTES))).toBeNull();
  });

  it("rejects other types (SVG, HTML, HEIC, unknown) and oversized files", () => {
    for (const t of ["image/svg+xml", "text/html", "image/heic", "image/gif", ""]) {
      expect(validateAvatarFile(file(t))).toBe(AVATAR_TYPE_ERROR);
    }
    expect(validateAvatarFile(file("image/jpeg", AVATAR_MAX_BYTES + 1))).toBe(AVATAR_TYPE_ERROR);
  });
});
