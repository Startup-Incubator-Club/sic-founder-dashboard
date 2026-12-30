import { createHash } from "node:crypto";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Login rate limit (migration 0021, design doc 2026-12-30-login-rate-limit-design.md).
 *
 * Sign-in runs on the server, so Supabase Auth's per-IP limits see the server, not the visitor.
 * This counts attempts per email and per visitor IP in the database. The service role is the only
 * caller: a client that could call these could lock a stranger out.
 */

export type AttemptKind = "password" | "link";

const WINDOW_SECONDS = 15 * 60;

/** Attempts allowed per 15 minutes. IPs get more room: a campus network shares addresses. */
export const LIMITS: Record<AttemptKind, { perEmail: number; perIp: number }> = {
  password: { perEmail: 5, perIp: 30 },
  link: { perEmail: 3, perIp: 10 },
};

export const TOO_MANY_MESSAGE = "Too many tries. Wait 15 minutes and try again.";
export const UNAVAILABLE_MESSAGE = "Sign-in isn't available right now. Try again in a minute.";

/** sha256 of the trimmed, lowercased email: one key per address, and no plaintext stored. */
export function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/** Records an attempt and returns true, or returns false when over the limit. Throws on DB errors. */
export async function takeLoginAttempt(kind: AttemptKind, email: string, ip: string): Promise<boolean> {
  const { data, error } = await adminClient().rpc("take_login_attempt", {
    p_kind: kind,
    p_email_hash: emailKey(email),
    p_ip: ip,
    p_max_email: LIMITS[kind].perEmail,
    p_max_ip: LIMITS[kind].perIp,
    p_window_seconds: WINDOW_SECONDS,
  });
  if (error) throw new Error(`take_login_attempt failed: ${error.code ?? "unknown"}`);
  return data === true;
}

/** After a correct password: that email's failed attempts stop counting. */
export async function clearLoginAttempts(email: string): Promise<void> {
  const { error } = await adminClient().rpc("clear_login_attempts", { p_email_hash: emailKey(email) });
  if (error) throw new Error(`clear_login_attempts failed: ${error.code ?? "unknown"}`);
}
