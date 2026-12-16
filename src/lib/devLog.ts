/**
 * Logs an error to the browser console in development only (SEC-21).
 *
 * Raw Supabase errors can contain emails or internal database messages, and
 * a production console is readable by anyone with the browser open (and by
 * extensions). Users see safe messages through the UI instead.
 */
export function devError(...args: unknown[]): void {
  if (import.meta.env.DEV) {
    console.error(...args);
  }
}
