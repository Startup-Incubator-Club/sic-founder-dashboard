/**
 * Connect and disconnect the GitHub App (P4). Server-only plain module; the "use server"
 * wrappers live in src/app/(founder)/(gated)/connections/github-actions.ts and the install
 * callback is src/app/api/github/callback/route.ts.
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): github_installations and intake_connections have no client policies by design, so the
 * install callback and disconnect write them through the service role, and only after the session
 * checks: founder role, own team read through ctx.db (RLS), consent screen accepted, and for the
 * callback a valid signed state made for this profile and team, plus GitHub's own word
 * (GET /user/installations with the user's token) that the installation is theirs. The
 * `installation_id` on the callback URL is never trusted by itself.
 *
 * No token is ever stored, logged or returned: the user token is used once and dropped.
 */
import { z } from "zod";
import { hasConsented } from "@/lib/consent";
import type { Ctx } from "@/lib/data/ctx";
import type { IntakeRunRow } from "@/lib/data/types";
import { adminClient } from "@/lib/supabase/admin";
import {
  deleteInstallation,
  exchangeOAuthCode,
  makeState,
  verifyState,
  verifyUserHasInstallation,
  type InstallState,
} from "./app";
import { GithubError } from "./client";
import { GITHUB_CONSENT_VERSION } from "./consent";
import { DEMO_INSTALLATION_ID, githubConfig, githubFromEnv, githubMode, type GithubDeps } from "./fromEnv";
import { clearGithubForTeam, logGithubRun } from "./sync";

export type GithubConnectCode =
  | "connected"
  | "off" // GITHUB_APP_MODE is off
  | "forbidden" // not a founder of the team in the state, or consent screen not accepted
  | "consent_required"
  | "not_configured" // App settings missing on this deployment
  | "bad_state" // tampered, expired, or made for someone else
  | "requested" // an org owner must approve the install first
  | "invalid" // malformed code or installation id
  | "denied" // GitHub refused the authorization code
  | "not_yours" // the installation is not in the signed-in GitHub user's list
  | "taken" // the installation is already linked to another team
  | "github_unavailable"
  | "not_connected"
  | "link_failed" // the installation was linked but the connection could not be saved
  | "failed";

export type GithubDepsIn = { github?: GithubDeps; env?: NodeJS.ProcessEnv; now?: Date };

export type GithubStatus = {
  status: "connected" | "error" | "disconnected";
  consentVersion: string | null;
  consentedAt: string | null;
  lastSyncAt: string | null;
  lastErrorCode: string | null;
  accounts: { login: string; repoCount: number }[];
};

/** The signed-in founder's own team (through RLS), optionally with consent on file. Never from input. */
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
  if (opts.requireConsent && !(await hasConsented(ctx))) return null;
  return team;
}

// ---------------------------------------------------------------------------------------------
// Reads (ctx.db only)

export async function githubStatus(ctx: Ctx): Promise<GithubStatus | null> {
  const team = await founderTeam(ctx, { requireConsent: false });
  if (!team) return null;
  const [conn, inst] = await Promise.all([
    ctx.db.rpc("intake_connection_status", { p_team: team }),
    ctx.db.rpc("github_installation_summary", { p_team: team }),
  ]);
  if (conn.error) throw new Error(`Could not read connections: ${conn.error.message}`);
  if (inst.error) throw new Error(`Could not read installations: ${inst.error.message}`);
  const row = ((conn.data ?? []) as Record<string, string | null>[]).find((r) => r.source === "github");
  if (!row) return null;
  return {
    status: row.status as GithubStatus["status"],
    consentVersion: row.consent_version,
    consentedAt: row.consented_at,
    lastSyncAt: row.last_sync_at,
    lastErrorCode: row.last_error_code,
    accounts: ((inst.data ?? []) as { account_login: string; repo_count: number; removed: boolean }[])
      .filter((r) => !r.removed)
      .map((r) => ({ login: r.account_login, repoCount: r.repo_count })),
  };
}

