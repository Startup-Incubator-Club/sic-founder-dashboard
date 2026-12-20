/**
 * Connect and disconnect intake sources (P3: Granola). Server-only plain module; the
 * "use server" wrappers live in src/app/(founder)/(gated)/connections/actions.ts.
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): intake_connections and intake_secrets have no policies and no client grants by design,
 * so writes to them go through the service role here, and only after the session checks in
 * `founderOf()` (founder role, own team from team_members through ctx.db, consent on file). The
 * team id always comes from the session, never from input. Reads of the founder's own status and
 * sync log go through ctx.db (RLS). Disconnect's deletions (secrets, pending drafts, hashes, replay
 * ids) run in one service-role transaction, intake_disconnect (0015), so a sync that is still
 * running can never store anything after the founder withdrew consent.
 *
 * The pasted API key is never logged, never stored in plain text, never returned to the client
 * and never put in an error message.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { hasConsented } from "@/lib/consent";
import type { Ctx } from "@/lib/data/ctx";
import type { IntakeRunRow } from "@/lib/data/types";
import { adminClient } from "@/lib/supabase/admin";
import { collectAll, GranolaError, type GranolaClient } from "./granola/client";
import { GRANOLA_CONSENT_VERSION } from "./granola/consent";
import { granolaFromEnv, type GranolaFactory } from "./granola/fromEnv";
import { sourceMode } from "./mode";
import { decryptSecret, encryptSecret, keyFromEnv, type EncryptionKey } from "./secrets";

/** On connect, the first sweep reads notes updated in the last 7 days; older ones go through paste-in. Pending James. */
export const GRANOLA_BACKFILL_DAYS = 7;
/** Folder pages read when listing (30 per page). */
const MAX_FOLDER_PAGES = 10;
/**
 * Key checks (find folders, connect) per team per rolling hour. Each check calls Granola with a
 * pasted key, so without a limit the hub could be used to test keys. Counted from the sync log
 * ("key_check" lines), so the founder sees each check too.
 */
export const GRANOLA_KEY_CHECKS_PER_HOUR = 10;

export type ConnectionErrorCode =
  | "off" // GRANOLA_MODE is off
  | "forbidden" // not a founder, no team, or consent screen not accepted
  | "consent_required" // the Granola consent box was not ticked for the current version
  | "invalid" // malformed key or folder id
  | "not_configured" // INTAKE_ENCRYPTION_KEY or SITE_URL missing on this deployment
  | "bad_key" // Granola refused the key (401)
  | "plan" // Granola answered 403/404: the plan has no API or webhooks (Business needed)
  | "folder_not_found"
  | "already_connected"
  | "not_connected"
  | "granola_unavailable" // timeout, 429, 5xx, network: try again later
  | "rate_limited" // too many key checks this hour
  | "failed";

export type ConnectionResult<T = object> = ({ ok: true } & T) | { ok: false; code: ConnectionErrorCode };

export type ConnectionDeps = {
  granola?: GranolaFactory;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  /** Service-role client; tests inject one to simulate a failed write. Default adminClient(). */
  db?: SupabaseClient;
};

export type GranolaStatus = {
  status: "connected" | "error" | "disconnected";
  consentVersion: string | null;
  consentedAt: string | null;
  /** Set on a disconnected row: when consent was withdrawn. */
  revokedAt: string | null;
  lastSyncAt: string | null;
  lastErrorCode: string | null;
  folderName: string | null;
};

const ApiKey = z
  .string()
  .trim()
  .min(8)
  .max(200)
  .regex(/^\S+$/);
const FolderId = z.string().regex(/^fol_[A-Za-z0-9]{14}$/);

const fail = (code: ConnectionErrorCode) => ({ ok: false as const, code });

