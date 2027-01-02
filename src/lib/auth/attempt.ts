import { headers } from "next/headers";
import type { FormState } from "@/app/(founder)/(gated)/log/form-state";
import { clientIp } from "./clientIp";
import { type AttemptKind, takeLoginAttempt, TOO_MANY_MESSAGE, UNAVAILABLE_MESSAGE } from "./throttle";

/**
 * Counts this attempt against the email and the visitor's IP. Returns a refusal to show, or null
 * to go ahead. Fails closed: if the count can't be taken, nothing is tried.
 */
export async function throttle(kind: AttemptKind, email: string): Promise<FormState | null> {
  try {
    const allowed = await takeLoginAttempt(kind, email, clientIp(await headers()));
    return allowed ? null : { ok: false, message: TOO_MANY_MESSAGE };
  } catch {
    return { ok: false, message: UNAVAILABLE_MESSAGE };
  }
}
