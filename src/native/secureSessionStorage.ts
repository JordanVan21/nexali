import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";

/**
 * Supabase Auth storage for the native apps: the session (access and
 * refresh tokens) lives in the iOS Keychain / Android Keystore instead of
 * the WebView's localStorage, where any script in the page could read it.
 *
 * Native only. The plugin's web fallback is base64 in localStorage (not
 * encryption), so the website keeps supabase-js's default storage.
 */
export const secureSessionStorage = {
  async getItem(key: string): Promise<string | null> {
    try {
      const { value } = await SecureStoragePlugin.get({ key });
      return value;
    } catch {
      // The plugin rejects when the key doesn't exist.
      return null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    await SecureStoragePlugin.set({ key, value });
  },
  async removeItem(key: string): Promise<void> {
    try {
      await SecureStoragePlugin.remove({ key });
    } catch {
      // Already absent.
    }
  },
};
