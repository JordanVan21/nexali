# Mobile apps (iOS and Android)

Nexali ships as one React codebase on three targets: the website (Cloudflare Pages) and iOS/Android apps built with [Capacitor](https://capacitorjs.com). The apps bundle the same `dist/` build and run it in a native WebView.

## Status

| Piece | State |
|---|---|
| Capacitor config, plugins | Done ([capacitor.config.ts](../capacitor.config.ts)) |
| Session in Keychain / Keystore | Done ([src/native/secureSessionStorage.ts](../src/native/secureSessionStorage.ts)) |
| Back button, external links, deep-link routing, status bar, splash | Done ([src/native/NativeBridge.tsx](../src/native/NativeBridge.tsx)) |
| CSP inside the app | Done (meta tag injected at build) |
| Safe areas, keyboard | Done (CSS `env(safe-area-inset-*)`, Keyboard plugin) |
| `ios/` and `android/` projects | **Not generated yet**: needs Xcode and Android Studio |
| App icons, splash artwork | To do |
| Universal Links / App Links | Planned (needs the website's domain) |

## Prerequisites

- **iOS:** a Mac with Xcode (App Store), plus an Apple Developer account to install on devices or publish.
- **Android:** Android Studio (includes the SDK and an emulator); a Google Play Console account to publish.

## One-time setup

1. Confirm the bundle id in `capacitor.config.ts` (`com.nexali.app`). It is permanent once published on either store.
2. Add the website origin to `.env` (the app's own origin can't receive email links):

   ```bash
   VITE_SITE_URL=https://nexali.pages.dev   # or your custom domain
   ```

3. Generate the native projects and commit them:

   ```bash
   npm run build
   npx cap add ios
   npx cap add android
   ```

4. Allow the app origins for the Edge Functions' CORS, next to the website's origin:

   ```bash
   npx supabase secrets set ALLOWED_ORIGINS=https://nexali.pages.dev,capacitor://localhost,https://localhost
   ```

## Everyday build

```bash
npm run build && npx cap sync     # copy the web build and plugins into ios/ and android/
npx cap open ios                  # build and run from Xcode
npx cap open android              # build and run from Android Studio
```

Run `npx cap sync` after every web change or plugin install.

## How it works

| Concern | Behavior |
|---|---|
| Session storage | Access and refresh tokens are stored in the iOS Keychain / Android Keystore, not WebView `localStorage`. The website keeps supabase-js defaults. |
| Auth emails | Sign-up verification and password reset links point to the website (`VITE_SITE_URL`) and finish there. After verifying, the user signs in inside the app. |
| External links | Any http(s) link to another site opens in the system browser. Other schemes (`javascript:`, `data:`, `file:`, `intent:`) are never opened. |
| Deep links | A link to the website's own host (e.g. `https://nexali.pages.dev/split`) opens that route in the app, through the same same-site check as the sign-in redirect. Links to any other host are ignored. |
| Android back button | Goes back in app history; exits on the first screen. |
| CSP | The same policy as the website, as a `<meta>` tag (the `_headers` file doesn't apply inside the app). |
| WebView hardening | No `server.url` (always the bundled build, never a remote page); WebView debugging off; mixed content blocked. |

## Deep links (Universal Links / App Links)

Planned once the website has its final domain:

1. **iOS:** enable *Associated Domains* (`applinks:<domain>`) in Xcode and publish `/.well-known/apple-app-site-association` on the website with the app's Team ID and bundle id.
2. **Android:** add an intent filter with `android:autoVerify="true"` for `https://<domain>` and publish `/.well-known/assetlinks.json` with the app's signing certificate SHA-256.
3. Both files go in `public/.well-known/` so Cloudflare Pages serves them.

Custom URL schemes (`nexali://`) are deliberately not used: any app can register the same scheme and intercept links. Verified https links can only open the real app.

**Auth links inside the app** (future): when email links should open the app directly, switch the native client to the PKCE flow and exchange the code on `appUrlOpen`. With PKCE, an intercepted link is useless without the verifier stored on the device.

## Store release checklist

- [ ] App icons and splash screens (`npx @capacitor/assets generate` from a 1024×1024 source)
- [ ] Release signing (Xcode automatic signing; Android upload keystore kept out of git)
- [ ] Privacy details: App Store privacy labels and Play Data safety form (financial info, email, name, photos for receipts, processed by AWS Textract and not stored)
- [ ] In-app account deletion (done; required by both stores)
- [ ] Verify on a device: sign-in persists across restarts, sign-out clears it, receipt photo upload (including HEIC), external links, back button, keyboard over forms, safe areas on notched phones
- [ ] Check the device console for CSP violations
