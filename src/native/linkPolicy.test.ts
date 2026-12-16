import { describe, it, expect } from "vitest";
import { deepLinkToRoute, externalBrowserUrl } from "./linkPolicy";

const APP = "capacitor://localhost";
const SITE = "https://nexali.pages.dev";

describe("externalBrowserUrl", () => {
  it("sends other-origin http(s) links to the system browser", () => {
    expect(externalBrowserUrl("https://supabase.com/privacy", APP)).toBe("https://supabase.com/privacy");
    expect(externalBrowserUrl("http://example.org/", APP)).toBe("http://example.org/");
  });

  it("keeps in-app links in the app", () => {
    expect(externalBrowserUrl("/dashboard", APP)).toBeNull();
    expect(externalBrowserUrl(`${APP}/reports`, APP)).toBeNull();
  });

  it.each(["javascript:alert(1)", "data:text/html,<script>x</script>", "file:///etc/passwd", "intent://x#Intent;end", "tel:123", "", null, undefined])(
    "never hands %s to the browser",
    (href) => {
      expect(externalBrowserUrl(href, APP)).toBeNull();
    }
  );
});

describe("deepLinkToRoute", () => {
  it("maps a website link to the same in-app route", () => {
    expect(deepLinkToRoute(`${SITE}/split?id=1`, SITE)).toBe("/split?id=1");
    expect(deepLinkToRoute(`${SITE}/friends`, SITE)).toBe("/friends");
  });

  it.each([
    "https://evil.example/dashboard",
    "https://nexali.pages.dev.evil.example/dashboard",
    "http://nexali.pages.dev/dashboard",
    "nexali://dashboard",
    "javascript:alert(1)",
    "not a url",
  ])("ignores %s", (url) => {
    expect(deepLinkToRoute(url, SITE)).toBeNull();
  });

  it("does not turn a protocol-relative path into a route", () => {
    expect(deepLinkToRoute(`${SITE}//evil.example/x`, SITE)).toBeNull();
  });
});
