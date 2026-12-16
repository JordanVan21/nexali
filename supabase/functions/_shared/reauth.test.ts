import { describe, it, expect, vi } from "vitest";
import { MAX_PASSWORD_LENGTH, verifyPasswordReauth, type ReauthDeps } from "./reauth";

const USER = { id: "user-1", email: "me@example.com" };

function deps(overrides: Partial<ReauthDeps> = {}): ReauthDeps {
  return {
    consumeAttempt: vi.fn(async () => ({ error: null })),
    signInWithPassword: vi.fn(async () => ({ userId: USER.id, error: null })),
    revokeTempSession: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("verifyPasswordReauth (SEC-11)", () => {
  it("accepts the correct password for the session's own account", async () => {
    const d = deps();
    expect(await verifyPasswordReauth(USER, "correct horse", d)).toEqual({ ok: true });
    expect(d.signInWithPassword).toHaveBeenCalledWith(USER.email, "correct horse");
  });

  it("revokes the temporary session after a successful check", async () => {
    const d = deps();
    await verifyPasswordReauth(USER, "pw", d);
    expect(d.revokeTempSession).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, "", 42, { pw: "x" }, "x".repeat(MAX_PASSWORD_LENGTH + 1)])(
    "rejects a missing or malformed password (%s) without spending an attempt",
    async (password) => {
      const d = deps();
      const res = await verifyPasswordReauth(USER, password, d);
      expect(res).toMatchObject({ ok: false, status: 400 });
      expect(d.consumeAttempt).not.toHaveBeenCalled();
      expect(d.signInWithPassword).not.toHaveBeenCalled();
    }
  );

  it("rejects an account without an email", async () => {
    const res = await verifyPasswordReauth({ id: "u", email: null }, "pw", deps());
    expect(res).toMatchObject({ ok: false, status: 400 });
  });

  it("rejects a wrong password with a generic message", async () => {
    const d = deps({ signInWithPassword: vi.fn(async () => ({ userId: null, error: "Invalid login credentials" })) });
    const res = await verifyPasswordReauth(USER, "wrong", d);
    expect(res).toMatchObject({ ok: false, status: 403, message: "Incorrect password." });
    expect(d.revokeTempSession).not.toHaveBeenCalled();
  });

  it("rejects a password that signs in to a different account", async () => {
    const d = deps({ signInWithPassword: vi.fn(async () => ({ userId: "someone-else", error: null })) });
    const res = await verifyPasswordReauth(USER, "pw", d);
    expect(res).toMatchObject({ ok: false, status: 403 });
    expect(d.revokeTempSession).toHaveBeenCalledTimes(1);
  });

  it("counts the attempt before checking the password", async () => {
    const order: string[] = [];
    const d = deps({
      consumeAttempt: vi.fn(async () => (order.push("consume"), { error: null })),
      signInWithPassword: vi.fn(async () => (order.push("signin"), { userId: USER.id, error: null })),
    });
    await verifyPasswordReauth(USER, "pw", d);
    expect(order).toEqual(["consume", "signin"]);
  });

  it("returns 429 and never checks the password once attempts are used up", async () => {
    const d = deps({ consumeAttempt: vi.fn(async () => ({ error: { code: "PT429", message: "Too many requests" } })) });
    const res = await verifyPasswordReauth(USER, "pw", d);
    expect(res).toMatchObject({ ok: false, status: 429 });
    expect(d.signInWithPassword).not.toHaveBeenCalled();
  });

  it("fails closed when the attempt counter errors", async () => {
    const d = deps({ consumeAttempt: vi.fn(async () => ({ error: { code: "XX000", message: "boom" } })) });
    const res = await verifyPasswordReauth(USER, "pw", d);
    expect(res).toMatchObject({ ok: false, status: 500 });
    expect(d.signInWithPassword).not.toHaveBeenCalled();
  });

  it("fails closed when sign-in throws", async () => {
    const d = deps({ signInWithPassword: vi.fn(async () => { throw new Error("network"); }) });
    expect(await verifyPasswordReauth(USER, "pw", d)).toMatchObject({ ok: false, status: 500 });
  });

  it("never puts the password in the result", async () => {
    const d = deps({ signInWithPassword: vi.fn(async () => ({ userId: null, error: "Invalid login credentials" })) });
    const res = await verifyPasswordReauth(USER, "s3cret-value", d);
    expect(JSON.stringify(res)).not.toContain("s3cret-value");
  });
});
