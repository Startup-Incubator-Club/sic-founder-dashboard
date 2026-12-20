/**
 * Email forwarding for founders (P5): create, rotate and turn off the team's private address,
 * see its status, the Gmail forwarding confirmations and the email sync log. Server-only plain
 * module; the "use server" wrappers live in src/app/(founder)/(gated)/connections/email-actions.ts.
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): inbound_addresses and inbound_confirmations (migration 0017) and intake_connections
 * (0015) have no policies and no client grants by design, so writes to them go through the service
 * role here, and only after `founderTeam()` has checked the session (founder role, own team from
 * team_members through ctx.db, consent on file). The team id always comes from the session, never
 * from input. Reads of the founder's own status, confirmations and sync log go through ctx.db (RLS
 * and security definer functions). Disconnect clears pending email drafts through intake_disconnect
 * (0015, service role, one transaction); sync log lines are intake_reserve(0, 0) + intake_finish_run.
 *
 * The address's token is returned ONCE, to the founder who made it, and never stored, logged or
 * put in an error message: the database keeps only sha256(token).
 */
import { z } from "zod";
import { hasConsented } from "@/lib/consent";
import type { Ctx } from "@/lib/data/ctx";
import type { IntakeRunRow } from "@/lib/data/types";
import { adminClient } from "@/lib/supabase/admin";
import { sourceMode } from "../mode";
import { formatAddress, hashToken, inboundDomainFromEnv, newInboundToken } from "./address";
import { EMAIL_CONSENT_VERSION } from "./consent";

export type EmailErrorCode =
  | "off" // INBOUND_EMAIL_MODE is off
  | "forbidden" // not a founder, no team, or consent screen not accepted
  | "consent_required" // the email consent box was not ticked for the current version
  | "not_configured" // INBOUND_EMAIL_DOMAIN missing or invalid, or fake mode on Vercel
  | "already_connected"
  | "not_connected"
  | "invalid"
  | "failed";

export type EmailResult<T = object> = ({ ok: true } & T) | { ok: false; code: EmailErrorCode };

export type EmailDeps = { env?: NodeJS.ProcessEnv; now?: Date };

export type EmailStatus = {
  status: "connected" | "error" | "disconnected";
  consentVersion: string | null;
  consentedAt: string | null;
  /** When the active address was made; null when there is none. */
  addressCreatedAt: string | null;
  rotations: number;
};

export type EmailConfirmation = {
  id: string;
  code: string | null;
  /** Only when the message passed DKIM or DMARC (the database never returns it otherwise). */
  confirmUrl: string | null;
  requester: string | null;
  authenticated: boolean;
  receivedAt: string;
};

const fail = (code: EmailErrorCode) => ({ ok: false as const, code });

