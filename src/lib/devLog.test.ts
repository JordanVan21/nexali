import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { devError } from "./devLog";

describe("devError (SEC-21)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("logs in development", () => {
    vi.stubEnv("DEV", true);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    devError("Auth error:", "detail");
    expect(spy).toHaveBeenCalledWith("Auth error:", "detail");
  });

  it("stays silent in production", () => {
    vi.stubEnv("DEV", false);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    devError("Auth error:", "user@example.com");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("browser code logging", () => {
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return files(full);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [full] : [];
    });
  }

  it("uses devError instead of raw console calls", () => {
    const offenders = files(SRC)
      .filter((f) => !f.endsWith(path.join("lib", "devLog.ts")))
      .filter((f) => /\bconsole\.(log|error|warn|info|debug)\(/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