/** The GitHub lines of the team's sync log, newest first (RLS: founders of the team). */
export async function listGithubRuns(ctx: Ctx, limit = 10): Promise<IntakeRunRow[]> {
  const team = await founderTeam(ctx, { requireConsent: false });
  if (!team) return [];
  const { data, error } = await ctx.db
    .from("intake_runs")
    .select("*")
    .eq("team_id", team)
    .eq("source", "github")
    .order("started_at", { ascending: false })
    .limit(Math.max(1, Math.min(limit, 50)));
  if (error) throw new Error(`Could not load the sync log: ${error.message}`);
  return (data ?? []) as IntakeRunRow[];
}

// ---------------------------------------------------------------------------------------------
// Connect, step 1: consent ticked -> signed state -> install URL. Stores nothing.

export async function githubInstallUrl(
  ctx: Ctx,
  input: { consentVersion: unknown },
  deps: GithubDepsIn = {},
): Promise<{ ok: true; url: string } | { ok: false; code: GithubConnectCode }> {
  const env = deps.env ?? process.env;
  const mode = githubMode(env);
  if (mode === "off") return { ok: false, code: "off" };
  if (mode === "bad") return { ok: false, code: "not_configured" };
  const team = await founderTeam(ctx, { requireConsent: true });
  if (!team) return { ok: false, code: "forbidden" };
  if (input.consentVersion !== GITHUB_CONSENT_VERSION) return { ok: false, code: "consent_required" };
  let config;
  try {
    config = githubConfig(env);
  } catch {
    return { ok: false, code: "not_configured" };
  }
  // The state is minted only here, after the consent tick, so a valid state at the callback
  // means this founder agreed to GITHUB_CONSENT_VERSION within the last 10 minutes.
  const state = makeState(config.stateSecret, ctx.userId, team, deps.now);
  if (mode === "fake") {
    const q = new URLSearchParams({
      code: "fake_code",
      installation_id: String(DEMO_INSTALLATION_ID),
      setup_action: "install",
      state,
    });
    return { ok: true, url: `/api/github/callback?${q}` };
  }
  return {
    ok: true,
    url: `https://github.com/apps/${config.slug}/installations/new?state=${encodeURIComponent(state)}`,
  };
}

// ---------------------------------------------------------------------------------------------
// Connect, step 2: the install callback.

const CallbackQuery = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  installation_id: z.string().regex(/^[1-9]\d{0,15}$/),
  state: z.string().min(1).max(512),
});

/**
 * Records the state's nonce, so each install link works once. "bad_state" when it was used
 * already. Expired records are pruned on the way (a state is refused after STATE_TTL_MS anyway).
 */
async function spendState(
  db: ReturnType<typeof adminClient>,
  state: InstallState,
  profileId: string,
  now: Date,
): Promise<"ok" | "bad_state" | "failed"> {
  await db.from("github_install_states").delete().lt("expires_at", now.toISOString());
  const ins = await db
    .from("github_install_states")
    .insert({ nonce: state.nonce, profile_id: profileId, used_at: now.toISOString(), expires_at: state.expiresAt.toISOString() });
  if (!ins.error) return "ok";
  return ins.error.code === "23505" ? "bad_state" : "failed";
}

/**
 * Makes the team's GitHub connection live under the current consent. A live row (connected or
 * error, e.g. a second installation for the same team) is updated in place, and only while it is
 * still live. Otherwise a NEW row is inserted: earlier, disconnected rows stay as the consent
 * record (D7). A concurrent connect that went live first (23505 on intake_connections_one_live)
 * is taken as the live row and updated.
 */
