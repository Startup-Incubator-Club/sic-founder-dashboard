// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loginAction = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => ({ value: "" }));
vi.mock("@/app/login/actions", () => ({ loginAction }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(query.value) }));

import LoginPage from "@/app/login/page";

beforeEach(() => {
  query.value = "";
  loginAction.mockReset().mockResolvedValue({ ok: false, message: "Nope." });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const sent = () => Object.fromEntries(loginAction.mock.calls[0][1] as FormData);

describe("login page", () => {
  it("asks for an email and password on the live site too", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    render(<LoginPage />);
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("password");
  });

  it("signs in with both, and keeps the email when it didn't work", async () => {
    render(<LoginPage />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "dana@x.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "maple stapler orbit" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Nope.");
    expect(sent()).toEqual({ email: "dana@x.test", password: "maple stapler orbit" });
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("dana@x.test");
  });

  it("emails a link from the same email box, with no password typed", async () => {
    loginAction.mockResolvedValue({ ok: true, message: "On its way." });
    render(<LoginPage />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "dana@x.test" } });
    const button = screen.getByRole("button", { name: "Email me a link" }) as HTMLButtonElement;
    expect(button.formNoValidate).toBe(true);
    button.form!.noValidate = true; // jsdom ignores the button's own formnovalidate; browsers don't.
    fireEvent.click(button);
    expect((await screen.findByRole("status")).textContent).toBe("On its way.");
    expect(sent()).toEqual({ email: "dana@x.test", password: "", intent: "link" });
  });

  it("shows and hides the password", () => {
    render(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("password");
  });

  it("explains a link that didn't work and carries the connector's next page", () => {
    query.value = "error=link&next=%2Foauth%2Fconsent%3Fauthorization_id%3Dabc";
    const { container } = render(<LoginPage />);
    expect(screen.getByRole("alert").textContent).toMatch(/expired/);
    expect(container.querySelector<HTMLInputElement>("input[name=next]")?.value).toBe("/oauth/consent?authorization_id=abc");
  });
});
