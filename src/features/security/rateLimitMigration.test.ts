import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { MIN_SEARCH_QUERY_LENGTH } from "../../lib/friends";

/**
 * Static guard for the S4 migration (SEC-08, SEC-11, SEC-15). The behavioral
 * proof is in supabase/tests/security/authorization_abuse.sql (local DB);
 * this stops the limits from being silently dropped or the helper exposed.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const S4 = "20261215000000_s4_rate_limits_and_search_privacy.sql";
const sql = readFileSync(path.join(MIGRATIONS, S4), "utf8");

function functionBody(name: string): string {
  const start = sql.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION "public"\\."${name}"\\(`));
  expect(start, `${name} is defined`).toBeGreaterThan(-1);
  const end = sql.indexOf("$$;", start);
  return sql.slice(start, end);
}

describe(S4, () => {
  it("locks the counter table: RLS on, every client privilege revoked, no policies", () => {
    expect(sql).toContain('ALTER TABLE "public"."rate_limit_counters" ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('REVOKE ALL ON TABLE "public"."rate_limit_counters" FROM PUBLIC, "anon", "authenticated";');
    expect(sql).not.toMatch(/CREATE POLICY/i);
    expect(sql).not.toMatch(/GRANT [^;]* ON TABLE "public"\."rate_limit_counters"/);
  });

  it("keeps _consume_rate_limit internal and identity-bound", () => {
    const body = functionBody("_consume_rate_limit");
    expect(body).toContain("SECURITY DEFINER");
    expect(body).toMatch(/SET "search_path" TO 'public', 'pg_temp'/);
    expect(body).toContain("auth.uid()");
    expect(body).toMatch(/IF v_uid IS NULL THEN\s+RAISE EXCEPTION/);
    expect(body).not.toMatch(/p_user_id/);
    expect(body).toContain("ERRCODE = 'PT429'");
    expect(sql).toContain('REVOKE ALL ON FUNCTION "public"."_consume_rate_limit"("text", integer, interval) FROM PUBLIC, "anon", "authenticated";');
    expect(sql).not.toMatch(/GRANT [^;]*"_consume_rate_limit"/);
  });

  it.each([
    ["search_nexali_users", ["search_users_minute", "search_users_day"]],
    ["send_friend_request", ["friend_request_hour", "friend_request_day"]],
    ["submit_split_expense", ["split_submit_hour", "split_submit_day"]],
    ["consume_reauth_attempt", ["reauth_attempt_hour"]],
  ])("%s consumes its rate limits", (fn, actions) => {
    const body = functionBody(fn);
    for (const action of actions) {
      expect(body).toMatch(new RegExp(`PERFORM public\\._consume_rate_limit\\('${action}', \\d+, interval '[^']+'\\)`));
    }
  });

  it("requires 3 characters for user search, matching the frontend", () => {
    expect(functionBody("search_nexali_users")).toMatch(/IF length\(v_query\) < 3 THEN\s+RETURN;/);
    expect(MIN_SEARCH_QUERY_LENGTH).toBe(3);
  });

  it("checks the minimum before counting, so short queries don't spend the limit", () => {
    const body = functionBody("search_nexali_users");
    expect(body.indexOf("length(v_query) < 3")).toBeLessThan(body.indexOf("_consume_rate_limit"));
  });

  it("revokes client EXECUTE on the renamed unthrottled functions", () => {
    for (const fn of ['"_send_friend_request_unthrottled"("uuid")', '"_submit_split_expense_unthrottled"("jsonb")']) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION "public".${fn} FROM PUBLIC, "anon", "authenticated";`);
    }
    expect(sql).not.toMatch(/GRANT [^;]*_unthrottled/);
  });

  it("re-grants the client-facing wrappers to authenticated only", () => {
    for (const fn of ['"search_nexali_users"("p_query" "text")', '"send_friend_request"("uuid")', '"submit_split_expense"("jsonb")', '"consume_reauth_attempt"()']) {
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION "public".${fn} TO "authenticated";`);
    }
    expect(sql).not.toMatch(/TO "?anon"?/i);
  });
});

describe("migrations after S4", () => {
  const later = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql") && f > S4)
    .map((f) => ({ f, body: readFileSync(path.join(MIGRATIONS, f), "utf8") }));

  it("don't redefine a throttled RPC without its rate limit", () => {
    for (const { f, body } of later) {
      for (const fn of ["search_nexali_users", "send_friend_request", "submit_split_expense", "consume_reauth_attempt"]) {
        const start = body.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION "?public"?\\."?${fn}"?\\(`));
        if (start === -1) continue;
        expect(body.slice(start, body.indexOf("$$;", start)), `${f}: ${fn}`).toContain("_consume_rate_limit");
      }
    }
  });

  it("never grant the rate-limit internals to clients", () => {
    for (const { f, body } of later) {
      expect(body, f).not.toMatch(/GRANT [^;]*(_consume_rate_limit|_unthrottled|rate_limit_counters)/i);
    }
  });
});
