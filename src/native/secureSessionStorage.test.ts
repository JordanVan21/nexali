import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: { get: vi.fn(), set: vi.fn(), remove: vi.fn() },
}));

import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";
import { secureSessionStorage } from "./secureSessionStorage";

const plugin = vi.mocked(SecureStoragePlugin);

describe("secureSessionStorage (native session in Keychain/Keystore)", () => {
  afterEach(() => vi.clearAllMocks());

  it("reads a stored session", async () => {
    plugin.get.mockResolvedValue({ value: "session-json" });
    expect(await secureSessionStorage.getItem("sb-auth")).toBe("session-json");
  });

  it("returns null for a missing key instead of throwing", async () => {
    plugin.get.mockRejectedValue("Item with given key does not exist");
    expect(await secureSessionStorage.getItem("sb-auth")).toBeNull();
  });

  it("writes through to secure storage", async () => {
    plugin.set.mockResolvedValue({ value: true });
    await secureSessionStorage.setItem("sb-auth", "v");
    expect(plugin.set).toHaveBeenCalledWith({ key: "sb-auth", value: "v" });
  });

  it("removing a missing key is not an error", async () => {
    plugin.remove.mockRejectedValue("Item with given key does not exist");
    await expect(secureSessionStorage.removeItem("sb-auth")).resolves.toBeUndefined();
  });
});
