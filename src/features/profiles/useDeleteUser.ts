import { useMutation } from "@tanstack/react-query";
import { supabase } from "../../supabaseClient";

const FALLBACK_MESSAGE = "Failed to delete your account.";

/**
 * The delete-user Edge Function returns generic, user-safe messages in
 * `{ error }` (e.g. "Incorrect password."). supabase-js wraps any non-2xx
 * response in an error whose `context` is the Response, so read it from there.
 */
async function readFunctionError(error: unknown): Promise<string> {
  const context = (error as { context?: unknown } | null)?.context;
  if (context instanceof Response) {
    try {
      const body = (await context.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error.length > 0) return body.error;
    } catch {
      // Not JSON: fall through to the generic message.
    }
  }
  return FALLBACK_MESSAGE;
}

/**
 * Deletes the signed-in user's account. The server requires the current
 * password (SEC-11); the account to delete comes only from the session.
 */
export function useDeleteUser() {
  return useMutation<void, Error, string>({
    mutationFn: async (password: string) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Not signed in");

      const res = await supabase.functions.invoke("delete-user", {
        body: { password },
        headers: { Authorization: `Bearer ${session.access_token}` },
      });

      if (res.error) throw new Error(await readFunctionError(res.error));
    },
  });
}
