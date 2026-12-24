/**
 * One forwarded email, from the Resend `email.received` webhook to drafts (P5). Design doc
 * "Sources > Email forwarding", "Caps", "Extraction (D5)".
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): runs after the Resend webhook route has verified the Svix signature, with no user
 * session. Finds the team ONLY by the hash of the token in our own recipient address (never from
 * anything else in the message), stores Gmail forwarding confirmations, reserves the email against
 * the inbound caps and the shared intake caps BEFORE any model call (inbound_email_reserve, 0017,
 * which calls intake_reserve, 0014: hard under concurrency), stores drafts with source "email" only
 * through intake_store_item (0015; founders may only insert chat/paste drafts, so imported
 * provenance stays unforgeable, and a disconnect can never be undone mid-processing) and finishes
 * the sync log line with intake_finish_run. Lines with no model call are reservations of 0 calls.
 *
 * Everything in the email is untrusted third-party text. It goes to the model only through
 * runExtraction (wrapped as <source_text origin="email">), and only interview and spend drafts whose
 * quotes are found verbatim survive. Never logs content, subjects or addresses: ids and short codes only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { llmFromEnv, type LlmClient } from "@/lib/agents/llm";
import { adminClient } from "@/lib/supabase/admin";
import type { IntakeKind } from "../extract";
import { runExtraction, sourceHash, type RunExtractionResult } from "../pipeline";
import { bareAddress, hashToken, inboundDomainFromEnv, isInboundToken, parseRecipient } from "./address";
import { ResendInboundError, type ReceivedEmail, type ResendInboundClient } from "./client";
import { resendInboundFromEnv } from "./fromEnv";
import { decodeHtmlField, htmlToText, isGmailForwardingConfirmation, itemDate, toExtractionText } from "./inbound";

/** Customer conversations become interviews, receipts become spend. Nothing else is drafted from email. */
export const EMAIL_KINDS: readonly IntakeKind[] = ["interview", "spend"];
/** Gmail confirmations kept per team (newest); older ones are deleted when a new one arrives. */
const MAX_CONFIRMATIONS_PER_TEAM = 5;
const CONFIRMATION_RETENTION_MS = 7 * 86_400_000;

export type ReceiveDeps = {
  db?: SupabaseClient;
  client?: ResendInboundClient;
  /** The model client. Default llmFromEnv(), created only when a model call is about to happen. */
  llm?: LlmClient;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
};

export type ReceiveOutcome =
  | "unknown" // not one of our active addresses: dropped, nothing logged
  | "not_configured" // INBOUND_EMAIL_DOMAIN unset
  | "confirmation" // Gmail forwarding confirmation stored, never extracted
  | "capped" // over today's inbound or shared AI cap: no model call
  | "skipped" // too long, empty, duplicate, irrelevant
  | "drafted"
  | "no_drafts"
  | "error";

export type ReceiveResult = { outcome: ReceiveOutcome; code: string | null; drafts: number; teamId?: string };

type RunLine = {
  status: "ok" | "error" | "skipped";
  code: string | null;
  itemsRead: number;
  drafts?: number;
  dropped?: number;
  sortCalls?: number;
  extractCalls?: number;
};

/** Inbound cap refusals (inbound_email_reserve, 0017) and shared cap refusals (intake_reserve, 0014). */
export type EmailCapRefusal = "email_cap" | "email_cap_global" | "cap_team" | "cap_global";
const REFUSALS: readonly string[] = ["email_cap", "email_cap_global", "cap_team", "cap_global"];

type Reservation = { ok: true; runId: string } | { ok: false; refused: EmailCapRefusal | null };

/**
 * Reserves one email's model calls against the inbound caps and the shared intake caps, before any
 * call. A refusal has already written a 'capped' line. (sort, extract) = (0, 0) skips the inbound
 * caps: it only opens a log line for an email that makes no model call (intake_reserve always grants it).
 */
