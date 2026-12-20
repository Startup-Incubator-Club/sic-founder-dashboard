import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { verifySvix } from "@/lib/intake/email/svix";

const KEY = randomBytes(24);
const SECRET = "whsec_" + KEY.toString("base64");
const NOW = new Date("2026-12-20T18:00:00Z");
const TS = String(Math.floor(NOW.getTime() / 1000));
const BODY = '{"type":"email.received","data":{"email_id":"abc"}}';

const sign = (body: string, id = "msg_1", ts = TS, key = KEY) =>
  "v1," + createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
const headers = (over: Record<string, string | undefined> = {}) => ({
  "svix-id": "msg_1",
  "svix-timestamp": TS,
  "svix-signature": sign(BODY),
  ...over,
});

describe("verifySvix", () => {
  it("accepts a good signature (record and Headers)", () => {
    expect(verifySvix(BODY, headers(), SECRET, NOW)).toBe(true);
    expect(verifySvix(BODY, new Headers(headers() as Record<string, string>), SECRET, NOW)).toBe(true);
    expect(verifySvix(new TextEncoder().encode(BODY), headers(), SECRET, NOW)).toBe(true);
  });

  it("accepts when any of several signatures matches (secret rotation)", () => {
    const other = sign(BODY, "msg_1", TS, randomBytes(24));
    expect(verifySvix(BODY, headers({ "svix-signature": `${other} ${sign(BODY)}` }), SECRET, NOW)).toBe(true);
    expect(verifySvix(BODY, headers({ "svix-signature": `v2,abc ${sign(BODY)}` }), SECRET, NOW)).toBe(true);
  });

  it("rejects a changed body, id or timestamp", () => {
    expect(verifySvix(BODY + " ", headers(), SECRET, NOW)).toBe(false);
    expect(verifySvix(BODY, headers({ "svix-id": "msg_2" }), SECRET, NOW)).toBe(false);
    expect(verifySvix(BODY, headers({ "svix-timestamp": String(Number(TS) + 1) }), SECRET, NOW)).toBe(false);
  });

  it("enforces a 5-minute tolerance both ways", () => {
    const at = (sec: number) => new Date(NOW.getTime() + sec * 1000);
    expect(verifySvix(BODY, headers(), SECRET, at(300))).toBe(true);
    expect(verifySvix(BODY, headers(), SECRET, at(301))).toBe(false);
    expect(verifySvix(BODY, headers(), SECRET, at(-301))).toBe(false);
  });

  it("rejects missing headers, wrong secret, bad versions and junk", () => {
    expect(verifySvix(BODY, headers({ "svix-id": undefined }), SECRET, NOW)).toBe(false);
    expect(verifySvix(BODY, headers({ "svix-timestamp": undefined }), SECRET, NOW)).toBe(false);
    expect(verifySvix(BODY, headers({ "svix-signature": undefined }), SECRET, NOW)).toBe(false);
    expect(verifySvix(BODY, headers({ "svix-signature": sign(BODY).replace("v1,", "v2,") }), SECRET, NOW)).toBe(false);
    expect(verifySvix(BODY, headers({ "svix-signature": "v1,!!!" }), SECRET, NOW)).toBe(false);
    expect(verifySvix(BODY, headers({ "svix-timestamp": "12abc" }), SECRET, NOW)).toBe(false);
    expect(verifySvix(BODY, headers(), "whsec_" + randomBytes(24).toString("base64"), NOW)).toBe(false);
    expect(verifySvix(BODY, headers(), "", NOW)).toBe(false);
    expect(verifySvix(BODY, headers(), "whsec_", NOW)).toBe(false);
    expect(verifySvix(BODY, headers(), undefined, NOW)).toBe(false);
  });

  it("compares with timingSafeEqual", () => {
    expect(readFileSync("src/lib/intake/email/svix.ts", "utf8")).toMatch(/timingSafeEqual\(got, want\)/);
  });
});
