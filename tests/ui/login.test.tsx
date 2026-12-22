import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LoginPage from "@/app/login/page";

afterEach(() => vi.unstubAllEnvs());

// LoginPage returns <Suspense><LoginForms showPassword=... /></Suspense>.
function showPassword(): unknown {
  const root = LoginPage();
  if (!isValidElement(root)) throw new Error("not an element");
  const child = (root.props as { children: unknown }).children;
  if (!isValidElement(child)) throw new Error("no child");
  return (child.props as { showPassword: unknown }).showPassword;
}

describe("login page", () => {
  it("hides the password form on a production deployment", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(showPassword()).toBe(false);
  });
  it("shows it locally and on previews", () => {
    vi.stubEnv("VERCEL_ENV", "");
    expect(showPassword()).toBe(true);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(showPassword()).toBe(true);
  });
});
