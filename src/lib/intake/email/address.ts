/**
 * Per-team private forwarding addresses: `t-<token>@<INBOUND_EMAIL_DOMAIN>`.
 *
 * The token is 160 random bits in lowercase base32 (32 characters). Only `hashToken(token)`
 * is stored; the address is shown to the founder once, when made or rotated. Rotating makes
 * a new token, so the old address stops matching.
 */
import { createHash, randomBytes } from "node:crypto";

export const INBOUND_DOMAIN_ENV = "INBOUND_EMAIL_DOMAIN";
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const TOKEN_BYTES = 20; // 160 bits -> exactly 32 base32 characters
export const TOKEN_LENGTH = 32;
const TOKEN_RE = /^[a-z2-7]{32}$/;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function base32(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** A fresh unguessable token (160 bits from the OS CSPRNG). */
export function newInboundToken(): string {
  return base32(randomBytes(TOKEN_BYTES));
}

export function isInboundToken(token: string): boolean {
  return TOKEN_RE.test(token);
}

/** What the database stores: SHA-256 hex of the token. The token has 160 bits, so no salt is needed. */
export function hashToken(token: string): string {
  if (!isInboundToken(token)) throw new Error("invalid inbound token");
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Lowercased, checked domain; throws if it isn't a plain hostname. */
export function normaliseDomain(domain: string): string {
  const d = domain.trim().toLowerCase().replace(/\.$/, "");
  if (!DOMAIN_RE.test(d)) throw new Error("invalid inbound email domain");
  return d;
}

/** INBOUND_EMAIL_DOMAIN, checked. Throws when unset. */
export function inboundDomainFromEnv(env: Record<string, string | undefined> = process.env): string {
  const d = env[INBOUND_DOMAIN_ENV];
  if (!d) throw new Error(`${INBOUND_DOMAIN_ENV} is not set`);
  return normaliseDomain(d);
}

export function formatAddress(token: string, domain: string): string {
  if (!isInboundToken(token)) throw new Error("invalid inbound token");
  return `t-${token}@${normaliseDomain(domain)}`;
}

/** The bare address out of `Name <addr>` or `addr`, lowercased; null if it doesn't look like one. */
export function bareAddress(raw: string): string | null {
  if (typeof raw !== "string" || raw.length > 512) return null;
  let s = raw.trim();
  const lt = s.lastIndexOf("<");
  if (lt !== -1) {
    const gt = s.indexOf(">", lt);
    if (gt === -1) return null;
    s = s.slice(lt + 1, gt).trim();
  }
  s = s.toLowerCase();
  const at = s.lastIndexOf("@");
  if (at <= 0 || at !== s.indexOf("@") || at === s.length - 1 || /\s/.test(s)) return null;
  return s;
}

/**
 * The team token from the recipients, or null. Pass both `to` and `received_for` from Resend:
 * with Gmail forwarding the `To` header keeps the founder's own address, and our address is
 * only the envelope recipient. Strict: local part exactly `t-<32 base32>`, domain exactly
 * ours, no plus-tags. If two different tokens appear, returns null rather than guess.
 */
export function parseRecipient(recipients: readonly string[] | string | null | undefined, domain: string): string | null {
  const ours = normaliseDomain(domain);
  const list = typeof recipients === "string" ? [recipients] : recipients ?? [];
  let found: string | null = null;
  for (const r of list.slice(0, 50)) {
    const addr = bareAddress(r);
    if (!addr) continue;
    const at = addr.indexOf("@");
    const local = addr.slice(0, at);
    const host = addr.slice(at + 1).replace(/\.$/, "");
    if (host !== ours || !local.startsWith("t-")) continue;
    const token = local.slice(2);
    if (!isInboundToken(token)) continue;
    if (found !== null && found !== token) return null;
    found = token;
  }
  return found;
}
