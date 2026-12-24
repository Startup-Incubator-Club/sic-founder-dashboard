/**
 * GitHub webhook signature check: `X-Hub-Signature-256: sha256=<hex>` is an HMAC-SHA256 of
 * the raw request body with the App's webhook secret. Verify the raw bytes, before any JSON
 * parsing, and compare in constant time.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const HEADER = /^sha256=([0-9a-f]{64})$/;

export function verifyGithubSignature(
  rawBody: string | Uint8Array,
  header: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  if (!secret || typeof header !== "string") return false;
  const m = HEADER.exec(header.trim().toLowerCase());
  if (!m) return false;
  const got = Buffer.from(m[1], "hex");
  const want = createHmac("sha256", secret)
    .update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody))
    .digest();
  return got.length === want.length && timingSafeEqual(got, want);
}

/** `X-GitHub-Delivery` is a GUID; anything else is refused rather than used as a dedupe key. */
export function parseDeliveryId(header: string | null | undefined): string | null {
  if (typeof header !== "string") return null;
  const v = header.trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v) ? v : null;
}
