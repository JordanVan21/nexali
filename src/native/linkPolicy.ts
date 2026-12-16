import { getSafeRedirectPath } from "../lib/routes";

/**
 * Pure URL decisions for the native app, kept separate from the Capacitor
 * listeners so they can be unit-tested.
 */

/**
 * Should this link open in the system browser instead of inside the app?
 * Only absolute http(s) links to another origin. Anything else (javascript:,
 * data:, file:, custom schemes) is never handed to the browser.
 */
export function externalBrowserUrl(href: string | null | undefined, appOrigin: string): string | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, appOrigin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.origin === appOrigin) return null;
  return url.href;
}

/**
 * Maps an incoming deep link (Universal Link / App Link) to an in-app route.
 * Only links on the Nexali website's own host are accepted, and the path
 * goes through the same same-site check as the sign-in redirect. Returns
 * null for anything else, which is ignored.
 *
 * Auth tokens in the URL are not processed here: email verification and
 * password reset finish on the website (see docs/MOBILE.md).
 */
export function deepLinkToRoute(rawUrl: string, siteOrigin: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.origin !== siteOrigin) return null;
  const candidate = `${url.pathname}${url.search}`;
  const safe = getSafeRedirectPath(candidate, "");
  return safe || null;
}
