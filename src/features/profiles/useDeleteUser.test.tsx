import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useDeleteUser } from "./useDeleteUser";

vi.mock("../../supabaseClient", () => ({
  supabase: {
    auth: { getSession: vi.fn() },
    functions: { invoke: vi.fn() },
  },
}));

import { supabase } from "../../supabaseClient";

const getSession = vi.mocked(supabase.auth.getSession);
const invoke = vi.mocked(supabase.functions.invoke);

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function signedIn() {
  getSession.mockResolvedValue({
    data: { session: { access_token: "jwt", user: { id: "u1" } } },
    error: null,
  } as never);
}

function httpError(status: number, body: unknown) {
  return { message: "Edge Function returned a non-2xx status code", context: new Response(JSON.stringify(body), { status }) };
}

describe("useDeleteUser (SEC-11)", () => {
  afterEach(() => vi.clearAllMocks());

  it("sends only the password; the account comes from the session server-side", async () => {
    signedIn();
    invoke.mockResolvedValue({ data: { ok: true }, error: null } as never);
    const { result } = renderHook(() => useDeleteUser(), { wrapper });

    result.current.mutate("hunter22");

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invoke).toHaveBeenCalledWith("delete-user", {
      body: { password: "hunter22" },
      headers: { Authorization: "Bearer jwt" },
    });
  });

  it("surfaces the server's safe message for a wrong password", async () => {
    signedIn();
    invoke.mockResolvedValue({ data: null, error: httpError(403, { error: "Incorrect password." }) } as never);
    const { result } = renderHook(() => useDeleteUser(), { wrapper });

    result.current.mutate("wrong");

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("Incorrect password.");
  });

  it("surfaces the rate-limit message", async () => {
    signedIn();
    invoke.mockResolvedValue({ data: null, error: httpError(429, { error: "Too many attempts. Please try again later." }) } as never);
    const { result } = renderHook(() => useDeleteUser(), { wrapper });

    result.current.mutate("pw");

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toMatch(/too many attempts/i);
  });

  it("falls back to a generic message when the response isn't JSON", async () => {
    signedIn();
    invoke.mockResolvedValue({ data: null, error: { message: "x", context: new Response("<html>", { status: 502 }) } } as never);
    const { result } = renderHook(() => useDeleteUser(), { wrapper });

    result.current.mutate("pw");

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("Failed to delete your account.");
  });

  it("does not call the function without a session", async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: null } as never);
    const { result } = renderHook(() => useDeleteUser(), { wrapper });

    result.current.mutate("pw");

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(invoke).not.toHaveBeenCalled();
  });
});
