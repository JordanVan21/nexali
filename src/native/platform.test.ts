import { describe, it, expect } from "vitest";
import { authRedirectUrl, siteOrigin } from "./platform";

describe("siteOrigin", () => {
  it("returns the https origin", () => {
    expect(siteOrigin("https://nexali.pages.dev/some/path")).toBe("https://nexali.pages.dev");
  });

  it.each([undefined, "", "http://nexali.pages.dev", "capacitor://localhost"])("rejects %s", (raw) => {
    expect(() => siteOrigin(raw)).toThrow();
  });
});

describe("authRedirectUrl", () => {
  it("uses the current origin on the website", () => {
    expect(authRedirectUrl("/verify-email", false)).toBe(`${window.location.origin}/verify-email`);
  });
});
