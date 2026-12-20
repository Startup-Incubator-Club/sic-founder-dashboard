/**
 * One forwarded email, from the Resend `email.received` webhook to drafts (P5). Design doc
 * "Sources > Email forwarding", "Caps", "Extraction (D5)".
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): runs after the Resend webhook route has verified the Svix signature, with no user
 * session. Finds the team ONLY by the hash of the token in our own recipient address (never from
 * anything else in the message), stores Gmail forwarding confirmations, counts the inbound caps,
 * writes drafts with source "email" (founders may only insert chat/paste drafts, so imported
 * provenance stays unforgeable) and the sync log.
 *
 * Everything in the email is untrusted third-party text. It goes to the model only through
 * runExtraction (wrapped as <source_text origin="email">), and only interview and spend drafts whose
 * quotes are found verbatim survive. Never logs content, subjects or addresses: ids and short codes only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { llmFromEnv, type LlmClient } from "@/lib/agents/llm";
import { INBOUND_EMAIL_CAP_GLOBAL_DAY, INBOUND_EMAIL_CAP_PER_TEAM_DAY } from "@/lib/agents/limits";
import { adminClient } from "@/lib/supabase/admin";
import type { IntakeKind } from "../extract";
import { budgetFor } from "../granola/sync";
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
  | "capped" // over today's inbound cap: no model call
  | "skipped" // too long, empty, duplicate, irrelevant
  | "drafted"
  | "no_drafts"
  | "error";

export type ReceiveResult = { outcome: ReceiveOutcome; code: string | null; drafts: number; teamId?: string };

type RunLine = {
  status: "ok" | "error" | "capped" | "skipped";
  code: string | null;
  itemsRead: number;
  drafts?: number;
  dropped?: number;
  sortCalls?: number;
  extractCalls?: number;
};

async function logRun(db: SupabaseClient, teamId: string, started: Date, finished: Date, line: RunLine): Promise<void> {
  const { error } = await db.from("intake_runs").insert({
    team_id: teamId,
    source: "email",
    status: line.status,
    started_at: started.toISOString(),
    finished_at: (finished < started ? started : finished).toISOString(),
    items_read: line.itemsRead,
    drafts_made: line.drafts ?? 0,
    dropped: line.dropped ?? 0,
    sort_calls: line.sortCalls ?? 0,
    extract_calls: line.extractCalls ?? 0,
    error_code: line.code,
  });
  if (error) console.error("inbound email: could not write the sync log:", error.code);
}

/** The team whose ACTIVE address the token belongs to, with a live email connection; else null. */
export async function teamForToken(db: SupabaseClient, token: string): Promise<string | null> {
  const addr = await db
    .from("inbound_addresses")
    .select("team_id")
    .eq("token_hash", hashToken(token))
    .is("revoked_at", null)
    .maybeSingle();
  if (addr.error) throw new Error(`Could not look up the address: ${addr.error.code}`);
  if (!addr.data) return null;
  const teamId = addr.data.team_id as string;
  const conn = await db.from("intake_connections").select("status").eq("team_id", teamId).eq("source", "email").maybeSingle();
  if (conn.error) throw new Error(`Could not read the connection: ${conn.error.code}`);
  return conn.data && conn.data.status !== "disconnected" ? teamId : null;
}

/** Inbound emails counted today (Pacific) for the team and for all teams (migration 0017). */
export async function inboundUsage(db: SupabaseClient, teamId: string, now: Date): Promise<{ team: number; global: number }> {
  const { data, error } = await db.rpc("inbound_email_usage_today", { p_team: teamId, p_at: now.toISOString() });
  if (error) throw new Error(`Could not read today's inbound usage: ${error.code}`);
  const row = ((data ?? []) as { team_emails: number; global_emails: number }[])[0];
  return { team: row?.team_emails ?? 0, global: row?.global_emails ?? 0 };
}

