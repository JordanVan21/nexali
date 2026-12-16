import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";
import { isNativeApp, siteOrigin } from "./platform";
import { deepLinkToRoute, externalBrowserUrl } from "./linkPolicy";

/**
 * Native-only behavior for the iOS/Android app. Renders nothing; on the
 * website it does nothing at all.
 *
 * - Android back button: go back in the app's history, or leave the app.
 * - External links open in the system browser, never inside the app's
 *   WebView (which has the session).
 * - Deep links on the website's own host open the matching in-app route.
 * - Status bar matches the dark theme; the splash screen hides once the app
 *   has rendered.
 */
export function NativeBridge() {
  const navigate = useNavigate();

  useEffect(() => {
    if (!isNativeApp()) return;

    const appOrigin = window.location.origin;
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];

    handles.push(
      App.addListener("backButton", ({ canGoBack }) => {
        if (canGoBack) window.history.back();
        else void App.exitApp();
      })
    );

    handles.push(
      App.addListener("appUrlOpen", ({ url }) => {
        let origin: string;
        try {
          origin = siteOrigin();
        } catch {
          return;
        }
        const route = deepLinkToRoute(url, origin);
        if (route) navigate(route);
      })
    );

    function onClick(event: MouseEvent) {
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!anchor) return;
      const target = externalBrowserUrl(anchor.getAttribute("href"), appOrigin);
      if (!target) return;
      event.preventDefault();
      void Browser.open({ url: target });
    }
    document.addEventListener("click", onClick, true);

    void StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
    void SplashScreen.hide().catch(() => {});

    return () => {
      document.removeEventListener("click", onClick, true);
      for (const h of handles) void h.then((l) => l.remove());
    };
  }, [navigate]);

  return null;
}