async function reserve(db: SupabaseClient, teamId: string, sort: number, extract: number): Promise<Reservation> {
  const { data, error } =
    sort === 0 && extract === 0
      ? await db.rpc("intake_reserve", { p_team: teamId, p_source: "email", p_sort: 0, p_extract: 0 })
      : await db.rpc("inbound_email_reserve", { p_team: teamId, p_sort: sort, p_extract: extract });
  if (error) {
    console.error("inbound email: could not reserve:", error.code);
    return { ok: false, refused: null };
  }
  const row = (Array.isArray(data) ? data[0] : data) as { run_id: string | null; refusal: string | null } | undefined;
  if (row?.refusal && REFUSALS.includes(row.refusal)) return { ok: false, refused: row.refusal as EmailCapRefusal };
  if (!row?.run_id) return { ok: false, refused: null };
  return { ok: true, runId: row.run_id };
}

async function finish(db: SupabaseClient, runId: string, line: RunLine): Promise<void> {
  const { error } = await db.rpc("intake_finish_run", {
    p_run: runId,
    p_status: line.status,
    p_items_read: line.itemsRead,
    p_drafts_made: line.drafts ?? 0,
    p_dropped: line.dropped ?? 0,
    p_sort_calls: line.sortCalls ?? 0,
    p_extract_calls: line.extractCalls ?? 0,
    p_error_code: line.code,
  });
  if (error) console.error("inbound email: could not write the sync log:", error.code);
}

/** A sync log line for an email that made no model call: a reservation of 0 calls, finished at once. */
async function logLine(db: SupabaseClient, teamId: string, line: RunLine): Promise<void> {
  const r = await reserve(db, teamId, 0, 0);
  if (r.ok) await finish(db, r.runId, { ...line, sortCalls: 0, extractCalls: 0 });
}

/** The team and live email connection whose ACTIVE address the token belongs to; else null. */
export async function connectionForToken(db: SupabaseClient, token: string): Promise<{ teamId: string; connectionId: string } | null> {
  const addr = await db
    .from("inbound_addresses")
    .select("team_id")
    .eq("token_hash", hashToken(token))
    .is("revoked_at", null)
    .maybeSingle();
  if (addr.error) throw new Error(`Could not look up the address: ${addr.error.code}`);
  if (!addr.data) return null;
  const teamId = addr.data.team_id as string;
  // At most one live row per team and source (partial unique index, 0015); old rows stay as history.
  const conn = await db
    .from("intake_connections")
    .select("id")
    .eq("team_id", teamId)
    .eq("source", "email")
    .neq("status", "disconnected")
    .maybeSingle();
  if (conn.error) throw new Error(`Could not read the connection: ${conn.error.code}`);
  return conn.data ? { teamId, connectionId: conn.data.id as string } : null;
}

/** The team whose ACTIVE address the token belongs to, with a live email connection; else null. */
export async function teamForToken(db: SupabaseClient, token: string): Promise<string | null> {
  return (await connectionForToken(db, token))?.teamId ?? null;
}

function extractionLine(r: RunExtractionResult): RunLine {
  const base = { itemsRead: 1, dropped: r.dropped.length, sortCalls: r.sortCalls, extractCalls: r.extractCalls };
  switch (r.status) {
    case "ok":
      return { ...base, status: "ok", code: r.drafts.length === 0 ? "no_drafts" : null, drafts: r.drafts.length };
    case "irrelevant":
      return { ...base, status: "skipped", code: "irrelevant" };
    case "capped":
      // Not reached: the calls were reserved before runExtraction. Kept for exhaustiveness.
      return { ...base, status: "skipped", code: "cap_team" };
    case "too_long":
      return { ...base, status: "skipped", code: "too_long" };
    case "empty":
      return { ...base, status: "skipped", code: "empty" };
    default:
      return { ...base, status: "error", code: `llm_${r.error ?? "unknown"}`.replace(/[^a-z0-9_]/g, "_").slice(0, 40) };
  }
}

