import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * Static guard for the S1 least-privilege migration (SEC-01/SEC-02). The
 * behavioral proof lives in supabase/tests/security/ (privilege_matrix.sql
 * and authorization_abuse.sql, run against the local database); this test
 * stops the allowlist from being quietly widened and checks that later
 * migrations don't re-open what S1 closed.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const S1 = "20261214000200_least_privilege_grants.sql";
const sql = readFileSync(path.join(MIGRATIONS, S1), "utf8");

const INTERNAL_ONLY = [
  "_compute_split_settlements",
  "_split_expense_summary",
  "_can_view_split",
  "_can_view_split_receipt",
  "_can_view_split_item",
  "delete_user_everything",
  "evaluate_budget_notifications",
  // S4
  "_consume_rate_limit",
  "_send_friend_request_unthrottled",
  "_submit_split_expense_unthrottled",
];

describe(S1, () => {
  it("closes default privileges for future objects, including the global PUBLIC EXECUTE default", () => {
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "anon", "authenticated";/);
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON FUNCTIONS FROM "anon", "authenticated";/);
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;/);
  });

  it("revokes all existing client privileges before granting", () => {
    const revoke = sql.indexOf('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA "public" FROM PUBLIC, "anon", "authenticated";');
    expect(sql).toContain('REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM "anon", "authenticated";');
    expect(revoke).toBeGreaterThan(-1);
    expect(revoke).toBeLessThan(sql.indexOf("GRANT SELECT"));
  });

  it("never grants anything to anon", () => {
    expect(sql).not.toMatch(/GRANT[^;]*TO "?anon"?/);
  });

  it("grants notifications UPDATE only on read_at and dismissed_at", () => {
    expect(sql).toContain('GRANT UPDATE ("read_at", "dismissed_at") ON TABLE "public"."notifications" TO "authenticated";');
    expect(sql).not.toMatch(/GRANT [^;(]*UPDATE[^;(]* ON TABLE "public"\."notifications"/);
  });

  it("does not grant profiles DELETE or categories UPDATE/DELETE", () => {
    expect(sql).toContain('GRANT SELECT, UPDATE ON TABLE "public"."profiles" TO "authenticated";');
    expect(sql).toContain('GRANT SELECT, INSERT ON TABLE "public"."categories" TO "authenticated";');
  });

  it("keeps internal helpers out of the client EXECUTE allowlist", () => {
    const allowlist = sql.slice(sql.indexOf("v_names text[] := ARRAY["), sql.indexOf("];"));
    for (const fn of INTERNAL_ONLY) {
      expect(allowlist).not.toContain(`'${fn}'`);
    }
  });

  it("fails the migration if an allowlisted function is missing", () => {
    expect(sql).toMatch(/RAISE EXCEPTION 'least_privilege_grants: expected function public\.% does not exist'/);
  });
});

describe("migrations after S1", () => {
  const later = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql") && f > S1)
    .map((f) => ({ f, body: readFileSync(path.join(MIGRATIONS, f), "utf8") }));

  it("never grant to anon", () => {
    for (const { f, body } of later) {
      expect(body, f).not.toMatch(/GRANT[^;]*TO "?anon"?/i);
    }
  });

  it("never grant internal helpers to clients", () => {
    for (const { f, body } of later) {
      for (const fn of INTERNAL_ONLY) {
        expect(body, f).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION "?public"?\\."?${fn}"?[^;]*TO "?(authenticated|anon|PUBLIC)"?`, "i"));
      }
    }
  });
});
