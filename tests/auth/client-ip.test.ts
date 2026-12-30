import { describe, expect, it } from "vitest";
import { clientIp } from "@/lib/auth/clientIp";
import { emailKey } from "@/lib/auth/throttle";

describe("clientIp", () => {
  it("prefers Vercel's x-real-ip", () => {
    expect(clientIp(new Headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" }))).toBe("203.0.113.7");
  });

  it("falls back to the first x-forwarded-for entry", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": " 198.51.100.1 , 10.0.0.1" }))).toBe("198.51.100.1");
  });

  it("is 'unknown' without either header, and never longer than an address can be", () => {
    expect(clientIp(new Headers())).toBe("unknown");
    expect(clientIp(new Headers({ "x-real-ip": "x".repeat(500) })).length).toBeLessThanOrEqual(64);
  });
});

describe("emailKey", () => {
  it("is a sha256 of the trimmed, lowercased email, so case and spaces count as one email", () => {
    expect(emailKey(" A@X.test ")).toBe(emailKey("a@x.test"));
    expect(emailKey("a@x.test")).toMatch(/^[0-9a-f]{64}$/);
    expect(emailKey("a@x.test")).not.toBe(emailKey("b@x.test"));
  });
});