/** The signed-in founder's own team, with consent on file. Never from input. */
async function founderOf(ctx: Ctx, opts: { requireConsent: boolean }): Promise<string | null> {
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

function granolaMode(env: NodeJS.ProcessEnv): "off" | "fake" | "real" | "bad" {
  try {
    return sourceMode("GRANOLA_MODE", env);
  } catch {
    return "bad"; // fake on Vercel
  }
}

function mapGranolaError(e: unknown): ConnectionErrorCode {
  if (!(e instanceof GranolaError)) return "failed";
  if (e.kind === "auth") return "bad_key";
  if (e.kind === "forbidden" || e.kind === "not_found") return "plan";
  if (e.retryable) return "granola_unavailable";
  return "failed";
}

function encryptionKey(env: NodeJS.ProcessEnv): EncryptionKey | null {
  try {
    return keyFromEnv(env);
  } catch {
    return null;
  }
}

/** Base URL Granola posts to. Real mode needs an https SITE_URL; fake mode falls back to localhost. */
function siteUrl(env: NodeJS.ProcessEnv, mode: "fake" | "real"): string | null {
  const site = (env.SITE_URL ?? "").trim().replace(/\/+$/, "");
  if (mode === "real") return site.startsWith("https://") ? site : null;
  return site || "http://localhost:3000";
}

/** A sync log line with no model call: a reservation of 0 calls (always granted), finished at once. */
async function logRun(db: SupabaseClient, teamId: string, code: string): Promise<void> {
  const r = await db.rpc("intake_reserve", { p_team: teamId, p_source: "granola", p_sort: 0, p_extract: 0 });
  const row = (Array.isArray(r.data) ? r.data[0] : r.data) as { run_id: string | null } | undefined;
  if (r.error || !row?.run_id) {
    console.error("intake: could not write the sync log:", r.error?.code ?? "no run");
    return;
  }
  const f = await db.rpc("intake_finish_run", { p_run: row.run_id, p_status: "skipped", p_items_read: 0, p_error_code: code });
  if (f.error) console.error("intake: could not write the sync log:", f.error.code);
}

/**
 * Counts and records one key check for the team. False when the team already used its
 * GRANOLA_KEY_CHECKS_PER_HOUR. Two checks racing may both pass; that is fine for a throttle.
 */
async function allowKeyCheck(db: SupabaseClient, teamId: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const { count, error } = await db
    .from("intake_runs")
    .select("id", { count: "exact", head: true })
    .eq("team_id", teamId)
    .eq("source", "granola")
    .eq("error_code", "key_check")
    .gte("started_at", since);
  if (error) return false;
  if ((count ?? 0) >= GRANOLA_KEY_CHECKS_PER_HOUR) return false;
  await logRun(db, teamId, "key_check");
  return true;
}

// ---------------------------------------------------------------------------------------------
// Reads (ctx.db only)

/** The team's Granola connection as the founder sees it, through intake_connection_status (0015). */
export async function granolaStatus(ctx: Ctx): Promise<GranolaStatus | null> {
  const team = await founderOf(ctx, { requireConsent: false });
  if (!team) return null;
  const { data, error } = await ctx.db.rpc("intake_connection_status", { p_team: team });
  if (error) throw new Error(`Could not read connections: ${error.message}`);
  const row = ((data ?? []) as Record<string, string | null>[]).find((r) => r.source === "granola");
  if (!row) return null;
  return {
    status: row.status as GranolaStatus["status"],
    consentVersion: row.consent_version,
    consentedAt: row.consented_at,
    revokedAt: row.revoked_at ?? null,
    lastSyncAt: row.last_sync_at,
    lastErrorCode: row.last_error_code,
    folderName: row.folder_name,
  };
}

/** The Granola lines of the team's sync log, newest first (RLS: founders of the team). */
export async function listGranolaRuns(ctx: Ctx, limit = 20): Promise<IntakeRunRow[]> {
  const team = await founderOf(ctx, { requireConsent: false });
  if (!team) return [];
  const { data, error } = await ctx.db
    .from("intake_runs")
    .select("*")
    .eq("team_id", team)
    .eq("source", "granola")
    .order("started_at", { ascending: false })
    .limit(Math.max(1, Math.min(limit, 100)));
  if (error) throw new Error(`Could not load the sync log: ${error.message}`);
  return (data ?? []) as IntakeRunRow[];
}

// ---------------------------------------------------------------------------------------------
// Connect, step 1: check the key and list its folders. Stores nothing.

export async function listGranolaFolders(
  ctx: Ctx,
  input: { apiKey: unknown },
  deps: ConnectionDeps = {},
): Promise<ConnectionResult<{ folders: { id: string; name: string }[] }>> {
  const env = deps.env ?? process.env;
  const mode = granolaMode(env);
  if (mode === "off") return fail("off");
  if (mode === "bad") return fail("not_configured");
  const team = await founderOf(ctx, { requireConsent: true });
  if (!team) return fail("forbidden");
  const key = ApiKey.safeParse(input.apiKey);
  if (!key.success) return fail("invalid");
  if (!(await allowKeyCheck(deps.db ?? adminClient(), team, deps.now ?? new Date()))) return fail("rate_limited");
  const client = (deps.granola ?? ((k) => granolaFromEnv(k, env)))(key.data);
  try {
    const folders = await collectAll((cursor) => client.listFolders({ cursor }), MAX_FOLDER_PAGES);
    return { ok: true, folders: folders.map((f) => ({ id: f.id, name: f.name })) };
  } catch (e) {
    return fail(mapGranolaError(e));
  }
}

// ---------------------------------------------------------------------------------------------
// Connect, step 2: validate again, register the folder webhook, store the secrets encrypted.

export async function connectGranola(
  ctx: Ctx,
  input: { apiKey: unknown; folderId: unknown; consentVersion: unknown },
  deps: ConnectionDeps = {},
): Promise<ConnectionResult<{ folderName: string }>> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  const mode = granolaMode(env);
  if (mode === "off") return fail("off");
  if (mode === "bad") return fail("not_configured");
  const team = await founderOf(ctx, { requireConsent: true });
  if (!team) return fail("forbidden");
  if (input.consentVersion !== GRANOLA_CONSENT_VERSION) return fail("consent_required");
  const key = ApiKey.safeParse(input.apiKey);
  const folderId = FolderId.safeParse(input.folderId);
  if (!key.success || !folderId.success) return fail("invalid");

  // Fail closed before touching Granola: no key to encrypt with, or nowhere for Granola to post.
  const encKey = encryptionKey(env);
  const site = siteUrl(env, mode);
  if (!encKey || !site) return fail("not_configured");

  const db = deps.db ?? adminClient();
  const existing = await db
    .from("intake_connections")
    .select("id")
    .eq("team_id", team)
    .eq("source", "granola")
    .neq("status", "disconnected")
    .maybeSingle();
  if (existing.error) return fail("failed");
  if (existing.data) return fail("already_connected");
  if (!(await allowKeyCheck(db, team, now))) return fail("rate_limited");

  const client: GranolaClient = (deps.granola ?? ((k) => granolaFromEnv(k, env)))(key.data);
  let folderName: string;
  try {
    const folders = await collectAll((cursor) => client.listFolders({ cursor }), MAX_FOLDER_PAGES);
    const folder = folders.find((f) => f.id === folderId.data);
    if (!folder) return fail("folder_not_found");
    folderName = folder.name.slice(0, 200);
  } catch (e) {
    return fail(mapGranolaError(e));
  }

  // A reconnect gets a fresh row, so a webhook URL from an earlier connection never matches again.
  // Earlier, disconnected rows stay: they are the consent record (D7). The new row starts as a
  // disconnected placeholder (nothing reads it) and goes live only once the secrets are stored.
  const row = await db
    .from("intake_connections")
    .insert({ team_id: team, source: "granola", status: "disconnected" })
    .select("id")
    .single();
  if (row.error) return fail(row.error.code === "23505" ? "already_connected" : "failed");
  const connectionId = row.data.id as string;

  let endpoint: { id: string; signingSecret: string };
  try {
    endpoint = await client.createWebhook({ url: `${site}/api/webhooks/granola/${connectionId}`, folderIds: [folderId.data] });
  } catch (e) {
    await db.from("intake_connections").delete().eq("id", connectionId);
    return fail(mapGranolaError(e));
  }

  const apiKeySecret = encryptSecret(key.data, { teamId: team, source: "granola", purpose: "api_key" }, encKey);
  const hookSecret = encryptSecret(endpoint.signingSecret, { teamId: team, source: "granola", purpose: "webhook_secret" }, encKey);
  const stored = await db.from("intake_secrets").upsert(
    [
      { team_id: team, source: "granola", purpose: "api_key", ciphertext: apiKeySecret.ciphertext, key_id: apiKeySecret.keyId },
      { team_id: team, source: "granola", purpose: "webhook_secret", ciphertext: hookSecret.ciphertext, key_id: hookSecret.keyId },
    ],
    { onConflict: "team_id,source,purpose" },
  );
  const cursor = new Date(now.getTime() - GRANOLA_BACKFILL_DAYS * 86_400_000).toISOString();
  const updated = stored.error
    ? stored
    : await db
        .from("intake_connections")
        .update({
          status: "connected",
          consent_version: GRANOLA_CONSENT_VERSION,
          consented_by: ctx.userId,
          consented_at: now.toISOString(),
          cursor,
          settings: { folder_id: folderId.data, folder_name: folderName, webhook_endpoint_id: endpoint.id },
          last_error_code: null,
        })
        .eq("id", connectionId);
  if (updated.error) {
    // Undo in the same order as disconnect: webhook at Granola first, then the secrets. 23505: a
    // second connect raced this one and went live first (one live row per team and source).
    await client.deleteWebhook(endpoint.id).catch(() => undefined);
    await db.from("intake_secrets").delete().eq("team_id", team).eq("source", "granola");
    await db.from("intake_connections").delete().eq("id", connectionId);
    return fail(updated.error.code === "23505" ? "already_connected" : "failed");
  }
  await logRun(db, team, "connected");
  return { ok: true, folderName };
}

