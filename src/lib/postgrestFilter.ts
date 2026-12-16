/**
 * Safe building blocks for PostgREST filter strings (SEC-25).
 *
 * `.or("col.op.value,...")` is a mini-language: `,` `.` `:` `(` `)` and `"`
 * are syntax. Interpolating user text raw lets it add, remove or regroup
 * conditions. PostgREST's documented escape is to double-quote the value and
 * backslash-escape `"` and `\` inside it, so the value is always one literal.
 *
 * Row-level security and the explicit `.eq("user_id", ...)` still bound every
 * query to the caller's own rows; this keeps user text from changing the
 * query's shape at all.
 */

/** Quotes a value so PostgREST reads it as a single literal. */
export function quoteFilterValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * An ILIKE "contains" pattern for user text: LIKE wildcards (`%`, `_`) and the
 * LIKE escape character (`\`) in the text match literally, then the whole
 * pattern is quoted for the filter string.
 */
export function ilikeContains(text: string): string {
  const literal = text.replace(/[\\%_]/g, (c) => `\\${c}`);
  return quoteFilterValue(`%${literal}%`);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Rejects anything that isn't a UUID before it goes into a filter string. */
export function assertUuid(value: string): string {
  if (!UUID.test(value)) {
    throw new Error("Invalid user id");
  }
  return value;
}
