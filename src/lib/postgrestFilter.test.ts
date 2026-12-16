import { describe, it, expect } from "vitest";
import { assertUuid, ilikeContains, quoteFilterValue } from "./postgrestFilter";

describe("PostgREST filter escaping (SEC-25)", () => {
  it("wraps plain text in double quotes", () => {
    expect(quoteFilterValue("coffee")).toBe('"coffee"');
  });

  it("escapes quotes and backslashes so the value can't end early", () => {
    expect(quoteFilterValue('a"b')).toBe('"a\\"b"');
    expect(quoteFilterValue("a\\b")).toBe('"a\\\\b"');
    expect(quoteFilterValue('x",user_id.neq.null,note.eq."')).toBe('"x\\",user_id.neq.null,note.eq.\\""');
  });

  it("keeps filter syntax characters inside the literal", () => {
    const quoted = quoteFilterValue("a,b.c:d(e)f");
    expect(quoted).toBe('"a,b.c:d(e)f"');
  });

  it("makes LIKE wildcards in search text match literally", () => {
    expect(ilikeContains("50%")).toBe('"%50\\\\%%"');
    expect(ilikeContains("a_b")).toBe('"%a\\\\_b%"');
  });

  it("builds a contains pattern for ordinary text", () => {
    expect(ilikeContains("Trader Joe's")).toBe(`"%Trader Joe's%"`);
  });

  it("accepts only UUIDs as user ids", () => {
    expect(assertUuid("11111111-1111-4111-8111-111111111111")).toBe("11111111-1111-4111-8111-111111111111");
    for (const bad of ["", "abc", "11111111-1111-4111-8111-111111111111,user_id.is.null", "1 or 1=1"]) {
      expect(() => assertUuid(bad)).toThrow();
    }
  });
});
