import { describe, it, expect, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { startAuthCacheSync } from "./authCacheSync";
import { qk } from "../features/querykeys";

type Cb = (event: AuthChangeEvent, session: Session | null) => void;

function setup() {
  let emit!: Cb;
  const unsubscribe = vi.fn();
  const auth = {
    onAuthStateChange: (cb: Cb) => {
      emit = cb;
      return { data: { subscription: { unsubscribe } } };
    },
  };
  const qc = new QueryClient();
  const stop = startAuthCacheSync(auth, qc);
  return { emit: (e: AuthChangeEvent, s: Session | null) => emit(e, s), qc, stop, unsubscribe };
}

const session = (id: string) => ({ user: { id } }) as unknown as Session;

function seed(qc: QueryClient, userId: string) {
  qc.setQueryData(qk.user, { id: userId });
  qc.setQueryData(["transactions", userId], [{ id: 1, note: "private" }]);
  qc.setQueryData(["budgets", userId], [{ id: 2 }]);
}

const dataKeys = (qc: QueryClient) =>
  qc.getQueryCache().getAll().map((q) => q.queryKey[0]).filter((k) => k !== "user");

describe("startAuthCacheSync (SEC-19)", () => {
  it("does nothing on the initial session or token refresh for the same user", () => {
    const { emit, qc } = setup();
    emit("INITIAL_SESSION", session("a"));
    seed(qc, "a");
    emit("TOKEN_REFRESHED", session("a"));
    emit("USER_UPDATED", session("a"));
    expect(dataKeys(qc)).toEqual(["transactions", "budgets"]);
  });

  it("drops all cached data and publishes null on sign-out (e.g. from another tab or expiry)", () => {
    const { emit, qc } = setup();
    emit("INITIAL_SESSION", session("a"));
    seed(qc, "a");

    emit("SIGNED_OUT", null);

    expect(dataKeys(qc)).toEqual([]);
    expect(qc.getQueryData(qk.user)).toBeNull();
  });

  it("drops the previous user's data when a different user signs in", () => {
    const { emit, qc } = setup();
    emit("INITIAL_SESSION", session("a"));
    seed(qc, "a");

    emit("SIGNED_IN", session("b"));

    expect(dataKeys(qc)).toEqual([]);
    expect(qc.getQueryData<{ id: string }>(qk.user)?.id).toBe("b");
  });

  it("notifies a mounted user observer (AuthGate) so it re-renders immediately", () => {
    const { emit, qc } = setup();
    emit("INITIAL_SESSION", session("a"));
    seed(qc, "a");
    const observer = new QueryObserver(qc, { queryKey: qk.user, enabled: false });
    const seen: unknown[] = [];
    const unsub = observer.subscribe((r) => seen.push(r.data));

    emit("SIGNED_OUT", null);

    expect(seen.at(-1)).toBeNull();
    unsub();
  });

  it("handles a sign-in after starting signed out", () => {
    const { emit, qc } = setup();
    emit("INITIAL_SESSION", null);
    qc.setQueryData(qk.user, null);

    emit("SIGNED_IN", session("a"));

    expect(qc.getQueryData<{ id: string }>(qk.user)?.id).toBe("a");
  });

  it("unsubscribes when stopped", () => {
    const { stop, unsubscribe } = setup();
    stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