async function storeConfirmation(
  db: SupabaseClient,
  teamId: string,
  c: NonNullable<ReturnType<typeof isGmailForwardingConfirmation>>,
  now: Date,
): Promise<boolean> {
  const ins = await db.from("inbound_confirmations").insert({
    team_id: teamId,
    confirmation_code: c.confirmationCode ?? null,
    // Never keep a link from a message that did not pass DKIM or DMARC: From can be forged.
    confirm_url: c.authenticated ? (c.confirmUrl ?? null) : null,
    requester: c.requester?.slice(0, 320) ?? null,
    authenticated: c.authenticated,
    received_at: now.toISOString(),
  });
  if (ins.error) {
    console.error("inbound email: could not store a confirmation:", ins.error.code);
    return false;
  }
  // Keep the newest few, and nothing older than 7 days.
  await db.from("inbound_confirmations").delete().eq("team_id", teamId).lt("received_at", new Date(now.getTime() - CONFIRMATION_RETENTION_MS).toISOString());
  const keep = await db
    .from("inbound_confirmations")
    .select("id")
    .eq("team_id", teamId)
    .order("received_at", { ascending: false })
    .limit(MAX_CONFIRMATIONS_PER_TEAM);
  if (!keep.error && (keep.data ?? []).length === MAX_CONFIRMATIONS_PER_TEAM) {
    const ids = (keep.data ?? []).map((r) => r.id as string);
    await db.from("inbound_confirmations").delete().eq("team_id", teamId).not("id", "in", `(${ids.join(",")})`);
  }
  return true;
}

/**
 * Every token of ours among the recipients (unlike parseRecipient, which returns null when two
 * differ). Used on the fetched message: any token other than the one the webhook named is a mismatch.
 */
export function ourTokens(recipients: readonly string[], domain: string): Set<string> {
  const found = new Set<string>();
  for (const r of recipients.slice(0, 100)) {
    const addr = bareAddress(r);
    if (!addr) continue;
    const at = addr.indexOf("@");
    const local = addr.slice(0, at);
    const host = addr.slice(at + 1).replace(/\.$/, "");
    if (host !== domain || !local.startsWith("t-")) continue;
    const token = local.slice(2);
    if (isInboundToken(token)) found.add(token);
  }
  return found;
}

/**
 * The duplicate key for a forwarded email: the body only, as the model would read it. The From,
 * Subject and Date lines are left out on purpose: forwarding the same thread again changes the
 * receive time, often the Subject ("Fwd: Fwd:") and sometimes the sender, but not the thread.
 */
export function emailDedupeHash(email: { text: string | null; html: string | null }): string {
  return sourceHash(toExtractionText({ text: email.text, html: email.html }).text);
}

const resendCode = (e: unknown) => (e instanceof ResendInboundError ? `resend_${e.kind}` : "resend_failed");

/**
 * Processes one received email. `recipients` are the webhook's `to` and `received_for` (signed by
 * Resend). Never throws for an expected failure; it logs a sync-log line for a known team and
 * returns the outcome.
 */
