import { sourceMode } from "../mode";
import { RealResendInboundClient, type ResendInboundClient } from "./client";
import { FakeResendInboundClient } from "./fake";

/**
 * The Resend Received-emails client, chosen by INBOUND_EMAIL_MODE (design doc, "Env vars"):
 * `real` calls https://api.resend.com with RESEND_INBOUND_API_KEY, or RESEND_API_KEY when inbound
 * shares the sign-in account (design doc Q12 recommends a separate account); `fake` uses one
 * in-memory client per server process (never on Vercel: sourceMode throws there); `off` throws.
 */

// globalThis, not a module variable: Next can load this module more than once per process.
const KEY = Symbol.for("sic.intake.fakeResendInbound");
type Holder = { [KEY]?: FakeResendInboundClient };

/** The process-wide fake (empty on first use). */
export function fakeResendInbound(): FakeResendInboundClient {
  const g = globalThis as Holder;
  g[KEY] ??= new FakeResendInboundClient();
  return g[KEY];
}

/** Tests: replace the process-wide fake (null resets it). */
export function setFakeResendInbound(f: FakeResendInboundClient | null): void {
  const g = globalThis as Holder;
  if (f) g[KEY] = f;
  else delete g[KEY];
}

/** The API key for inbound: the separate account's when set, else the sending account's. */
export function inboundApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  return (env.RESEND_INBOUND_API_KEY || env.RESEND_API_KEY || "").trim() || null;
}

export function resendInboundFromEnv(env: NodeJS.ProcessEnv = process.env): ResendInboundClient {
  const mode = sourceMode("INBOUND_EMAIL_MODE", env);
  if (mode === "fake") return fakeResendInbound();
  if (mode === "real") {
    const apiKey = inboundApiKey(env);
    if (!apiKey) throw new Error("RESEND_INBOUND_API_KEY (or RESEND_API_KEY) is not set");
    return new RealResendInboundClient({ apiKey, fetch: (url, init) => fetch(url, init) });
  }
  throw new Error("Inbound email is not switched on (INBOUND_EMAIL_MODE)");
}
