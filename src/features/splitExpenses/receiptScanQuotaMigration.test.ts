import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * Static verification of the receipt-scan quota migration (same approach
 * as the other migration tests: no local Postgres is wired to Vitest).
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const sql = readFileSync(path.join(ROOT, "supabase/migrations/20261214000000_receipt_scan_quota.sql"), "utf8");
const fn = readFileSync(path.join(ROOT, "supabase/functions/scan-receipt/index.ts"), "utf8");

describe("20261214000000_receipt_scan_quota.sql", () => {
  it("creates the usage table keyed by user and day, cascading on user deletion", () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "public"\."receipt_scan_usage"/);
    expect(sql).toMatch(/REFERENCES "auth"\."users"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/PRIMARY KEY \("user_id", "usage_date"\)/);
  });

  it("enables RLS and grants no direct table access", () => {
    expect(sql).toMatch(/ALTER TABLE "public"\."receipt_scan_usage" ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE "public"\."receipt_scan_usage" FROM PUBLIC, "anon", "authenticated"/);
    expect(sql).not.toMatch(/CREATE POLICY/);
    expect(sql).not.toMatch(/GRANT [A-Z, ]+ ON TABLE/);
  });

  it("derives identity only from auth.uid() and takes no parameters", () => {
    expect(sql).toMatch(/"consume_receipt_scan_quota"\(\)\s*RETURNS "jsonb"/);
    expect(sql).toMatch(/v_uid uuid := auth\.uid\(\)/);
    expect(sql).toMatch(/IF v_uid IS NULL THEN\s*RAISE EXCEPTION/);
  });

  it("is SECURITY DEFINER with a pinned search_path", () => {
    expect(sql).toMatch(/SECURITY DEFINER\s*SET "search_path" TO 'public', 'pg_temp'/);
  });

  it("increments atomically and never past the limit", () => {
    expect(sql).toMatch(/v_limit constant integer := \d+/);
    expect(sql).toMatch(/ON CONFLICT \(user_id, usage_date\) DO UPDATE/);
    expect(sql).toMatch(/WHERE public\.receipt_scan_usage\.scan_count < v_limit/);
  });

  it("is executable by authenticated users only", () => {
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION "public"\."consume_receipt_scan_quota"\(\) FROM PUBLIC/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION "public"\."consume_receipt_scan_quota"\(\) FROM "anon"/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION "public"\."consume_receipt_scan_quota"\(\) TO "authenticated"/);
  });
});

describe("scan-receipt Edge Function (static checks)", () => {
  it("authenticates the caller before validating, charging quota, or calling Textract", () => {
    const auth = fn.indexOf("auth.getUser()");
    const quota = fn.indexOf('rpc("consume_receipt_scan_quota")');
    const textract = fn.indexOf("Textract.AnalyzeExpense");
    expect(auth).toBeGreaterThan(-1);
    expect(auth).toBeLessThan(fn.indexOf("req.formData()"));
    expect(fn.indexOf("sniffImageType(bytes)")).toBeLessThan(quota);
    expect(quota).toBeLessThan(textract);
  });

  it("never uses the service-role key and never stores the image", () => {
    expect(fn).not.toMatch(/SERVICE_ROLE/);
    expect(fn).not.toMatch(/\.storage\./);
  });

  it("reads AWS credentials only from environment secrets", () => {
    expect(fn).toMatch(/Deno\.env\.get\("AWS_ACCESS_KEY_ID"\)/);
    expect(fn).toMatch(/Deno\.env\.get\("AWS_SECRET_ACCESS_KEY"\)/);
    expect(fn).not.toMatch(/AKIA[0-9A-Z]{16}/);
  });
});