function extractionLine(r: RunExtractionResult): RunLine {
  const base = { itemsRead: 1, dropped: r.dropped.length, sortCalls: r.sortCalls, extractCalls: r.extractCalls };
  switch (r.status) {
    case "ok":
      return { ...base, status: "ok", code: r.drafts.length === 0 ? "no_drafts" : null, drafts: r.drafts.length };
    case "irrelevant":
      return { ...base, status: "skipped", code: "irrelevant" };
    case "capped":
      return { ...base, status: "capped", code: "cap" };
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
  const started = clock();
  const out = (outcome: ReceiveOutcome, code: string | null, drafts = 0, teamId?: string): ReceiveResult => ({ outcome, code, drafts, teamId });

  let domain: string;
  try {
    domain = inboundDomainFromEnv(env);
  } catch {
    return out("not_configured", "not_configured");
  }
  const token = parseRecipient(input.recipients, domain);
  if (!token) return out("unknown", null);
  const teamId = await teamForToken(db, token);
  if (!teamId) return out("unknown", null);

  // 1. The body (the webhook carries metadata only).
  let email: ReceivedEmail;
  try {
    email = await (deps.client ?? resendInboundFromEnv(env)).getReceivedEmail(input.emailId);
  } catch (e) {
    const code = resendCode(e);
    await logRun(db, teamId, started, clock(), { status: "error", code, itemsRead: 0 });
    return out("error", code, 0, teamId);
  }
  // Belt and braces: every one of our addresses the fetched message names must be this one.
  const named = ourTokens([...email.to, ...email.receivedFor], domain);
  if ([...named].some((t) => t !== token)) return out("unknown", null);

  const plain = email.text ?? (email.html ? htmlToText(decodeHtmlField(email.html)) : "");

  // 2. Gmail's forwarding confirmation: shown on the Connections page, never sent to the model.
  const confirmation = isGmailForwardingConfirmation(email.from, email.subject, plain, email.authentication);
  if (confirmation) {
    const stored = await storeConfirmation(db, teamId, confirmation, clock());
    await logRun(db, teamId, started, clock(), {
      status: stored ? "skipped" : "error",
      code: stored ? "gmail_confirmation" : "db_failed",
      itemsRead: stored ? 1 : 0,
    });
    return out(stored ? "confirmation" : "error", stored ? "gmail_confirmation" : "db_failed", 0, teamId);
  }

  // 3. Inbound caps, before any model call.
  let usage: { team: number; global: number };
  try {
    usage = await inboundUsage(db, teamId, clock());
  } catch {
    return out("error", "db_failed", 0, teamId);
  }
  if (usage.team >= INBOUND_EMAIL_CAP_PER_TEAM_DAY || usage.global >= INBOUND_EMAIL_CAP_GLOBAL_DAY) {
    const code = usage.team >= INBOUND_EMAIL_CAP_PER_TEAM_DAY ? "email_cap" : "email_cap_global";
    await logRun(db, teamId, started, clock(), { status: "capped", code, itemsRead: 1 });
    return out("capped", code, 0, teamId);
  }

  // 4. Text for the model; too long is not extracted (the founder pastes the part that matters).
  const { text, truncated } = toExtractionText({
    from: email.from,
    subject: email.subject,
    date: email.createdAt,
    text: email.text,
    html: email.html,
  });
  if (truncated) {
    await logRun(db, teamId, started, clock(), { status: "skipped", code: "too_long", itemsRead: 1 });
    return out("skipped", "too_long", 0, teamId);
  }
  const hash = emailDedupeHash(email);
  const dup = await db.from("intake_drafts").select("id").eq("team_id", teamId).eq("source_hash", hash).limit(1);
  if (dup.error) return out("error", "db_failed", 0, teamId);
  if ((dup.data ?? []).length > 0) {
    await logRun(db, teamId, started, clock(), { status: "skipped", code: "duplicate", itemsRead: 1 });
    return out("skipped", "duplicate", 0, teamId);
  }

  // 5. Model calls, within the shared intake caps (per team and all teams).
  let budget: { sort: number; extract: number };
  try {
    budget = await budgetFor(db, teamId, clock());
  } catch {
    return out("error", "db_failed", 0, teamId);
  }
  let llm: LlmClient;
  try {
    llm = deps.llm ?? llmFromEnv();
  } catch {
    await logRun(db, teamId, started, clock(), { status: "error", code: "llm_not_configured", itemsRead: 1 });
    return out("error", "llm_not_configured", 0, teamId);
  }
  const r = await runExtraction({
    llm,
    origin: "email",
    text,
    itemDate: itemDate(email.createdAt, clock()),
    now: clock(),
    budget,
    allowedKinds: EMAIL_KINDS,
  });
  const line = extractionLine(r);
  if (r.status !== "ok") {
    await logRun(db, teamId, started, clock(), line);
    const outcome: ReceiveOutcome = r.status === "capped" ? "capped" : r.status === "error" ? "error" : "skipped";
    return out(outcome, line.code, 0, teamId);
  }

  // 6. The model calls can take tens of seconds. If the founder turned forwarding off or rotated
  //    the address meanwhile, write nothing: disconnect promised the email drafts are gone (D7).
  let stillOurs: boolean;
  try {
    stillOurs = (await teamForToken(db, token)) === teamId;
  } catch {
    stillOurs = false;
  }
  if (!stillOurs) {
    await logRun(db, teamId, started, clock(), { ...line, status: "skipped", code: "address_revoked", drafts: 0 });
    return out("skipped", "address_revoked", 0, teamId);
  }

  // 7. Drafts, service role, source email, keyed by the Resend email id.
  if (r.drafts.length > 0) {
    const ins = await db.from("intake_drafts").upsert(
      r.drafts.map((d) => ({
        team_id: teamId,
        kind: d.kind,
        source: "email",
        source_item_id: email.id,
        ordinal: d.ordinal,
        source_hash: hash,
        proposed: d.fields,
        quotes: d.quotes,
        created_by: null,
      })),
      { onConflict: "team_id,source,source_item_id,kind,ordinal", ignoreDuplicates: true },
    );
    if (ins.error) {
      const code = ins.error.code === "54000" ? "inbox_full" : "db_failed";
      await logRun(db, teamId, started, clock(), { ...line, status: "error", code, drafts: 0 });
      return out("error", code, 0, teamId);
    }
  }
  await logRun(db, teamId, started, clock(), line);
  return r.drafts.length > 0 ? out("drafted", null, r.drafts.length, teamId) : out("no_drafts", line.code, 0, teamId);
}
