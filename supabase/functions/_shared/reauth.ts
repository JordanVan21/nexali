/**
 * Reauthentication for sensitive Edge Function operations (SEC-11).
 *
 * A valid session JWT alone is not enough to delete an account: the caller
 * must also re-enter their password. The check runs server-side, before
 * anything destructive happens.
 *
 * Dependencies are injected so the decision logic can be unit-tested
 * without a network or a Supabase project.
 */

export type ReauthResult =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 429 | 500; message: string; logDetail?: unknown };

export interface ReauthDeps {
  /** Spends one of the caller's reauth attempts (consume_reauth_attempt RPC, with the user's JWT). */
  consumeAttempt: () => Promise<{ error: { code?: string; message?: string } | null }>;
  /** Signs in on a throwaway client; returns the user id the password belongs to. */
  signInWithPassword: (email: string, password: string) => Promise<{ userId: string | null; error: unknown }>;
  /** Revokes the throwaway session created by signInWithPassword. */
  revokeTempSession: () => Promise<void>;
}

export const MAX_PASSWORD_LENGTH = 256;

export async function verifyPasswordReauth(
  user: { id: string; email?: string | null },
  password: unknown,
  deps: ReauthDeps
): Promise<ReauthResult> {
  if (typeof password !== "string" || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, status: 400, message: "Enter your password to confirm." };
  }
  if (!user.email) {
    return { ok: false, status: 400, message: "Password confirmation isn't available for this account." };
  }

  // Count the attempt before checking the password, so guesses are bounded.
  const { error: attemptErr } = await deps.consumeAttempt();
  if (attemptErr) {
    if (attemptErr.code === "PT429") {
      return { ok: false, status: 429, message: "Too many attempts. Please try again later." };
    }
    return { ok: false, status: 500, message: "We couldn't verify your password. Please try again.", logDetail: attemptErr.message };
  }

  let signedIn = false;
  try {
    const { userId, error } = await deps.signInWithPassword(user.email, password);
    signedIn = !error && userId !== null;
    // The password must belong to the same account as the session.
    if (error || userId !== user.id) {
      return { ok: false, status: 403, message: "Incorrect password.", logDetail: error ?? "user id mismatch" };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, status: 500, message: "We couldn't verify your password. Please try again.", logDetail: e };
  } finally {
    if (signedIn) {
      try {
        await deps.revokeTempSession();
      } catch (e) {
        console.error("[reauth] failed to revoke temporary session:", e);
      }
    }
  }
}
