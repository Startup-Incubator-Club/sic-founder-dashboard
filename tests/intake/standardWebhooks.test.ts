import * as crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, timingSafeEqual: vi.fn((a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => actual.timingSafeEqual(a, b)) };
});

import { WEBHOOK_ID_MAX, WEBHOOK_SIGNATURES_MAX, WEBHOOK_TOLERANCE_SECONDS, secretKey, signWebhook, verifyWebhook } from "@/lib/intake/standardWebhooks";

const SECRET = `whsec_${Buffer.from("a-32-byte-signing-key-for-tests!").toString("base64")}`;
const OLD_SECRET = `whsec_${Buffer.from("the-previous-signing-key-rotated").toString("base64")}`;
const NOW = new Date("2027-02-10T18:00:00Z");
const TS = Math.floor(NOW.getTime() / 1000);
const ID = "msg_2b8f1c";
const BODY = JSON.stringify({ event_id: "evt_1", event_type: "note.generated", note_id: "not_AbCdEfGhIjKlMn" });

function headers(over: Partial<Record<string, string>> = {}, body: string | Uint8Array = BODY) {
  return {
    "webhook-id": ID,
    "webhook-timestamp": String(TS),
    "webhook-signature": signWebhook({ id: ID, timestamp: TS, body, secret: SECRET }),
    ...over,
  };
}

beforeEach(() => {
  vi.mocked(crypto.timingSafeEqual).mockClear();
});