// ---------------------------------------------------------------------------------------------
// Disconnect (D7): webhook at Granola FIRST, then secrets, then pending drafts; consent revoked.

export async function disconnectGranola(
  ctx: Ctx,
  deps: ConnectionDeps = {},
): Promise<ConnectionResult<{ webhookRemoved: boolean; draftsDeleted: number }>> {
  const env = deps.env ?? process.env;
  // Withdrawing works whatever the mode or consent state: nobody is ever stuck connected.
  const team = await founderOf(ctx, { requireConsent: false });
  if (!team) return fail("forbidden");

  const db = deps.db ?? adminClient();
  const conn = await db
    .from("intake_connections")
    .select("id, status, settings")
    .eq("team_id", team)
    .eq("source", "granola")
    .neq("status", "disconnected")
    .maybeSingle();
  if (conn.error) return fail("failed");
  if (!conn.data) return fail("not_connected");
  const settings = (conn.data.settings ?? {}) as { webhook_endpoint_id?: string };

  // 1. Revoke at Granola, with the founder's key, while we still have it.
  let webhookRemoved = false;
  const secret = await db
    .from("intake_secrets")
    .select("ciphertext, key_id")
    .eq("team_id", team)
    .eq("source", "granola")
    .eq("purpose", "api_key")
    .maybeSingle();
  if (secret.data && settings.webhook_endpoint_id && granolaMode(env) !== "off" && granolaMode(env) !== "bad") {
    try {
      const apiKey = decryptSecret(
        secret.data.ciphertext as string,
        { teamId: team, source: "granola", purpose: "api_key" },
        { keyId: secret.data.key_id as string, keys: [keyFromEnv(env)] },
      );
      const client = (deps.granola ?? ((k) => granolaFromEnv(k, env)))(apiKey);
      await client.deleteWebhook(settings.webhook_endpoint_id);
      webhookRemoved = true;
    } catch (e) {
      // Already gone at Granola counts as removed. Anything else: carry on (the founder must be
      // able to leave), and tell them to remove it in Granola; our route rejects it from now on,
      // and the Connections page keeps saying so (last_error_code = webhook_delete_failed).
      if (e instanceof GranolaError && e.kind === "not_found") webhookRemoved = true;
    }
  }

  // 2-5, in one transaction (intake_disconnect, 0015): consent withdrawn (the row is marked
  // disconnected first, under a row lock, so a sync still running stores nothing more), then the
  // secrets, the pending Granola drafts (confirmed entries and resolved stubs stay, design doc
  // Q7), the per-item hashes and the replay ids. Team and source come from the connection row.
  const res = await db.rpc("intake_disconnect", {
    p_connection: conn.data.id,
    p_by: ctx.userId,
    p_webhook_removed: webhookRemoved,
    p_at: (deps.now ?? new Date()).toISOString(),
  });
  if (res.error) return fail("failed");
  if (res.data === null || res.data === undefined) return fail("not_connected");
  await logRun(db, team, "disconnected");
  return { ok: true, webhookRemoved, draftsDeleted: Number(res.data) };
}
