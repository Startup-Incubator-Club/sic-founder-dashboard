import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Standard Webhooks verification (https://www.standardwebhooks.com), used by Granola.
 * Headers: `webhook-id`, `webhook-timestamp` (Unix seconds), `webhook-signature`: one or more
 * space-separated "v1,<base64 HMAC-SHA256>" entries (several while a secret is being rotated).
 * Signed content: "{id}.{timestamp}.{raw body}". Key: base64-decoded secret after "whsec_".
 *
 * Verify over the raw body bytes, before any JSON parsing. Nothing here logs.
 */

export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;
/** Longest `webhook-id` accepted. The replay table stores it whole (0015 checks the same length). */
export const WEBHOOK_ID_MAX = 256;
/** Most `v1,<sig>` entries checked in one header (several only while a secret rotates). */
export const WEBHOOK_SIGNATURES_MAX = 10;
const SECRET_PREFIX = "whsec_";

export type WebhookHeaders = Headers | Record<string, string | string[] | undefined>;

export type VerifyFailure =
  | "missing_headers"
  | "bad_id"
  | "too_many_signatures"
  | "bad_timestamp"
  | "timestamp_too_old"
  | "timestamp_too_new"
  | "bad_secret"
  | "no_valid_signature";

export type VerifyResult = { ok: true; id: string; timestamp: number } | { ok: false; reason: VerifyFailure };

function header(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) ?? undefined;
  const rec = headers as Record<string, string | string[] | undefined>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name);
  const v = key === undefined ? undefined : rec[key];
  return Array.isArray(v) ? v.join(" ") : v;
}

/** The HMAC key from a "whsec_<base64>" secret (prefix optional). Null when it does not decode. */
export function secretKey(secret: string): Buffer | null {
  const b64 = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) return null;
  const key = Buffer.from(b64, "base64");
  return key.length > 0 ? key : null;
}

function toBytes(body: string | Uint8Array): Buffer {
  return typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}

function hmac(key: Buffer, id: string, timestamp: string, body: string | Uint8Array): Buffer {
  return createHmac("sha256", key).update(`${id}.${timestamp}.`, "utf8").update(toBytes(body)).digest();
}

/** Signs like a sender would. For tests and the fake Granola client; the app never sends webhooks. */
export function signWebhook(args: {
  id: string;
  timestamp: number;
  body: string | Uint8Array;
  secret: string;
}): string {
  const key = secretKey(args.secret);
  if (!key) throw new Error("Webhook secret is not valid base64");
  return `v1,${hmac(key, args.id, String(args.timestamp), args.body).toString("base64")}`;
}

/** Checks the signature and timestamp. Returns the webhook id for deduplication on success. */
export function verifyWebhook(
  rawBody: string | Uint8Array,
  headers: WebhookHeaders,
  secret: string,
  now: Date = new Date(),
  toleranceSeconds: number = WEBHOOK_TOLERANCE_SECONDS,
): VerifyResult {
  const id = header(headers, "webhook-id");
  const ts = header(headers, "webhook-timestamp");
  const sigHeader = header(headers, "webhook-signature");
  if (!id || !ts || !sigHeader) return { ok: false, reason: "missing_headers" };
  if (id.length > WEBHOOK_ID_MAX || !/^[\x21-\x7e]+$/.test(id)) return { ok: false, reason: "bad_id" };
  const entries = sigHeader.split(" ").filter((e) => e.length > 0);
  if (entries.length > WEBHOOK_SIGNATURES_MAX) return { ok: false, reason: "too_many_signatures" };

  if (!/^\d{1,12}$/.test(ts)) return { ok: false, reason: "bad_timestamp" };
  const timestamp = Number(ts);
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (nowSeconds - timestamp > toleranceSeconds) return { ok: false, reason: "timestamp_too_old" };
  if (timestamp - nowSeconds > toleranceSeconds) return { ok: false, reason: "timestamp_too_new" };

  const key = secretKey(secret);
  if (!key) return { ok: false, reason: "bad_secret" };
  const expected = hmac(key, id, ts, rawBody);

  let matched = false;
  for (const entry of entries) {
    const comma = entry.indexOf(",");
    if (comma < 0 || entry.slice(0, comma) !== "v1") continue;
    const given = Buffer.from(entry.slice(comma + 1), "base64");
    // Check every entry (no early exit) so timing does not reveal which one matched.
    if (given.length === expected.length && timingSafeEqual(given, expected)) matched = true;
  }
  return matched ? { ok: true, id, timestamp } : { ok: false, reason: "no_valid_signature" };
}