async function linkConnection(
  db: ReturnType<typeof adminClient>,
  team: string,
  profileId: string,
  now: Date,
): Promise<{ error: { code?: string } | null }> {
  const fields = {
    status: "connected",
    consent_version: GITHUB_CONSENT_VERSION,
    consented_by: profileId,
    consented_at: now.toISOString(),
    // The D1 exception: the consent text says staff and Keshif see the weekly numbers.
    settings: { share_counts_with_staff: true },
    last_error_code: null,
  };
  const updateLive = async () => {
    const live = await db
      .from("intake_connections")
      .select("id")
      .eq("team_id", team)
      .eq("source", "github")
      .neq("status", "disconnected")
      .maybeSingle();
    if (live.error) return { found: true, error: live.error };
    if (!live.data) return { found: false, error: null };
    const upd = await db
      .from("intake_connections")
      .update(fields)
      .eq("id", live.data.id)
      .neq("status", "disconnected")
      .select("id");
    if (upd.error) return { found: true, error: upd.error };
    return { found: (upd.data ?? []).length > 0, error: null };
  };
  const first = await updateLive();
  if (first.found) return { error: first.error };
  const ins = await db.from("intake_connections").insert({ team_id: team, source: "github", ...fields });
  if (!ins.error || ins.error.code !== "23505") return { error: ins.error };
  const again = await updateLive();
  return { error: again.found ? again.error : (again.error ?? { code: "23505" }) };
}

/**
 * Checks everything, then links the installation to the founder's team. Order matters: state
 * (HMAC, expiry, this profile) -> team through RLS and consent -> state used once (its nonce is
 * recorded; nothing else) -> GitHub code exchange -> GitHub confirms the installation is the
 * user's -> write. No installation or connection is written before the last step.
 */
export async function completeGithubInstall(
  ctx: Ctx,
  query: { code?: string | null; installation_id?: string | null; setup_action?: string | null; state?: string | null },
  deps: GithubDepsIn = {},
): Promise<{ code: GithubConnectCode; teamId?: string }> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  const mode = githubMode(env);
  if (mode === "off") return { code: "off" };
  if (mode === "bad") return { code: "not_configured" };
  let config;
  try {
    config = githubConfig(env);
  } catch {
    return { code: "not_configured" };
  }
  if (ctx.role !== "founder") return { code: "forbidden" };
  const state = verifyState(config.stateSecret, query.state, ctx.userId, now);
  if (!state) return { code: "bad_state" };
  const team = await founderTeam(ctx, { requireConsent: true });
  if (!team || team !== state.teamId) return { code: "forbidden" };
  // Single use: the first callback with this state records its nonce; a replay of the same
  // callback URL (browser history, a leaked link) is refused before GitHub is asked anything.
  const db = adminClient();
  const used = await spendState(db, state, ctx.userId, now);
  if (used !== "ok") return { code: used };
  if (query.setup_action === "request") return { code: "requested" };
  const q = CallbackQuery.safeParse({ code: query.code, installation_id: query.installation_id, state: query.state });
  if (!q.success) return { code: "invalid" };

  const github = deps.github ?? githubFromEnv(env);
  let verified;
  try {
    const userToken = await exchangeOAuthCode(github.fetch, config.clientId, config.clientSecret, q.data.code);
    verified = await verifyUserHasInstallation(github.fetch, userToken, q.data.installation_id);
  } catch (e) {
    if (e instanceof GithubError && e.kind === "unauthorized") return { code: "denied" };
    return { code: "github_unavailable" };
  }
  if (!verified) return { code: "not_yours" };

  const existing = await db
    .from("github_installations")
    .select("id, team_id, removed_at")
    .eq("installation_id", verified.installationId)
    .maybeSingle();
  if (existing.error) return { code: "failed" };
  if (existing.data && existing.data.team_id !== team && existing.data.removed_at === null) return { code: "taken" };

  // Repo ids now if GitHub answers; the first sync fills them in otherwise.
  let repoIds: number[] = [];
  try {
    repoIds = (await (await github.clientFor(verified.installationId)).listInstallationRepos()).map((r) => r.id).slice(0, 1000);
  } catch {
    repoIds = [];
  }
  const login = /^[A-Za-z0-9-]{1,39}$/.test(verified.accountLogin) ? verified.accountLogin : "unknown";
  const inst = existing.data
    ? await db
        .from("github_installations")
        .update({ team_id: team, account_id: verified.accountId, account_login: login, repo_ids: repoIds, removed_at: null })
        .eq("id", existing.data.id)
    : await db.from("github_installations").insert({
        team_id: team,
        installation_id: verified.installationId,
        account_id: verified.accountId,
        account_login: login,
        repo_ids: repoIds,
      });
  if (inst.error) return { code: inst.error.code === "23505" ? "taken" : "failed" };

  const conn = await linkConnection(db, team, ctx.userId, now);
  if (conn.error) {
    // Undo the installation row we just wrote, so the founder's "nothing was saved" holds. If
    // that fails too, the row is harmless (sync needs a live connection; a retry re-links it),
    // and the message says so.
    if (existing.data) return { code: "link_failed" };
    const undo = await db.from("github_installations").delete().eq("installation_id", verified.installationId).eq("team_id", team);
    return { code: undo.error ? "link_failed" : "failed" };
  }
  await logGithubRun(db, team, now, now, { status: "skipped", code: "connected" });
  return { code: "connected", teamId: team };
}

