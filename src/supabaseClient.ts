import { createClient } from "@supabase/supabase-js";
import type { Database } from "./types/database.types";
import { isNativeApp } from "./native/platform";
import { secureSessionStorage } from "./native/secureSessionStorage";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnon = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

// In the native app the session is kept in the Keychain/Keystore, and the
// page URL (capacitor://localhost) never carries auth tokens. The website
// keeps supabase-js defaults.
export const supabase = createClient<Database>(
  supabaseUrl,
  supabaseAnon,
  isNativeApp() ? { auth: { storage: secureSessionStorage, detectSessionInUrl: false } } : undefined
);
