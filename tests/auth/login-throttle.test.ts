import { beforeEach, describe, expect, it, vi } from "vitest";

const signInWithPassword = vi.fn();
const takeLoginAttempt = vi.fn();
const clearLoginAttempts = vi.fn();
let requestHeaders = new Headers();

vi.mock("@/lib/supabase/server", () => ({ serverClient: async () => ({ auth: { signInWithPassword } }) }));
vi.mock("@/lib/invites/signInLink", () => ({ GENERIC_LINK_MESSAGE: "sent", requestSignInLink: vi.fn() }));
vi.mock("@/lib/auth/throttle", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/throttle")>()),
  takeLoginAttempt: (...a: unknown[]) => takeLoginAttempt(...a),
  clearLoginAttempts: (...a: unknown[]) => clearLoginAttempts(...a),
}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { emailSignInLink, signIn } from "@/app/login/actions";
import { TOO_MANY_MESSAGE, UNAVAILABLE_MESSAGE } from "@/lib/auth/throttle";
import { requestSignInLink } from "@/lib/invites/signInLink";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  requestHeaders = new Headers({ "x-real-ip": "203.0.113.7" });
  signInWithPassword.mockResolvedValue({ error: null });
  takeLoginAttempt.mockResolvedValue(true);
  clearLoginAttempts.mockResolvedValue(undefined);
});

describe("password sign-in is rate limited", () => {
  it("counts the attempt by email and visitor IP before asking Supabase", async () => {
    await expect(signIn({}, form({ email: " A@X.test ", password: "p" }))).rejects.toThrow("REDIRECT:/");
    expect(takeLoginAttempt).toHaveBeenCalledWith("password", "A@X.test", "203.0.113.7");
  });

  it("refuses without calling Supabase once over the limit", async () => {
    takeLoginAttempt.mockResolvedValue(false);
    const r = await signIn({}, form({ email: "a@x.test", password: "p" }));
    expect(r).toEqual({ ok: false, message: TOO_MANY_MESSAGE });
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("clears the email's count after a successful sign-in only", async () => {
    signInWithPassword.mockResolvedValueOnce({ error: { message: "bad" } });
    await signIn({}, form({ email: "a@x.test", password: "wrong" }));
    expect(clearLoginAttempts).not.toHaveBeenCalled();
    await expect(signIn({}, form({ email: "a@x.test", password: "right" }))).rejects.toThrow("REDIRECT:/");
    expect(clearLoginAttempts).toHaveBeenCalledWith("a@x.test");
  });

  it("fails closed when the limiter is unreachable", async () => {
    takeLoginAttempt.mockRejectedValue(new Error("db down"));
    const r = await signIn({}, form({ email: "a@x.test", password: "p" }));
    expect(r).toEqual({ ok: false, message: UNAVAILABLE_MESSAGE });
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("a failed clear does not block a correct sign-in", async () => {
    clearLoginAttempts.mockRejectedValue(new Error("db hiccup"));
    await expect(signIn({}, form({ email: "a@x.test", password: "p" }))).rejects.toThrow("REDIRECT:/");
  });
});

describe("sign-in link requests are rate limited", () => {
  it("counts the request and sends as before", async () => {
    const r = await emailSignInLink({}, form({ email: "a@x.test" }));
    expect(r).toEqual({ ok: true, message: "sent" });
    expect(takeLoginAttempt).toHaveBeenCalledWith("link", "a@x.test", "203.0.113.7");
    expect(requestSignInLink).toHaveBeenCalledWith("a@x.test", null);
  });

  it("sends nothing once over the limit", async () => {
    takeLoginAttempt.mockResolvedValue(false);
    const r = await emailSignInLink({}, form({ email: "a@x.test" }));
    expect(r).toEqual({ ok: false, message: TOO_MANY_MESSAGE });
    expect(requestSignInLink).not.toHaveBeenCalled();
  });

  it("fails closed when the limiter is unreachable", async () => {
    takeLoginAttempt.mockRejectedValue(new Error("db down"));
    const r = await emailSignInLink({}, form({ email: "a@x.test" }));
    expect(r).toEqual({ ok: false, message: UNAVAILABLE_MESSAGE });
    expect(requestSignInLink).not.toHaveBeenCalled();
  });
});
