import { describe, expect, it } from "vitest";
import {
  TOKEN_LENGTH,
  bareAddress,
  formatAddress,
  hashToken,
  inboundDomainFromEnv,
  isInboundToken,
  newInboundToken,
  parseRecipient,
} from "@/lib/intake/email/address";

const DOMAIN = "in.sic.example";

describe("newInboundToken", () => {
  it("is 32 lowercase base32 characters (160 bits)", () => {
    const t = newInboundToken();
    expect(t).toMatch(/^[a-z2-7]{32}$/);
    expect(TOKEN_LENGTH * 5).toBeGreaterThanOrEqual(128);
  });

  it("does not repeat and uses the whole alphabet", () => {
    const seen = new Set<string>();
    const chars = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const t = newInboundToken();
      seen.add(t);
      for (const c of t) chars.add(c);
    }
    expect(seen.size).toBe(2000);
    expect(chars.size).toBe(32);
  });
});

describe("hashToken", () => {
  it("is sha256 hex, stable, and differs from the token", () => {
    const t = newInboundToken();
    const h = hashToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).toBe(h);
    expect(h).not.toContain(t);
    expect(hashToken(newInboundToken())).not.toBe(h);
  });
  it("refuses a malformed token", () => {
    expect(() => hashToken("ABC")).toThrow();
  });
});

describe("formatAddress / parseRecipient", () => {
  const t = newInboundToken();

  it("round-trips", () => {
    const addr = formatAddress(t, DOMAIN);
    expect(addr).toBe(`t-${t}@${DOMAIN}`);
    expect(parseRecipient([addr], DOMAIN)).toBe(t);
  });

  it("accepts display names, case and the envelope recipient list", () => {
    expect(parseRecipient([`"Team Inbox" <T-${t.toUpperCase()}@IN.SIC.EXAMPLE>`], DOMAIN)).toBe(t);
    expect(parseRecipient(["founder@gmail.com", `t-${t}@${DOMAIN}`], DOMAIN)).toBe(t);
    expect(parseRecipient(`t-${t}@${DOMAIN}`, DOMAIN)).toBe(t);
  });

  it("rejects other domains, lookalikes, plus-tags and short tokens", () => {
    expect(parseRecipient([`t-${t}@evil.example`], DOMAIN)).toBeNull();
    expect(parseRecipient([`t-${t}@x.${DOMAIN}`], DOMAIN)).toBeNull();
    expect(parseRecipient([`t-${t}@${DOMAIN}.evil.example`], DOMAIN)).toBeNull();
    expect(parseRecipient([`t-${t}+x@${DOMAIN}`], DOMAIN)).toBeNull();
    expect(parseRecipient([`t-${t.slice(1)}@${DOMAIN}`], DOMAIN)).toBeNull();
    expect(parseRecipient([`x-${t}@${DOMAIN}`], DOMAIN)).toBeNull();
    expect(parseRecipient([`t-${t}1@${DOMAIN}`], DOMAIN)).toBeNull();
    expect(parseRecipient([`t-${t}@@${DOMAIN}`], DOMAIN)).toBeNull();
    expect(parseRecipient([], DOMAIN)).toBeNull();
    expect(parseRecipient(null, DOMAIN)).toBeNull();
  });

  it("returns null when two different team tokens are addressed", () => {
    const other = newInboundToken();
    expect(parseRecipient([formatAddress(t, DOMAIN), formatAddress(other, DOMAIN)], DOMAIN)).toBeNull();
    expect(parseRecipient([formatAddress(t, DOMAIN), formatAddress(t, DOMAIN)], DOMAIN)).toBe(t);
  });

  it("validates the domain", () => {
    expect(() => formatAddress(t, "not a domain")).toThrow();
    expect(() => inboundDomainFromEnv({})).toThrow();
    expect(inboundDomainFromEnv({ INBOUND_EMAIL_DOMAIN: "In.Sic.Example" })).toBe("in.sic.example");
    expect(isInboundToken(t)).toBe(true);
  });

  it("bareAddress handles junk", () => {
    expect(bareAddress("A <a@b.co>")).toBe("a@b.co");
    expect(bareAddress("a@b@c.co")).toBeNull();
    expect(bareAddress("no-at-sign")).toBeNull();
    expect(bareAddress("A <a@b.co")).toBeNull();
    expect(bareAddress("x".repeat(600) + "@b.co")).toBeNull();
  });
});