/** The signed-in founder's own team (consent on file when asked). Never from input. */
async function founderTeam(ctx: Ctx, opts: { requireConsent: boolean }): Promise<string | null> {
  if (ctx.role !== "founder") return null;
  const { data, error } = await ctx.db
    .from("team_members")
    .select("team_id")
    .eq("user_id", ctx.userId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read team: ${error.message}`);
  const team = (data?.team_id as string | undefined) ?? null;
  if (!team) return null;
  // Server actions are public endpoints: the (gated) layout's consent check does not cover them.
  if (opts.requireConsent && !(await hasConsented(ctx))) return null;
  return team;
}

export function emailMode(env: NodeJS.ProcessEnv = process.env): "off" | "fake" | "real" | "bad" {
  try {
    return sourceMode("INBOUND_EMAIL_MODE", env);
  } catch {
    return "bad"; // fake on Vercel
  }
}

function domainOf(env: NodeJS.ProcessEnv): string | null {
  try {
    return inboundDomainFromEnv(env);
  } catch {
    return null;
  }
}

/** A sync log line with no model call: a reservation of 0 calls (always granted), finished at once. */
async function logRun(teamId: string, code: string): Promise<void> {
  const db = adminClient();
  const r = await db.rpc("intake_reserve", { p_team: teamId, p_source: "email", p_sort: 0, p_extract: 0 });
  const row = (Array.isArray(r.data) ? r.data[0] : r.data) as { run_id: string | null } | undefined;
  if (r.error || !row?.run_id) {
    console.error("inbound email: could not write the sync log:", r.error?.code ?? "no run");
    return;
  }
  const f = await db.rpc("intake_finish_run", { p_run: row.run_id, p_status: "skipped", p_items_read: 0, p_error_code: code });
  if (f.error) console.error("inbound email: could not write the sync log:", f.error.code);
}

/** The team's live email connection (at most one: partial unique index, 0015), or null. Old rows are history. */
async function liveConnection(teamId: string): Promise<{ ok: true; id: string | null } | { ok: false }> {
  const { data, error } = await adminClient()
    .from("intake_connections")
    .select("id")
    .eq("team_id", teamId)
    .eq("source", "email")
    .neq("status", "disconnected")
    .maybeSingle();
  if (error) return { ok: false };
  return { ok: true, id: (data?.id as string | undefined) ?? null };
}

/** A fresh token stored as its hash, as the team's only active address. */
async function insertAddress(
  teamId: string,
  userId: string,
): Promise<{ ok: true; token: string; hash: string } | { ok: false; code: string | undefined }> {
  const token = newInboundToken();
  const hash = hashToken(token);
  const { error } = await adminClient()
    .from("inbound_addresses")
    .insert({ team_id: teamId, token_hash: hash, created_by: userId });
  if (error) {
    // 23505: another address is active for the team (one active per team, migration 0017).
    if (error.code !== "23505") console.error("inbound email: could not store the address:", error.code);
    return { ok: false, code: error.code };
  }
  return { ok: true, token, hash };
}

/** An address that a create left behind longer ago than this is stale; a fresher one may be a create in flight. */
const STALE_ADDRESS_MS = 60_000;

async function revokeActive(teamId: string, reason: "rotated" | "disconnected", now: Date): Promise<boolean> {
  const { error } = await adminClient()
    .from("inbound_addresses")
    .update({ revoked_at: now.toISOString(), revoked_reason: reason })
    .eq("team_id", teamId)
    .is("revoked_at", null);
  if (error) console.error("inbound email: could not revoke the address:", error.code);
  return !error;
}

// ---------------------------------------------------------------------------------------------
// Reads (ctx.db only)

export async function emailForwardingStatus(ctx: Ctx): Promise<EmailStatus | null> {
  const team = await founderTeam(ctx, { requireConsent: false });
  if (!team) return null;
  const [conns, addr] = await Promise.all([
    ctx.db.rpc("intake_connection_status", { p_team: team }),
    ctx.db.rpc("inbound_address_status", { p_team: team }),
  ]);
  if (conns.error) throw new Error(`Could not read connections: ${conns.error.message}`);
  if (addr.error) throw new Error(`Could not read the address: ${addr.error.message}`);
  const row = ((conns.data ?? []) as Record<string, string | null>[]).find((r) => r.source === "email");
  if (!row) return null;
  const a = ((addr.data ?? []) as { created_at: string; rotations: number }[])[0];
  return {
    status: row.status as EmailStatus["status"],
    consentVersion: row.consent_version,
    consentedAt: row.consented_at,
    addressCreatedAt: a?.created_at ?? null,
    rotations: a?.rotations ?? 0,
  };
}

export async function listEmailConfirmations(ctx: Ctx): Promise<EmailConfirmation[]> {
  const team = await founderTeam(ctx, { requireConsent: false });
  if (!team) return [];
  const { data, error } = await ctx.db.rpc("inbound_confirmation_list", { p_team: team });
  if (error) throw new Error(`Could not read confirmations: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    code: (r.confirmation_code as string | null) ?? null,
    confirmUrl: r.authenticated ? ((r.confirm_url as string | null) ?? null) : null,
    requester: (r.requester as string | null) ?? null,
    authenticated: r.authenticated === true,
    receivedAt: r.received_at as string,
  }));
}

/** The email lines of the team's sync log, newest first (RLS: founders of the team). */
export async function listEmailRuns(ctx: Ctx, limit = 20): Promise<IntakeRunRow[]> {
  const team = await founderTeam(ctx, { requireConsent: false });
  if (!team) return [];
  const { data, error } = await ctx.db
    .from("intake_runs")
    .select("*")
    .eq("team_id", team)
    .eq("source", "email")
    .order("started_at", { ascending: false })
    .limit(Math.max(1, Math.min(limit, 100)));
  if (error) throw new Error(`Could not load the sync log: ${error.message}`);
  return (data ?? []) as IntakeRunRow[];
}

// ---------------------------------------------------------------------------------------------
// Create, rotate

