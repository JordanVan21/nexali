import { describe, it, expect } from "vitest";
import { buildHeadersFile, contentSecurityPolicy, metaContentSecurityPolicy, supabaseOrigin } from "./securityHeaders";

const URL_ = "https://abcdefghijklmnopqrst.supabase.co";

describe("security headers (SEC-09)", () => {
  const file = buildHeadersFile(URL_);
  const csp = contentSecurityPolicy(URL_);
  const directive = (name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

  it("applies the headers to every path", () => {
    expect(file.startsWith("/*\n")).toBe(true);
    for (const h of [
      "Content-Security-Policy:",
      "Strict-Transport-Security: max-age=31536000",
      "X-Content-Type-Options: nosniff",
      "X-Frame-Options: DENY",
      "Referrer-Policy: strict-origin-when-cross-origin",
      "Permissions-Policy:",
      "Cross-Origin-Opener-Policy: same-origin",
    ]) {
      expect(file).toContain(`  ${h}`);
    }
  });

  it("names the exact Supabase project, never a wildcard", () => {
    expect(directive("connect-src")).toBe(`connect-src 'self' ${URL_}`);
    expect(csp).not.toContain("*");
  });

  it("blocks inline scripts, plugins, framing and base/form hijacking", () => {
    expect(directive("script-src")).not.toContain("'unsafe-inline'");
    expect(directive("script-src")).not.toMatch(/https?:|data:|blob:/);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp.startsWith("default-src 'self'")).toBe(true);
  });

  it("caches fingerprinted assets only", () => {
    expect(file).toContain("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
  });

  it("strips any path from the Supabase URL", () => {
    expect(supabaseOrigin(`${URL_}/rest/v1/`)).toBe(URL_);
  });

  it.each([undefined, "", "not a url", "http://abcdefghijklmnopqrst.supabase.co"])(
    "fails the build for a missing or unsafe Supabase URL (%s)",
    (bad) => {
      expect(() => buildHeadersFile(bad)).toThrow();
    }
  );

  it("allows a local Supabase over http for local builds", () => {
    expect(supabaseOrigin("http://127.0.0.1:54321")).toBe("http://127.0.0.1:54321");
  });

  it("uses the same policy in the meta tag for the native app, minus header-only frame-ancestors", () => {
    const meta = metaContentSecurityPolicy(URL_);
    expect(meta).not.toContain("frame-ancestors");
    expect(meta).toBe(csp.split("; ").filter((d) => !d.startsWith("frame-ancestors")).join("; "));
  });
});