// ---------------------------------------------------------------------------------------------
// Agree again after the consent text changed (a new GITHUB_CONSENT_VERSION).

/**
 * A connected founder ticks the current consent text again. Records the new version, who and
 * when; nothing else changes. Until then, syncTeamCounts reads nothing ("consent_outdated").
 */
export async function reconsentGithub(
  ctx: Ctx,
  input: { consentVersion: unknown },
  deps: GithubDepsIn = {},
): Promise<{ ok: true } | { ok: false; code: GithubConnectCode }> {
  const team = await founderTeam(ctx, { requireConsent: true });
  if (!team) return { ok: false, code: "forbidden" };
  if (input.consentVersion !== GITHUB_CONSENT_VERSION) return { ok: false, code: "consent_required" };
  const db = adminClient();
  const upd = await db
    .from("intake_connections")
    .update({
      consent_version: GITHUB_CONSENT_VERSION,
      consented_by: ctx.userId,
      consented_at: (deps.now ?? new Date()).toISOString(),
    })
    .eq("team_id", team)
    .eq("source", "github")
    .neq("status", "disconnected")
    .select("id");
  if (upd.error) return { ok: false, code: "failed" };
  if ((upd.data ?? []).length === 0) return { ok: false, code: "not_connected" };
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Disconnect (D7): uninstall at GitHub where we can, then delete ids and counts; consent revoked.

export async function disconnectGithub(
  ctx: Ctx,
  deps: GithubDepsIn = {},
): Promise<{ ok: true; uninstalled: boolean } | { ok: false; code: GithubConnectCode }> {
  const env = deps.env ?? process.env;
  // Withdrawing works whatever the mode or consent state: nobody is ever stuck connected.
  const team = await founderTeam(ctx, { requireConsent: false });
  if (!team) return { ok: false, code: "forbidden" };
  const db = adminClient();
  const conn = await db
    .from("intake_connections")
    .select("id")
    .eq("team_id", team)
    .eq("source", "github")
    .neq("status", "disconnected")
    .maybeSingle();
  if (conn.error) return { ok: false, code: "failed" };
  if (!conn.data) return { ok: false, code: "not_connected" };

  const installs = await db.from("github_installations").select("installation_id").eq("team_id", team).is("removed_at", null);
  if (installs.error) return { ok: false, code: "failed" };
  let uninstalled = true;
  const mode = githubMode(env);
  if (mode === "off" || mode === "bad") {
    uninstalled = (installs.data ?? []).length === 0;
  } else {
    try {
      const github = deps.github ?? githubFromEnv(env);
      for (const i of installs.data ?? []) {
        try {
          await deleteInstallation(github.fetch, github.appJwt(), Number(i.installation_id));
        } catch {
          uninstalled = false;
        }
      }
    } catch {
      uninstalled = false;
    }
  }
  try {
    await clearGithubForTeam(db, team, {
      revokedBy: ctx.userId,
      code: uninstalled ? null : "uninstall_failed",
      now: deps.now,
    });
  } catch {
    return { ok: false, code: "failed" };
  }
  return { ok: true, uninstalled };
}
