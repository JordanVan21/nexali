import type { CapacitorConfig } from '@capacitor/cli'

/**
 * iOS / Android app configuration. See docs/MOBILE.md.
 *
 * Security choices:
 *   - No `server.url`: the app always runs the bundled build from `dist/`,
 *     never a remote page (a remote URL would let whoever controls it run
 *     code with the app's native plugins).
 *   - WebView debugging off and mixed content blocked.
 *   - The session is stored in the Keychain/Keystore (src/native/secureSessionStorage.ts).
 *
 * appId is the permanent bundle id on both stores: confirm it before the
 * first store upload, it cannot be changed afterwards.
 */
const config: CapacitorConfig = {
  appId: 'com.nexali.app',
  appName: 'Nexali',
  webDir: 'dist',
  backgroundColor: '#111317',
  android: {
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
  },
  ios: {
    webContentsDebuggingEnabled: false,
    contentInset: 'never',
  },
  plugins: {
    SplashScreen: {
      // Hidden by NativeBridge once the app renders; this is only a fallback.
      launchAutoHide: true,
      launchShowDuration: 3000,
      backgroundColor: '#111317',
      showSpinner: false,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#111317',
      overlaysWebView: true,
    },
    Keyboard: {
      resize: 'native',
      resizeOnFullScreen: true,
    },
  },
}

export default config
