import { describe, it, expect, vi, beforeEach } from "vitest";

const createClient = vi.fn(() => ({}));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
const isNativeApp = vi.fn();
vi.mock("./platform", () => ({ isNativeApp: () => isNativeApp() }));

describe("Supabase client storage per platform", () => {
  beforeEach(() => {
    vi.resetModules();
    createClient.mockClear();
  });

  it("uses supabase-js defaults on the website", async () => {
    isNativeApp.mockReturnValue(false);
    await import("../supabaseClient");
    expect(createClient).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined);
  });

  it("uses Keychain/Keystore storage and ignores URL tokens in the native app", async () => {
    isNativeApp.mockReturnValue(true);
    const { secureSessionStorage } = await import("./secureSessionStorage");
    await import("../supabaseClient");
    expect(createClient).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      auth: { storage: secureSessionStorage, detectSessionInUrl: false },
    });
  });
});
