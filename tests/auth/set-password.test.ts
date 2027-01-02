import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getUser: vi.fn(), getClaims: vi.fn(), signInWithPassword: vi.fn(), updateUser: vi.fn() }));
const takeLoginAttempt = vi.hoisted(() => vi.fn());
const clearLoginAttempts = vi.hoisted(() => vi.fn());
const passwordProblem = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ serverClient: async () => ({ auth }) }));
vi.mock("@/lib/auth/throttle", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/throttle")>()),
  takeLoginAttempt,
  clearLoginAttempts,
}));
vi.mock("@/lib/auth/password", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/password")>()),
  passwordProblem,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-real-ip": "203.0.113.7" }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { setPasswordAction } from "@/app/password/actions";
import { TOO_MANY_MESSAGE, UNAVAILABLE_MESSAGE } from "@/lib/auth/throttle";

const NEW = "maple stapler orbit";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const signedInBy = (method: string) =>
  auth.getClaims.mockResolvedValue({ data: { claims: { amr: [{ method, timestamp: Date.now() / 1000 }] } }, error: null });

beforeEach(() => {
  vi.resetAllMocks();
  auth.getUser.mockResolvedValue({ data: { user: { email: "dana@x.test" } }, error: null });
  auth.signInWithPassword.mockResolvedValue({ error: null });
  auth.updateUser.mockResolvedValue({ error: null });
  takeLoginAttempt.mockResolvedValue(true);
  clearLoginAttempts.mockResolvedValue(undefined);
  passwordProblem.mockResolvedValue(null);
  signedInBy("otp");
});

describe("setting a password", () => {
  it("sends a signed-out visitor to sign in", async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(setPasswordAction({}, form({ password: NEW }))).rejects.toThrow("REDIRECT:/login");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("right after an emailed link, saves it and goes to the dashboard", async () => {
    await expect(setPasswordAction({}, form({ password: NEW }))).rejects.toThrow(/^REDIRECT:\/$/);
    expect(auth.updateUser).toHaveBeenCalledWith({ password: NEW });
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("checks the new password against the session's own email, not one sent by the form", async () => {
    passwordProblem.mockResolvedValue("Too common.");
    const r = await setPasswordAction({}, form({ password: "password12345", email: "other@x.test" }));
    expect(passwordProblem).toHaveBeenCalledWith("password12345", "dana@x.test");
    expect(r).toEqual({ ok: false, message: "Too common." });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("says so when it's already their password", async () => {
    auth.updateUser.mockResolvedValue({ error: { code: "same_password" } });
    expect((await setPasswordAction({}, form({ password: NEW }))).message).toMatch(/already your password/);
  });

  it("on any other refusal, logs the code only and asks them to try again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    auth.updateUser.mockResolvedValue({ error: { code: "unexpected_failure", message: `boom ${NEW}` } });
    expect(await setPasswordAction({}, form({ password: NEW }))).toMatchObject({ ok: false });
    expect(JSON.stringify(log.mock.calls)).toContain("unexpected_failure");
    expect(JSON.stringify(log.mock.calls)).not.toContain(NEW);
  });
});

describe("changing it in a session that didn't just come from a link", () => {
  beforeEach(() => signedInBy("password"));

  it("needs the current password", async () => {
    expect(await setPasswordAction({}, form({ password: NEW }))).toMatchObject({ ok: false, message: expect.stringMatching(/current password/) });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("refuses a wrong one, counting it like a sign-in", async () => {
    auth.signInWithPassword.mockResolvedValue({ error: { code: "invalid_credentials" } });
    expect(await setPasswordAction({}, form({ password: NEW, current: "nope" }))).toMatchObject({ ok: false });
    expect(takeLoginAttempt).toHaveBeenCalledWith("password", "dana@x.test", "203.0.113.7");
    expect(clearLoginAttempts).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("stops at the limit, and when the limit can't be checked", async () => {
    takeLoginAttempt.mockResolvedValueOnce(false);
    expect((await setPasswordAction({}, form({ password: NEW, current: "old" }))).message).toBe(TOO_MANY_MESSAGE);
    takeLoginAttempt.mockRejectedValueOnce(new Error("db down"));
    expect((await setPasswordAction({}, form({ password: NEW, current: "old" }))).message).toBe(UNAVAILABLE_MESSAGE);
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("with the right one, saves the new one and says what got signed out", async () => {
    const r = await setPasswordAction({}, form({ password: NEW, current: "old" }));
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "dana@x.test", password: "old" });
    expect(auth.updateUser).toHaveBeenCalledWith({ password: NEW, current_password: "old" });
    expect(clearLoginAttempts).toHaveBeenCalledWith("dana@x.test");
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/signed out/) });
  });
});
