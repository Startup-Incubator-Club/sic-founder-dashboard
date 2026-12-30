import { beforeEach, describe, expect, it, vi } from "vitest";

const signInWithPassword = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ serverClient: async () => ({ auth: { signInWithPassword } }) }));
vi.mock("@/lib/invites/signInLink", () => ({ GENERIC_LINK_MESSAGE: "sent", requestSignInLink: vi.fn() }));
vi.mock("@/lib/auth/throttle", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/throttle")>()),
  takeLoginAttempt: async () => true,
  clearLoginAttempts: async () => undefined,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { emailSignInLink, signIn } from "@/app/login/actions";
import { requestSignInLink } from "@/lib/invites/signInLink";

const NEXT = "/oauth/consent?authorization_id=abc";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  signInWithPassword.mockResolvedValue({ error: null });
});

describe("login carries next", () => {
  it("password sign-in returns to a safe next", async () => {
    await expect(signIn({}, form({ email: "a@x", password: "p", next: NEXT }))).rejects.toThrow(`REDIRECT:${NEXT}`);
  });

  it("password sign-in ignores an unsafe next", async () => {
    await expect(signIn({}, form({ email: "a@x", password: "p", next: "https://evil.test" }))).rejects.toThrow("REDIRECT:/");
    await expect(signIn({}, form({ email: "a@x", password: "p", next: "/staff" }))).rejects.toThrow(/^REDIRECT:\/$/);
  });

  it("the emailed link carries only a safe next", async () => {
    await emailSignInLink({}, form({ email: "a@x", next: NEXT }));
    expect(requestSignInLink).toHaveBeenLastCalledWith("a@x", NEXT);
    await emailSignInLink({}, form({ email: "a@x", next: "//evil.test" }));
    expect(requestSignInLink).toHaveBeenLastCalledWith("a@x", null);
  });
});
