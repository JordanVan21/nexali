import { Capacitor } from "@capacitor/core";

/** True inside the iOS/Android app (Capacitor), false on the website. */
export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

/**
 * The public website's origin (VITE_SITE_URL), e.g. https://nexali.pages.dev.
 * Inside the app the page origin is capacitor://localhost or
 * https://localhost, which can't receive email links, so auth emails and
 * shared links point at the website instead.
 */
export function siteOrigin(raw: string | undefined = import.meta.env.VITE_SITE_URL): string {
  if (!raw) {
    throw new Error("VITE_SITE_URL must be set for the mobile app build");
  }
  const url = new URL(raw);
  if (url.protocol !== "https:") {
    throw new Error("VITE_SITE_URL must use https");
  }
  return url.origin;
}

/** Where auth emails (verify, reset password) should send the user. */
export function authRedirectUrl(path: string, native: boolean = isNativeApp()): string {
  const origin = native ? siteOrigin() : window.location.origin;
  return `${origin}${path}`;
}
