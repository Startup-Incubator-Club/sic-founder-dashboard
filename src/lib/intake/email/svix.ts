/**
 * Resend webhook signatures (Svix, compatible with Standard Webhooks):
 * - headers `svix-id`, `svix-timestamp` (unix seconds), `svix-signature`
 *   (space-separated `v1,<base64>` entries, one per active secret)
 * - signature = base64(HMAC-SHA256(key, `${id}.${timestamp}.${rawBody}`)),
 *   key = base64-decoded part of the secret after `whsec_`
 * - 5-minute tolerance either side (Svix's default; Resend's page states none).
 * Verify the raw body before parsing it.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SVIX_TOLERANCE_SEC = 5 * 60;

type HeaderSource = Headers | Record<string, string | string[] | null | undefined>;

function header(h: HeaderSource, name: string): string | null {
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name);
  const rec = h as Record<string, string | string[] | null | undefined>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name);
  const v = key === undefined ? undefined : rec[key];
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

function secretKey(secret: string): Buffer | null {
  const raw = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null;
  const key = Buffer.from(raw, "base64");
  return key.length >= 16 ? key : null;
}

export function verifySvix(
  rawBody: string | Uint8Array,
  headers: HeaderSource,
  secret: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!secret) return false;
  const key = secretKey(secret);
  if (!key) return false;
  const id = header(headers, "svix-id");
  const ts = header(headers, "svix-timestamp");
  const sigs = header(headers, "svix-signature");
  if (!id || !ts || !sigs || id.length > 256 || sigs.length > 4096) return false;
  if (!/^\d{1,12}$/.test(ts)) return false;
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(ts)) > SVIX_TOLERANCE_SEC) return false;

  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody);
  const want = createHmac("sha256", key)
    .update(Buffer.concat([Buffer.from(`${id}.${ts}.`, "utf8"), body]))
    .digest();

  let ok = false;
  for (const entry of sigs.split(" ")) {
    const comma = entry.indexOf(",");
    if (comma === -1 || entry.slice(0, comma) !== "v1") continue;
    const b64 = entry.slice(comma + 1);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) continue;
    const got = Buffer.from(b64, "base64");
    // Check every entry (no early exit), each in constant time.
    if (got.length === want.length && timingSafeEqual(got, want)) ok = true;
  }
  return ok;
}
