import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmUrl } from "@/lib/invites/links";

afterEach(() => vi.unstubAllEnvs());

describe("confirmUrl", () => {
  it("throws in real mode with a blank SITE_URL", () => {
    vi.stubEnv("EMAIL_MODE", "real");
    vi.stubEnv("SITE_URL", "  ");
    expect(() => confirmUrl("tok", "magiclink")).toThrow(/SITE_URL/);
  });

  it("gives an absolute localhost URL in fake mode with a blank SITE_URL", () => {
    vi.stubEnv("EMAIL_MODE", "");
    vi.stubEnv("SITE_URL", "");
    expect(confirmUrl("tok", "invite")).toBe("http://127.0.0.1:3000/auth/confirm?token_hash=tok&type=invite");
  });

  it("strips a trailing slash from SITE_URL", () => {
    vi.stubEnv("SITE_URL", "https://x.example/");
    expect(confirmUrl("t", "magiclink")).toBe("https://x.example/auth/confirm?token_hash=t&type=magiclink");
  });

  it("adds a safe next and drops an unsafe one", () => {
    vi.stubEnv("EMAIL_MODE", "");
    vi.stubEnv("SITE_URL", "https://x.example");
    expect(confirmUrl("t", "magiclink", "/oauth/consent?authorization_id=abc")).toBe(
      "https://x.example/auth/confirm?token_hash=t&type=magiclink&next=%2Foauth%2Fconsent%3Fauthorization_id%3Dabc",
    );
    expect(confirmUrl("t", "magiclink", "https://evil.test")).toBe("https://x.example/auth/confirm?token_hash=t&type=magiclink");
  });
});