describe("verifyWebhook", () => {
  it("passes a valid signature over {id}.{timestamp}.{body}", () => {
    expect(verifyWebhook(BODY, headers(), SECRET, NOW)).toEqual({ ok: true, id: ID, timestamp: TS });
  });

  it("matches an independent HMAC computation (spec conformance)", () => {
    const key = Buffer.from(SECRET.slice("whsec_".length), "base64");
    const sig = crypto.createHmac("sha256", key).update(`${ID}.${TS}.${BODY}`).digest("base64");
    expect(signWebhook({ id: ID, timestamp: TS, body: BODY, secret: SECRET })).toBe(`v1,${sig}`);
    expect(verifyWebhook(BODY, headers({ "webhook-signature": `v1,${sig}` }), SECRET, NOW).ok).toBe(true);
  });

  it("accepts raw bytes and a Headers object", () => {
    const bytes = new TextEncoder().encode(BODY);
    const h = new Headers(headers({}, bytes));
    expect(verifyWebhook(bytes, h, SECRET, NOW).ok).toBe(true);
  });

  it("header names are case-insensitive in a plain record", () => {
    const h = headers();
    const upper = { "Webhook-Id": h["webhook-id"], "WEBHOOK-TIMESTAMP": h["webhook-timestamp"], "Webhook-Signature": h["webhook-signature"] };
    expect(verifyWebhook(BODY, upper, SECRET, NOW).ok).toBe(true);
  });

  it("accepts a secret without the whsec_ prefix", () => {
    expect(verifyWebhook(BODY, headers(), SECRET.slice(6), NOW).ok).toBe(true);
  });

  it("fails when one byte of the body changes", () => {
    const tampered = BODY.replace("note.generated", "note.generatee");
    expect(verifyWebhook(tampered, headers(), SECRET, NOW)).toEqual({ ok: false, reason: "no_valid_signature" });
    // Whitespace counts: re-serialised JSON is a different body.
    expect(verifyWebhook(BODY + " ", headers(), SECRET, NOW).ok).toBe(false);
  });

  it("fails when the id or timestamp header is swapped (both are signed)", () => {
    expect(verifyWebhook(BODY, headers({ "webhook-id": "msg_other" }), SECRET, NOW).ok).toBe(false);
    expect(verifyWebhook(BODY, headers({ "webhook-timestamp": String(TS - 1) }), SECRET, NOW).ok).toBe(false);
  });

  it("fails with the wrong secret", () => {
    expect(verifyWebhook(BODY, headers(), OLD_SECRET, NOW)).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("rejects a timestamp older than 5 minutes, and one more than 5 minutes ahead", () => {
    const sign = (ts: number) => ({
      "webhook-id": ID,
      "webhook-timestamp": String(ts),
      "webhook-signature": signWebhook({ id: ID, timestamp: ts, body: BODY, secret: SECRET }),
    });
    const tol = WEBHOOK_TOLERANCE_SECONDS;
    expect(tol).toBe(300);
    expect(verifyWebhook(BODY, sign(TS - tol), SECRET, NOW).ok).toBe(true);
    expect(verifyWebhook(BODY, sign(TS + tol), SECRET, NOW).ok).toBe(true);
    expect(verifyWebhook(BODY, sign(TS - tol - 1), SECRET, NOW)).toEqual({ ok: false, reason: "timestamp_too_old" });
    expect(verifyWebhook(BODY, sign(TS + tol + 1), SECRET, NOW)).toEqual({ ok: false, reason: "timestamp_too_new" });
  });

  it.each(["", "abc", "1e9", "-5", "1700000000.5", " 1700000000"])("rejects a malformed timestamp %j", (ts) => {
    const r = verifyWebhook(BODY, headers({ "webhook-timestamp": ts }), SECRET, NOW);
    expect(r.ok).toBe(false);
  });

  it("rejects missing headers", () => {
    for (const name of ["webhook-id", "webhook-timestamp", "webhook-signature"]) {
      const h: Record<string, string | undefined> = headers();
      delete h[name];
      expect(verifyWebhook(BODY, h, SECRET, NOW)).toEqual({ ok: false, reason: "missing_headers" });
    }
  });

  it("multiple signatures (secret rotation): any valid one passes, in any position", () => {
    const good = signWebhook({ id: ID, timestamp: TS, body: BODY, secret: SECRET });
    const old = signWebhook({ id: ID, timestamp: TS, body: BODY, secret: OLD_SECRET });
    expect(verifyWebhook(BODY, headers({ "webhook-signature": `${old} ${good}` }), SECRET, NOW).ok).toBe(true);
    expect(verifyWebhook(BODY, headers({ "webhook-signature": `${good} ${old}` }), SECRET, NOW).ok).toBe(true);
    expect(verifyWebhook(BODY, headers({ "webhook-signature": `${good} ${old}` }), OLD_SECRET, NOW).ok).toBe(true);
    expect(verifyWebhook(BODY, headers({ "webhook-signature": old }), SECRET, NOW).ok).toBe(false);
  });

  it("ignores entries with another version prefix or no comma", () => {
    const sigOnly = signWebhook({ id: ID, timestamp: TS, body: BODY, secret: SECRET }).slice(3);
    for (const s of [`v2,${sigOnly}`, sigOnly, `v1a,${sigOnly}`, "v1,", "v1,!!!"]) {
      expect(verifyWebhook(BODY, headers({ "webhook-signature": s }), SECRET, NOW).ok).toBe(false);
    }
  });

  it("compares with timingSafeEqual, checking every same-length candidate", () => {
    const good = signWebhook({ id: ID, timestamp: TS, body: BODY, secret: SECRET });
    const old = signWebhook({ id: ID, timestamp: TS, body: BODY, secret: OLD_SECRET });
    expect(verifyWebhook(BODY, headers({ "webhook-signature": `${good} ${old}` }), SECRET, NOW).ok).toBe(true);
    expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(2);
  });

  it("a signature of the wrong length is rejected without throwing", () => {
    const r = verifyWebhook(BODY, headers({ "webhook-signature": `v1,${Buffer.from("short").toString("base64")}` }), SECRET, NOW);
    expect(r).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("an unusable secret is bad_secret, not a throw", () => {
    expect(verifyWebhook(BODY, headers(), "whsec_", NOW)).toEqual({ ok: false, reason: "bad_secret" });
    expect(verifyWebhook(BODY, headers(), "whsec_not base64!", NOW)).toEqual({ ok: false, reason: "bad_secret" });
    expect(secretKey(SECRET)?.length).toBe(32);
  });

  it("checks the timestamp before doing any signature work", () => {
    verifyWebhook(BODY, headers({ "webhook-timestamp": String(TS - 3600) }), SECRET, NOW);
    expect(crypto.timingSafeEqual).not.toHaveBeenCalled();
  });

  it("rejects a webhook-id over 256 characters, even when correctly signed (no prefix collisions in the replay table)", () => {
    expect(WEBHOOK_ID_MAX).toBe(256);
    const ok = "m".repeat(256);
    const sig = (id: string) => signWebhook({ id, timestamp: TS, body: BODY, secret: SECRET });
    expect(verifyWebhook(BODY, { ...headers(), "webhook-id": ok, "webhook-signature": sig(ok) }, SECRET, NOW).ok).toBe(true);
    const long = "m".repeat(257);
    expect(verifyWebhook(BODY, { ...headers(), "webhook-id": long, "webhook-signature": sig(long) }, SECRET, NOW)).toEqual({ ok: false, reason: "bad_id" });
  });

  it("rejects more than 10 signature entries without checking any", () => {
    expect(WEBHOOK_SIGNATURES_MAX).toBe(10);
    const good = headers()["webhook-signature"];
    const ten = [...Array(9).fill("v1,AAAA"), good].join(" ");
    expect(verifyWebhook(BODY, headers({ "webhook-signature": ten }), SECRET, NOW).ok).toBe(true);
    vi.mocked(crypto.timingSafeEqual).mockClear();
    const eleven = [...Array(10).fill("v1,AAAA"), good].join(" ");
    expect(verifyWebhook(BODY, headers({ "webhook-signature": eleven }), SECRET, NOW)).toEqual({ ok: false, reason: "too_many_signatures" });
    expect(crypto.timingSafeEqual).not.toHaveBeenCalled();
  });
});