export async function processInboundEmail(
  input: { emailId: string; recipients: string[] },
  deps: ReceiveDeps = {},
): Promise<ReceiveResult> {
  const db = deps.db ?? adminClient();
  const env = deps.env ?? process.env;
  const clock = deps.now ?? (() => new Date());
  const out = (outcome: ReceiveOutcome, code: string | null, drafts = 0, teamId?: string): ReceiveResult => ({ outcome, code, drafts, teamId });

  let domain: string;
  try {
    domain = inboundDomainFromEnv(env);
  } catch {
    return out("not_configured", "not_configured");
  }
  const token = parseRecipient(input.recipients, domain);
  if (!token) return out("unknown", null);
  const found = await connectionForToken(db, token);
  if (!found) return out("unknown", null);
  const { teamId, connectionId } = found;

  // 1. The body (the webhook carries metadata only).
  let email: ReceivedEmail;
  try {
    email = await (deps.client ?? resendInboundFromEnv(env)).getReceivedEmail(input.emailId);
  } catch (e) {
    const code = resendCode(e);
    await logLine(db, teamId, { status: "error", code, itemsRead: 0 });
    return out("error", code, 0, teamId);
  }
  // Belt and braces: every one of our addresses the fetched message names must be this one.
  const named = ourTokens([...email.to, ...email.receivedFor], domain);
  if ([...named].some((t) => t !== token)) return out("unknown", null);

  const plain = email.text ?? (email.html ? htmlToText(decodeHtmlField(email.html)) : "");

  // 2. Gmail's forwarding confirmation: shown on the Connections page, never sent to the model,
  //    not counted against the inbound caps (a reservation of 0 calls).
  const confirmation = isGmailForwardingConfirmation(email.from, email.subject, plain, email.authentication);
  if (confirmation) {
    const stored = await storeConfirmation(db, teamId, confirmation, clock());
    await logLine(db, teamId, {
      status: stored ? "skipped" : "error",
      code: stored ? "gmail_confirmation" : "db_failed",
      itemsRead: stored ? 1 : 0,
    });
    return out(stored ? "confirmation" : "error", stored ? "gmail_confirmation" : "db_failed", 0, teamId);
  }

  // 3. Inbound caps and shared intake caps, in one locked step, before any model call. From here
  //    on the email counts against the inbound caps whatever happens next; an unused sort or
  //    extract call is freed again when the run is finished with fewer calls.
  const res = await reserve(db, teamId, 1, 1);
  if (!res.ok) {
    if (res.refused) return out("capped", res.refused, 0, teamId);
    return out("error", "db_failed", 0, teamId);
  }
  const runId = res.runId;
  const done = async (line: RunLine, outcome: ReceiveOutcome, drafts = 0): Promise<ReceiveResult> => {
    await finish(db, runId, line);
    return out(outcome, line.code, drafts, teamId);
  };

  try {
    // 4. Text for the model; too long is not extracted (the founder pastes the part that matters).
    const { text, truncated } = toExtractionText({
      from: email.from,
      subject: email.subject,
      date: email.createdAt,
      text: email.text,
      html: email.html,
    });
    if (truncated) return await done({ status: "skipped", code: "too_long", itemsRead: 1 }, "skipped");
    const hash = emailDedupeHash(email);
    const dup = await db.from("intake_drafts").select("id").eq("team_id", teamId).eq("source_hash", hash).limit(1);
    if (dup.error) return await done({ status: "error", code: "db_failed", itemsRead: 1 }, "error");
    if ((dup.data ?? []).length > 0) return await done({ status: "skipped", code: "duplicate", itemsRead: 1 }, "skipped");

    // 5. Model calls: one sort and one extract, reserved above.
    let llm: LlmClient;
    try {
      llm = deps.llm ?? llmFromEnv();
    } catch {
      return await done({ status: "error", code: "llm_not_configured", itemsRead: 1 }, "error");
    }
    const r = await runExtraction({
      llm,
      origin: "email",
      text,
      itemDate: itemDate(email.createdAt, clock()),
      now: clock(),
      budget: { sort: 1, extract: 1 },
      allowedKinds: EMAIL_KINDS,
    });
    const line = extractionLine(r);
    if (r.status !== "ok") return await done(line, r.status === "error" ? "error" : "skipped");

    // 6. The model calls can take tens of seconds. If the founder turned forwarding off or rotated
    //    the address meanwhile, write nothing: disconnect promised the email drafts are gone (D7).
    const revoked = { ...line, status: "skipped" as const, code: "address_revoked", drafts: 0 };
    let stillOurs: boolean;
    try {
      stillOurs = (await connectionForToken(db, token))?.connectionId === connectionId;
    } catch {
      stillOurs = false;
    }
    if (!stillOurs) return await done(revoked, "skipped");

    // 7. Drafts, through intake_store_item (0015): it locks the live connection row, so a
    //    disconnect either happened first (nothing stored) or waits and then deletes them.
    if (r.drafts.length > 0) {
      const { data, error } = await db.rpc("intake_store_item", {
        p_connection: connectionId,
        p_item: email.id,
        p_hash: hash,
        p_drafts: r.drafts.map((d) => ({ kind: d.kind, ordinal: d.ordinal, proposed: d.fields, quotes: d.quotes, flags: d.flags })),
        p_replace_pending: false,
      });
      if (error) {
        const code = error.code === "54000" ? "inbox_full" : "db_failed";
        return await done({ ...line, status: "error", code, drafts: 0 }, "error");
      }
      const row = (Array.isArray(data) ? data[0] : data) as { stored: boolean; inserted: number } | undefined;
      if (row?.stored !== true) return await done(revoked, "skipped");
    }
    return r.drafts.length > 0 ? await done(line, "drafted", r.drafts.length) : await done(line, "no_drafts");
  } catch (e) {
    // Unexpected (a database call threw): close the line so it stops counting as "running".
    await finish(db, runId, { status: "error", code: "failed", itemsRead: 1 });
    throw e;
  }
}
