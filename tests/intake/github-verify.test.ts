import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDeliveryId, verifyGithubSignature } from "@/lib/intake/github/verify";

const SECRET = "webhook-secret";
const BODY = '{"action":"closed","number":1}';
const sig = (body: string, secret = SECRET) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

describe("verifyGithubSignature", () => {
  it("accepts a correct signature over the raw body", () => {
    expect(verifyGithubSignature(BODY, sig(BODY), SECRET)).toBe(true);
    expect(verifyGithubSignature(new TextEncoder().encode(BODY), sig(BODY), SECRET)).toBe(true);
  });

  it("accepts upper-case hex", () => {
    expect(verifyGithubSignature(BODY, sig(BODY).toUpperCase().replace("SHA256", "sha256"), SECRET)).toBe(true);
  });

  it("rejects a changed body (re-serialised JSON included)", () => {
    expect(verifyGithubSignature(BODY + " ", sig(BODY), SECRET)).toBe(false);
    expect(verifyGithubSignature(JSON.stringify(JSON.parse(BODY), null, 2), sig(BODY), SECRET)).toBe(false);
  });

  it("rejects the wrong secret", () => {
    expect(verifyGithubSignature(BODY, sig(BODY, "other"), SECRET)).toBe(false);
  });

  it("rejects missing or malformed headers and a missing secret", () => {
    expect(verifyGithubSignature(BODY, null, SECRET)).toBe(false);
    expect(verifyGithubSignature(BODY, undefined, SECRET)).toBe(false);
    expect(verifyGithubSignature(BODY, "", SECRET)).toBe(false);
    expect(verifyGithubSignature(BODY, sig(BODY).replace("sha256=", "sha1="), SECRET)).toBe(false);
    expect(verifyGithubSignature(BODY, sig(BODY).slice(0, -2), SECRET)).toBe(false);
    expect(verifyGithubSignature(BODY, "sha256=" + "zz".repeat(32), SECRET)).toBe(false);
    expect(verifyGithubSignature(BODY, sig(BODY, ""), "")).toBe(false);
    expect(verifyGithubSignature(BODY, sig(BODY), undefined)).toBe(false);
  });

  it("uses timingSafeEqual, not string equality", () => {
    const src = readFileSync("src/lib/intake/github/verify.ts", "utf8");
    expect(src).toMatch(/timingSafeEqual\(got, want\)/);
    expect(src).not.toMatch(/===\s*want(?!\.length)|want\.toString|digest\("hex"\)/);
  });
});

describe("parseDeliveryId", () => {
  it("accepts a GUID and lowercases it", () => {
    expect(parseDeliveryId("72D3162E-CC78-11E3-81AB-4C9367DC0958")).toBe("72d3162e-cc78-11e3-81ab-4c9367dc0958");
  });
  it("rejects anything else", () => {
    expect(parseDeliveryId(null)).toBeNull();
    expect(parseDeliveryId("abc")).toBeNull();
    expect(parseDeliveryId("72d3162e-cc78-11e3-81ab-4c9367dc0958; drop")).toBeNull();
  });
});
