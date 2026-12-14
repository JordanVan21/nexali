import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * Static verification of the proportional tax/tip/discount migration (no
 * local Postgres is wired to Vitest; behavior is also verified live inside
 * rolled-back transactions, see docs/BACKEND_AUDIT_REPORT.md §46).
 */
const FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../supabase/migrations/20261214000100_split_expenses_proportional_adjustments.sql"
);
const sql = readFileSync(FILE, "utf8");

function fnBody(name: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION "public"."${name}"`);
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("$$;", start));
}

describe("20261214000100_split_expenses_proportional_adjustments.sql", () => {
  it("creates both tables with cascading FKs and non-zero amounts", () => {
    expect(sql).toMatch(/CREATE TABLE "public"\."split_receipt_adjustments"/);
    expect(sql).toMatch(/CREATE TABLE "public"\."split_adjustment_allocations"/);
    expect(sql).toMatch(/"receipt_id" "uuid" NOT NULL REFERENCES "public"\."split_receipts"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/"user_id" "uuid" NOT NULL REFERENCES "auth"\."users"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/CHECK \("amount_cents" <> 0\)/);
    expect(sql).toMatch(/CHECK \("share_cents" <> 0\)/);
    expect(sql).toMatch(/UNIQUE \("receipt_id", "user_id"\)/);
  });

  it("enables RLS, grants nothing to anon/authenticated, and reads via the existing view helper", () => {
    for (const table of ["split_receipt_adjustments", "split_adjustment_allocations"]) {
      expect(sql).toContain(`ALTER TABLE "public"."${table}" ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`REVOKE ALL ON TABLE "public"."${table}" FROM PUBLIC;`);
    }
    expect(sql).not.toMatch(/GRANT [A-Z, ]+ ON TABLE "public"\."split_(receipt_adjustments|adjustment_allocations)" TO "(anon|authenticated)"/);
    expect(sql.match(/FOR SELECT USING \("public"\."_can_view_split_receipt"\("receipt_id"\)\)/g)).toHaveLength(2);
  });

  describe("submit_split_expense", () => {
    const body = fnBody("submit_split_expense");

    it("keeps the original identity/security shape", () => {
      expect(body).toMatch(/v_uid uuid := auth\.uid\(\)/);
      expect(body).toMatch(/SECURITY DEFINER\s*SET "search_path" TO 'public', 'pg_temp'/);
      expect(body).not.toMatch(/p_user_id/);
      expect(sql).toMatch(/REVOKE ALL ON FUNCTION "public"\."submit_split_expense"\("p_payload" "jsonb"\) FROM PUBLIC;/);
      expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION "public"\."submit_split_expense"\("p_payload" "jsonb"\) TO "authenticated";/);
    });

    it("treats adjustments as optional and validates each amount", () => {
      expect(body).toMatch(/COALESCE\(v_receipt->'adjustments', '\[\]'::jsonb\)/);
      expect(body).toMatch(/IF v_adj_amount IS NULL OR v_adj_amount = 0 THEN/);
    });

    it("reconciles items + adjustments against the receipt total", () => {
      expect(body).toMatch(/IF v_receipt_items_sum \+ v_adj_total <> v_receipt_total THEN/);
      expect(body).not.toMatch(/IF v_receipt_items_sum <> v_receipt_total THEN/);
    });

    it("allocates proportionally with floors plus first-appearance leftover cents (mirrors receiptAdjustmentShares)", () => {
      expect(body).toMatch(/v_share := \(v_adj_abs \* v_item_share\) \/ v_receipt_items_sum;/);
      expect(body).toMatch(/CASE WHEN v_i <= v_adj_remainder THEN 1 ELSE 0 END/);
      expect(body).toMatch(/v_adj_sign \* v_share/);
      expect(body).toMatch(/WITH ORDINALITY AS elem\(value, ord\)\s*ORDER BY elem\.ord/);
      expect(body).toMatch(/IF NOT \(v_order_uid = ANY\(v_order\)\) THEN/);
      // The order resets for every receipt.
      expect(body).toMatch(/v_receipt_items_sum := 0;\s*v_order := '\{\}';\s*v_floors := '\{\}';/);
    });

    it("includes adjustment shares in allocated totals and in the creator's transactions", () => {
      expect(body).toMatch(/\), 0\) \+ COALESCE\(\(\s*SELECT sum\(saa\.share_cents\)/);
      expect(body).toMatch(/UNION ALL\s*SELECT saa\.receipt_id, saa\.share_cents\s*FROM public\.split_adjustment_allocations saa\s*WHERE saa\.user_id = v_uid/);
      expect(body).toMatch(/HAVING sum\(s\.share_cents\) > 0/);
    });
  });

  describe("accept_split_expense", () => {
    const body = fnBody("accept_split_expense");

    it("keeps the auth.uid() authorization boundary", () => {
      expect(body).toMatch(/WHERE split_id = p_split_id AND user_id = v_uid FOR UPDATE/);
      expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION "public"\."accept_split_expense"\("p_split_id" "uuid"\) TO "authenticated";/);
    });

    it("includes the caller's adjustment share in their generated transactions", () => {
      expect(body).toMatch(/UNION ALL\s*SELECT saa\.receipt_id, saa\.share_cents\s*FROM public\.split_adjustment_allocations saa\s*WHERE saa\.user_id = v_uid/);
      expect(body).toMatch(/WHERE sr\.split_id = p_split_id/);
      expect(body).toMatch(/HAVING sum\(s\.share_cents\) > 0/);
    });
  });

  it("extends delete_user_everything without loosening its service-role guard", () => {
    const body = fnBody("delete_user_everything");
    expect(body).toMatch(/delete from split_adjustment_allocations where user_id = p_user_id;/);
    expect(body).toMatch(/if auth\.role\(\) is distinct from 'service_role' then/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION "public"\."delete_user_everything"\("p_user_id" "uuid"\) FROM "authenticated";/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION "public"\."delete_user_everything"\("p_user_id" "uuid"\) TO "service_role";/);
  });
});
