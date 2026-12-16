/**
 * Security headers for the static hosting (SEC-09), written to dist/_headers
 * at build time. The `_headers` format is read by Cloudflare Pages (and
 * Netlify). The Supabase origin comes from VITE_SUPABASE_URL, so the CSP
 * names the exact project instead of a *.supabase.co wildcard (which would
 * let injected code send data to any Supabase project).
 *
 * Allowances, and why:
 *   script-src 'unsafe-eval'   heic2any (iPhone HEIC -> JPEG) runs in a blob:
 *                              worker that inherits this policy and compiles
 *                              code with `new Function`. Inline scripts stay
 *                              blocked. Residual risk tracked under SEC-09.
 *   worker-src blob:           that same heic2any worker.
 *   style-src 'unsafe-inline'  Radix UI (react-remove-scroll) and React insert
 *                              <style> tags at runtime.
 *   img-src data: blob:        receipt previews (object URLs) and inline icons.
 *   fonts.googleapis/gstatic   web fonts linked from index.html.
 */

export function supabaseOrigin(url: string | undefined): string {
  if (!url) {
    throw new Error("VITE_SUPABASE_URL is required to build the security headers");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`VITE_SUPABASE_URL is not a valid URL: ${url}`);
  }
  const isLocal = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  if (parsed.protocol !== "https:" && !isLocal) {
    throw new Error("VITE_SUPABASE_URL must use https");
  }
  return parsed.origin;
}

export function contentSecurityPolicy(supabase: string): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    `img-src 'self' data: blob: ${supabase}`,
    `connect-src 'self' ${supabase}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

/**
 * The same policy for a <meta http-equiv> tag in index.html, which is what
 * protects the iOS/Android app (it loads dist/ directly, so _headers never
 * applies there). `frame-ancestors` is ignored in meta tags, so it stays
 * header-only (plus X-Frame-Options).
 */
export function metaContentSecurityPolicy(supabase: string): string {
  return contentSecurityPolicy(supabase)
    .split("; ")
    .filter((d) => !d.startsWith("frame-ancestors"))
    .join("; ");
}

export function buildHeadersFile(supabaseUrl: string | undefined): string {
  const supabase = supabaseOrigin(supabaseUrl);
  return [
    "/*",
    `  Content-Security-Policy: ${contentSecurityPolicy(supabase)}`,
    "  Strict-Transport-Security: max-age=31536000",
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
    "  Cross-Origin-Opener-Policy: same-origin",
    "",
    // Vite fingerprints everything in /assets, so it can be cached forever.
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
  ].join("\n");
}
