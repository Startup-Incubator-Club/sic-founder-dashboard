import { createHash } from "node:crypto";

export const MIN_PASSWORD = 12;
/** bcrypt, which Supabase Auth hashes with, takes at most 72 bytes. */
const MAX_BYTES = 72;
const LEAK_LIST = "https://api.pwnedpasswords.com/range/";

/**
 * Why this password won't do, in words for the person choosing it, or null when it's fine.
 * Length and "not already leaked" are the two rules that stop real attacks; there are no rules
 * about symbols or capitals.
 */
export async function passwordProblem(password: string, email: string): Promise<string | null> {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters. A few random words work well.`;
  if (Buffer.byteLength(password) > MAX_BYTES) return "That's too long. Use 72 characters or fewer.";
  const name = email.split("@")[0].toLowerCase();
  if (name.length >= 4 && password.toLowerCase().includes(name)) return "Don't use your email name in your password.";
  if (await leaked(password)) return "That password has shown up in a data leak, so it's one attackers try. Pick a different one.";
  return null;
}

/**
 * Looks the password up in Have I Been Pwned's list (free, no key). Only the first 5 of its hash's
 * 40 characters are sent, and the matching is done here, so the service never learns the password.
 * If the list can't be reached the password is allowed: an outage there must not lock people out.
 */
async function leaked(password: string): Promise<boolean> {
  const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
  try {
    const res = await fetch(LEAK_LIST + hash.slice(0, 5), {
      headers: { "Add-Padding": "true" },
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    // Lines are "REST_OF_HASH:COUNT". Padding lines have a count of 0.
    return (await res.text()).split("\n").some((line) => {
      const [rest, count] = line.trim().split(":");
      return rest === hash.slice(5) && Number(count) > 0;
    });
  } catch (e) {
    console.error("password leak check skipped", e instanceof Error ? e.name : "unknown");
    return false;
  }
}

const LINK_PROOF_SECONDS = 60 * 60;

/**
 * True when this session began with an emailed link in the last hour. Opening that link proves the
 * person owns the address, so they may set a password without knowing the old one. Any other
 * session (a laptop left open, say) has to give the current password first.
 */
export function openedByLink(claims: { amr?: unknown } | null | undefined, now = Date.now()): boolean {
  const amr = Array.isArray(claims?.amr) ? (claims.amr as unknown[]) : [];
  return amr.some((a) => {
    const { method, timestamp } = (a ?? {}) as { method?: unknown; timestamp?: unknown };
    return method === "otp" && typeof timestamp === "number" && now / 1000 - timestamp < LINK_PROOF_SECONDS;
  });
}
