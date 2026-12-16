import type { QueryClient } from "@tanstack/react-query";
import type { AuthChangeEvent, Session, Subscription } from "@supabase/supabase-js";
import { qk } from "../features/querykeys";

type AuthListener = {
  onAuthStateChange: (cb: (event: AuthChangeEvent, session: Session | null) => void) => {
    data: { subscription: Pick<Subscription, "unsubscribe"> };
  };
};

/**
 * App-wide auth-state handling for the query cache (SEC-19).
 *
 * The explicit Sign out button already clears the cache, but a session can
 * also end without it: expiry, a sign-out in another tab (supabase-js
 * relays it here), or a different account signing in. In every such case,
 * drop all cached data from the previous user and publish the new auth
 * state to the user query, so AuthGate re-renders immediately (redirecting
 * to Sign In, or rendering for the new user) instead of showing stale data.
 *
 * Token refreshes and other events for the same user change nothing.
 * Returns an unsubscribe function.
 */
export function startAuthCacheSync(auth: AuthListener, queryClient: QueryClient): () => void {
  // undefined until the first event (INITIAL_SESSION) tells us who is signed in.
  let currentUserId: string | null | undefined;

  const { data } = auth.onAuthStateChange((event, session) => {
    const nextUser = session?.user ?? null;
    const nextUserId = nextUser?.id ?? null;
    const userChanged = currentUserId !== undefined && nextUserId !== currentUserId;

    if (event === "SIGNED_OUT" || userChanged) {
      // Remove everything except the user query, then update that one in
      // place: removing it would leave its mounted observer (AuthGate)
      // holding the old user until some unrelated re-render.
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== qk.user[0] });
      queryClient.setQueryData(qk.user, nextUser);
    }

    currentUserId = nextUserId;
  });

  return () => data.subscription.unsubscribe();
}
