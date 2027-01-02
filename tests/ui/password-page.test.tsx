// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getUser: vi.fn(), getClaims: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ serverClient: async () => ({ auth }) }));
vi.mock("@/app/password/actions", () => ({ setPasswordAction: vi.fn() }));
vi.mock("@/app/login/actions", () => ({ emailSignInLink: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import PasswordPage from "@/app/password/page";

const show = async (query: Record<string, string> = {}) =>
  render((await PasswordPage({ searchParams: Promise.resolve(query) })) as ReactElement);
const signedInBy = (method: string) =>
  auth.getClaims.mockResolvedValue({ data: { claims: { amr: [{ method, timestamp: Date.now() / 1000 }] } }, error: null });

beforeEach(() => {
  auth.getUser.mockResolvedValue({ data: { user: { email: "dana@x.test" } }, error: null });
  signedInBy("otp");
});
afterEach(cleanup);

describe("/password", () => {
  it("is for signed-in people", async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(show()).rejects.toThrow("REDIRECT:/login");
  });

  it("a new invite chooses one: no current password, and nothing to skip", async () => {
    await show({ first: "1" });
    expect(screen.getByRole("heading").textContent).toBe("Choose a password");
    expect(screen.getByLabelText("New password").getAttribute("autocomplete")).toBe("new-password");
    expect(screen.queryByLabelText("Current password")).toBeNull();
    expect(screen.queryByRole("link", { name: /skip/i })).toBeNull();
  });

  it("an emailed link sets one, or skips it when they only wanted to sign in", async () => {
    const { container } = await show();
    expect(screen.queryByLabelText("Current password")).toBeNull();
    expect(screen.getByRole("link", { name: /skip/i }).getAttribute("href")).toBe("/");
    expect(container.textContent).toMatch(/signs out your other devices/);
  });

  it("otherwise asks for the current one, and offers a link to people without one", async () => {
    signedInBy("password");
    const { container } = await show({ first: "1" });
    expect(screen.getByRole("heading").textContent).toBe("Change your password");
    expect(screen.getByLabelText("Current password").getAttribute("autocomplete")).toBe("current-password");
    expect(screen.getByRole("button", { name: "Email me a link" })).toBeTruthy();
    expect(container.querySelector<HTMLInputElement>("form input[name=email]")?.value).toBe("dana@x.test");
  });
});