/** Turns forwarding on: records consent and makes the team's address. Returns the full address once. */
export async function createInboundAddress(
  ctx: Ctx,
  input: { consentVersion: unknown },
  deps: EmailDeps = {},
): Promise<EmailResult<{ address: string }>> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  const mode = emailMode(env);
  if (mode === "off") return fail("off");
  if (mode === "bad") return fail("not_configured");
  const team = await founderTeam(ctx, { requireConsent: true });
  if (!team) return fail("forbidden");
  if (input.consentVersion !== EMAIL_CONSENT_VERSION) return fail("consent_required");
  const domain = domainOf(env);
  if (!domain) return fail("not_configured");

  const db = adminClient();
  const existing = await liveConnection(team);
  if (!existing.ok) return fail("failed");
  if (existing.id) return fail("already_connected");

  // Clear an address left active by an earlier attempt that died half way (older than a minute).
  // A fresher one belongs to a create running right now (a double submit, or a teammate): leave it,
  // and let the unique index below turn this attempt away.
  const stale = await db
    .from("inbound_addresses")
    .update({ revoked_at: now.toISOString(), revoked_reason: "disconnected" })
    .eq("team_id", team)
    .is("revoked_at", null)
    .lt("created_at", new Date(now.getTime() - STALE_ADDRESS_MS).toISOString());
  if (stale.error) return fail("failed");
  const made = await insertAddress(team, ctx.userId);
  if (!made.ok) return fail(made.code === "23505" ? "already_connected" : "failed");

  // A NEW row every time: an earlier, disconnected row stays as the consent record (D7). The
  // partial unique index (one live row per team and source) turns a concurrent create away (23505).
  const saved = await db.from("intake_connections").insert({
    team_id: team,
    source: "email",
    status: "connected",
    consent_version: EMAIL_CONSENT_VERSION,
    consented_by: ctx.userId,
    consented_at: now.toISOString(),
  });
  if (saved.error) {
    // Revoke only the address this attempt made, never another one.
    await db
      .from("inbound_addresses")
      .update({ revoked_at: now.toISOString(), revoked_reason: "disconnected" })
      .eq("token_hash", made.hash)
      .is("revoked_at", null);
    return fail(saved.error.code === "23505" ? "already_connected" : "failed");
  }
  const token = made.token;
  await logRun(team, "connected");
  return { ok: true, address: formatAddress(token, domain) };
}

/** A new address; the old one stops matching at once. Returns the full new address once. */
export async function rotateInboundAddress(ctx: Ctx, deps: EmailDeps = {}): Promise<EmailResult<{ address: string }>> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  const mode = emailMode(env);
  if (mode === "off") return fail("off");
  if (mode === "bad") return fail("not_configured");
  const team = await founderTeam(ctx, { requireConsent: true });
  if (!team) return fail("forbidden");
  const domain = domainOf(env);
  if (!domain) return fail("not_configured");

  const conn = await liveConnection(team);
  if (!conn.ok) return fail("failed");
  if (!conn.id) return fail("not_connected");

  // Revoke first: the unique index allows one active address, and the old one must die even if
  // making the new one fails (the founder can rotate again).
  if (!(await revokeActive(team, "rotated", now))) return fail("failed");
  const made = await insertAddress(team, ctx.userId);
  if (!made.ok) return fail("failed");
  await logRun(team, "address_rotated");
  return { ok: true, address: formatAddress(made.token, domain) };
}

// ---------------------------------------------------------------------------------------------
// Confirmations

const Id = z.string().uuid();

/** The founder has used (or doesn't need) a Gmail confirmation: delete it. */
export async function dismissEmailConfirmation(ctx: Ctx, input: { id: unknown }): Promise<EmailResult> {
  const team = await founderTeam(ctx, { requireConsent: false });
  if (!team) return fail("forbidden");
  const id = Id.safeParse(input.id);
  if (!id.success) return fail("invalid");
  const { error } = await adminClient().from("inbound_confirmations").delete().eq("id", id.data).eq("team_id", team);
  return error ? fail("failed") : { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Disconnect (D7): address revoked, pending email drafts deleted, confirmations deleted.

export async function disconnectEmail(ctx: Ctx, deps: EmailDeps = {}): Promise<EmailResult<{ draftsDeleted: number }>> {
  const now = deps.now ?? new Date();
  // Withdrawing works whatever the mode or consent state: nobody is ever stuck connected.
  const team = await founderTeam(ctx, { requireConsent: false });
  if (!team) return fail("forbidden");

  const db = adminClient();
  const conn = await liveConnection(team);
  if (!conn.ok) return fail("failed");
  if (!conn.id) return fail("not_connected");

  // 1. The address stops working first, so nothing new arrives while the rest is cleared.
  if (!(await revokeActive(team, "disconnected", now))) return fail("failed");

  // 2. In one transaction (intake_disconnect, 0015): consent withdrawn (the row is kept as the
  //    consent record and marked disconnected), pending email drafts and per-item hashes deleted.
  //    It locks the connection row, so an email still being processed (intake_store_item locks
  //    the same row) either stored first and is deleted here, or stores nothing afterwards.
  //    Confirmed entries and the contentless stubs of resolved drafts stay (design doc Q7).
  //    There is no provider-side webhook per team to remove (one Resend endpoint for the hub).
  const res = await db.rpc("intake_disconnect", {
    p_connection: conn.id,
    p_by: ctx.userId,
    p_webhook_removed: true,
    p_at: now.toISOString(),
  });
  if (res.error) return fail("failed");
  if (res.data === null) return fail("not_connected"); // a concurrent disconnect got there first

  // 3. Gmail confirmations: nothing kept that is no longer needed.
  const delConf = await db.from("inbound_confirmations").delete().eq("team_id", team);
  if (delConf.error) return fail("failed");

  await logRun(team, "disconnected");
  return { ok: true, draftsDeleted: Number(res.data ?? 0) };
}
