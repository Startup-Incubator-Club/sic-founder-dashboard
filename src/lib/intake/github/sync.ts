/**
 * GitHub sync: recompute a team's weekly counts from the API, keep installation repo ids
 * current, and clean up when the App is uninstalled. Design doc "Sources > GitHub App",
 * "Sync and scheduling (D9)". Numbers only: no model, no drafts, no commit counts.
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): runs from the GitHub webhook route (after the signature check), the install callback
 * (first sync after connect) and the intake sweep, with no user session in the first and last.
 * Reads github_installations and the team's github connection; writes github_weekly_counts,
 * repo ids, the connection's last sync and the sync log. Every row it writes carries the team id
 * of the installation row it loaded, never one taken from a request.
 *
 * Never logs payloads, repo names, tokens or provider messages: only ids and short codes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { pacificToday } from "@/lib/dates";
import { adminClient } from "@/lib/supabase/admin";
import { GITHUB_API, GITHUB_JSON_HEADERS, GithubError, assertAllowedGithubUrl, githubErrorFrom, type GithubClient } from "./client";
import { GITHUB_CONSENT_VERSION } from "./consent";
import { weekStartOf, weeklyActivity, type GithubActivity } from "./counts";
import { githubFromEnv, type GithubDeps } from "./fromEnv";

/** Weeks recomputed by each sweep (this week and the 7 before it). */
export const GITHUB_SWEEP_WEEKS = 8;
/** Repositories read per installation per sync; the rest wait (founders pick a few at install). */
export const MAX_REPOS_PER_INSTALLATION = 20;

/** Webhook recounts are skipped when another started, or one finished, this recently. */
export const GITHUB_RECOUNT_DEBOUNCE_MS = 2 * 60_000;

const DAY_MS = 86_400_000;

export type GithubSyncDeps = {
  db?: SupabaseClient;
  /**
   * Webhook recounts only: skip (stoppedBy "debounced") when another recount started, or one
   * finished, less than this many ms ago. The sweep and the first sync after connect pass none.
   */
  debounceMs?: number;
  github?: GithubDeps;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  deadline?: number;
};

export type GithubSyncResult = {
  teamId: string;
  weeks: number;
  itemsRead: number;
  /** Short code when the sync stopped early or failed; null when it finished. */
  stoppedBy: string | null;
};

/** Monday (YYYY-MM-DD) that starts a window of `weeks` Pacific weeks ending this week. */
export function windowStart(now: Date, weeks: number): string {
  const thisWeek = weekStartOf(pacificToday(now));
  return new Date(Date.parse(`${thisWeek}T00:00:00Z`) - (Math.max(1, weeks) - 1) * 7 * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

async function logRun(
  db: SupabaseClient,
  teamId: string,
  started: Date,
  finished: Date,
  line: { status: "ok" | "error" | "skipped"; code: string | null; itemsRead?: number },
): Promise<void> {
  const { error } = await db.from("intake_runs").insert({
    team_id: teamId,
    source: "github",
    status: line.status,
    started_at: started.toISOString(),
    finished_at: (finished < started ? started : finished).toISOString(),
    items_read: Math.min(line.itemsRead ?? 0, 10000),
    error_code: line.code,
  });
  if (error) console.error("github sync: could not write the sync log:", error.code);
}

export { logRun as logGithubRun };

function failureCode(e: unknown): string {
  if (e instanceof GithubError) return `github_${e.kind}`;
  return "github_failed";
}

/**
 * Recompute the last `weeks` weeks of one team's counts from GitHub. Weeks before the window
 * are left as they are. Writes nothing to the counts unless every repo was read.
 */
export async function syncTeamCounts(
  teamId: string,
  deps: GithubSyncDeps & { weeks?: number } = {},
): Promise<GithubSyncResult> {
  const db = deps.db ?? adminClient();
  const clock = deps.now ?? (() => new Date());
  const started = clock();
  const weeks = Math.max(1, Math.min(deps.weeks ?? GITHUB_SWEEP_WEEKS, 52));
  const out: GithubSyncResult = { teamId, weeks, itemsRead: 0, stoppedBy: null };

  const conn = await db
    .from("intake_connections")
    .select("id, status, consent_version")
    .eq("team_id", teamId)
    .eq("source", "github")
    .in("status", ["connected", "error"])
    .maybeSingle();
  if (conn.error) throw new Error(`Could not read the connection: ${conn.error.code}`);
  if (!conn.data) {
    out.stoppedBy = "not_connected";
    return out;
  }
  // Nothing is read from GitHub under an older consent text: the founder is asked again on
  // /connections first (consent.ts).
  if (conn.data.consent_version !== GITHUB_CONSENT_VERSION) {
    out.stoppedBy = "consent_outdated";
    return out;
  }
  const installs = await db
    .from("github_installations")
    .select("id, installation_id")
    .eq("team_id", teamId)
    .is("removed_at", null);
  if (installs.error) throw new Error(`Could not read installations: ${installs.error.code}`);
  if ((installs.data ?? []).length === 0) {
    out.stoppedBy = "no_installation";
    return out;
  }

  // Records this start; webhook recounts give up here when one ran moments ago (the sweep
  // reconciles), so a burst of events does not start a burst of full recounts.
  const claim = await db.rpc("github_claim_sync", {
    p_team: teamId,
    p_started: started.toISOString(),
    p_min_gap_seconds: Math.max(0, Math.round((deps.debounceMs ?? 0) / 1000)),
  });
  if (claim.error) throw new Error(`Could not claim the sync: ${claim.error.code}`);
  if (claim.data !== true) {
    out.stoppedBy = "debounced";
    return out;
  }

  const from = windowStart(clock(), weeks);
  const since = new Date(`${from}T00:00:00Z`); // before Pacific midnight of that Monday
  const activity: GithubActivity[] = [];
  try {
    const github = deps.github ?? githubFromEnv(deps.env);
    for (const inst of installs.data ?? []) {
      let client: GithubClient;
      try {
        client = await github.clientFor(Number(inst.installation_id));
      } catch (e) {
        // GitHub no longer knows the installation: when it confirms that with the App JWT,
        // treat it as uninstalled (the webhook may have been missed or ignored).
        if (e instanceof GithubError && e.kind === "not_found" && (await confirmGone(github, Number(inst.installation_id)))) {
          await removeInstallation(Number(inst.installation_id), { db, now: clock() });
          out.stoppedBy = "github_uninstalled";
          return out;
        }
        throw e;
      }
      const repos = await client.listInstallationRepos();
      const ids = repos.map((r) => r.id).slice(0, 1000);
      const upd = await db.from("github_installations").update({ repo_ids: ids }).eq("id", inst.id);
      if (upd.error) throw new Error(`repo ids: ${upd.error.code}`);
      for (const repo of repos.slice(0, MAX_REPOS_PER_INSTALLATION)) {
        if (deps.deadline !== undefined && clock().getTime() >= deps.deadline) {
          out.stoppedBy = "time";
          return out; // nothing written: the next sweep starts again
        }
        const [pulls, deployments, issues] = await Promise.all([
          client.listMergedPullsSince(repo.fullName, since),
          client.listProductionDeploymentsSince(repo.fullName, since),
          client.listClosedIssuesSince(repo.fullName, since),
        ]);
        out.itemsRead += pulls.length + deployments.length + issues.length;
        activity.push({ pulls, deployments, issues });
      }
    }
  } catch (e) {
    const code = failureCode(e);
    out.stoppedBy = code;
    const auth = e instanceof GithubError && (e.kind === "unauthorized" || e.kind === "not_found");
    await db
      .from("intake_connections")
      .update({ last_sync_at: clock().toISOString(), last_error_code: code, ...(auth ? { status: "error" } : {}) })
      .eq("id", conn.data.id);
    await logRun(db, teamId, started, clock(), { status: "error", code, itemsRead: out.itemsRead });
    return out;
  }

  const rows = weeklyActivity(...activity)
    .filter((w) => w.weekStart >= from)
    .map((w) => ({
      week_start: w.weekStart,
      merged_prs: w.mergedPrs,
      production_deployments: w.productionDeployments,
      active_days: w.activeDays,
      issues_closed: w.issuesClosed,
      last_active_on: w.lastActiveDay,
    }));
  // One transaction (migration 0016): upsert the weeks, then drop the window's weeks that have
  // nothing in them now (an item can leave a week, e.g. a deployment marked failed later). A
  // failure changes nothing, and a recount that started before the stored one writes nothing.
  const write = await db.rpc("github_write_counts", {
    p_team: teamId,
    p_started: started.toISOString(),
    p_finished: clock().toISOString(),
    p_from: from,
    p_rows: rows,
  });
  if (write.error) {
    out.stoppedBy = "db_failed";
    await logRun(db, teamId, started, clock(), { status: "error", code: "db_failed", itemsRead: out.itemsRead });
    return out;
  }
  if (write.data !== true) {
    out.stoppedBy = "superseded";
    return out;
  }
  await db
    .from("intake_connections")
    .update({ last_sync_at: clock().toISOString(), last_error_code: null, status: "connected" })
    .eq("id", conn.data.id);
  await logRun(db, teamId, started, clock(), { status: "ok", code: null, itemsRead: out.itemsRead });
  return out;
}

/** Weeks to recompute so the week of `at` (an event's timestamp) is included. */
export function weeksToCover(at: string | null | undefined, now: Date): number {
  const t = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(t) || t > now.getTime()) return 1;
  const from = weekStartOf(pacificToday(new Date(t)));
  const thisWeek = weekStartOf(pacificToday(now));
  const n = Math.round((Date.parse(`${thisWeek}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (7 * DAY_MS)) + 1;
  return Math.max(1, Math.min(n, GITHUB_SWEEP_WEEKS));
}

/** Every team with a live GitHub connection, one after another, within the deadline. */
export async function sweepAllGithub(
  deps: GithubSyncDeps = {},
): Promise<{ teams: number; failed: number; results: GithubSyncResult[] }> {
  const db = deps.db ?? adminClient();
  const clock = deps.now ?? (() => new Date());
  const { data, error } = await db
    .from("intake_connections")
    .select("team_id")
    .eq("source", "github")
    .in("status", ["connected", "error"]);
  if (error) throw new Error(`Could not list connections: ${error.code}`);
  const results: GithubSyncResult[] = [];
  let failed = 0;
  for (const row of data ?? []) {
    if (deps.deadline !== undefined && clock().getTime() >= deps.deadline) break;
    try {
      const r = await syncTeamCounts(row.team_id as string, { ...deps, db });
      results.push(r);
      if (r.stoppedBy && r.stoppedBy !== "github_uninstalled" && (r.stoppedBy.startsWith("github_") || r.stoppedBy === "db_failed")) failed += 1;
    } catch (e) {
      failed += 1;
      console.error("intake sweep: a GitHub team failed:", e instanceof Error ? e.name : "unknown");
    }
  }
  return { teams: (data ?? []).length, failed, results };
}

// ---------------------------------------------------------------------------------------------
// Cleanup (disconnect in the hub, or uninstall at GitHub)

/**
 * Removes everything GitHub-related for a team: installation ids, weekly counts and pending
 * GitHub drafts (none are made today), and withdraws the connection's consent. The counts go
 * too: they were shared under a consent that is now withdrawn (D7). Replay ids stay (the sweep
 * prunes them after 7 days), so an old delivery id cannot be replayed after a reconnect. The
 * write fence moves to now, so a recount still in flight cannot write counts back.
 */
export async function clearGithubForTeam(
  db: SupabaseClient,
  teamId: string,
  opts: { revokedBy: string | null; code: string | null; now?: Date },
): Promise<void> {
  const now = opts.now ?? new Date();
  const conn = await db.from("intake_connections").select("id").eq("team_id", teamId).eq("source", "github").maybeSingle();
  if (conn.error) throw new Error(`Could not read the connection: ${conn.error.code}`);
  const steps = [
    db.from("github_weekly_counts").delete().eq("team_id", teamId),
    db.from("github_installations").delete().eq("team_id", teamId),
    db.from("intake_drafts").delete().eq("team_id", teamId).eq("source", "github").eq("status", "pending"),
    db.from("intake_items").delete().eq("team_id", teamId).eq("source", "github"),
  ];
  for (const s of steps) {
    const r = await s;
    if (r.error) throw new Error(`Could not clear GitHub data: ${r.error.code}`);
  }
  const fence = await db
    .from("github_sync_state")
    .upsert({ team_id: teamId, written_started_at: now.toISOString() }, { onConflict: "team_id" });
  if (fence.error) throw new Error(`Could not clear GitHub data: ${fence.error.code}`);
  if (conn.data) {
    const upd = await db
      .from("intake_connections")
      .update({
        status: "disconnected",
        cursor: null,
        settings: {},
        revoked_by: opts.revokedBy,
        revoked_at: now.toISOString(),
        last_error_code: opts.code,
      })
      .eq("id", conn.data.id);
    if (upd.error) throw new Error(`Could not update the connection: ${upd.error.code}`);
  }
  await logRun(db, teamId, now, now, { status: "skipped", code: opts.code ?? "disconnected" });
}

/**
 * GitHub confirmed an installation is gone (deleted). Marks it removed; when it was the team's
 * last one, the team is disconnected (counts and ids deleted). Returns the team id, or null for
 * an installation we do not know. Callers confirm with GitHub first (installationStateAtGithub).
 */
export async function removeInstallation(
  installationId: number,
  deps: { db?: SupabaseClient; now?: Date; code?: string } = {},
): Promise<string | null> {
  const db = deps.db ?? adminClient();
  const row = await db
    .from("github_installations")
    .select("id, team_id")
    .eq("installation_id", installationId)
    .maybeSingle();
  if (row.error) throw new Error(`Could not read the installation: ${row.error.code}`);
  if (!row.data) return null;
  const teamId = row.data.team_id as string;
  const now = deps.now ?? new Date();
  const mark = await db.from("github_installations").update({ removed_at: now.toISOString(), repo_ids: [] }).eq("id", row.data.id);
  if (mark.error) throw new Error(`Could not mark the installation: ${mark.error.code}`);
  const others = await db.from("github_installations").select("id").eq("team_id", teamId).is("removed_at", null);
  if (others.error) throw new Error(`Could not read installations: ${others.error.code}`);
  if ((others.data ?? []).length === 0) {
    await clearGithubForTeam(db, teamId, { revokedBy: null, code: deps.code ?? "github_uninstalled", now });
  }
  return teamId;
}

/** installation_repositories added/removed: keep the stored repo ids in step. */
export async function updateRepoIds(
  installationId: number,
  change: { added: number[]; removed: number[] },
  deps: { db?: SupabaseClient } = {},
): Promise<string | null> {
  const db = deps.db ?? adminClient();
  const row = await db
    .from("github_installations")
    .select("id, team_id, repo_ids")
    .eq("installation_id", installationId)
    .is("removed_at", null)
    .maybeSingle();
  if (row.error) throw new Error(`Could not read the installation: ${row.error.code}`);
  if (!row.data) return null;
  const ids = new Set(((row.data.repo_ids ?? []) as (number | string)[]).map(Number));
  for (const id of change.added) ids.add(id);
  for (const id of change.removed) ids.delete(id);
  const next = [...ids].filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 1000);
  const upd = await db.from("github_installations").update({ repo_ids: next }).eq("id", row.data.id);
  if (upd.error) throw new Error(`Could not update repo ids: ${upd.error.code}`);
  return row.data.team_id as string;
}

// ---------------------------------------------------------------------------------------------
// Confirming installation events with GitHub

export type InstallationState = "gone" | "suspended" | "active";

/**
 * What GitHub itself says about an installation (`GET /app/installations/{id}` with the App
 * JWT): 404 is "gone", a `suspended_at` is "suspended". GitHub signs only the body of a webhook,
 * not the delivery id, so a captured `installation` body could be replayed under a new id; the
 * hub acts on deleted, suspend and unsuspend only when this answer agrees. Throws on any other
 * failure, so the webhook answers 500 and GitHub's redelivery can try again.
 */
export async function installationStateAtGithub(github: GithubDeps, installationId: number): Promise<InstallationState> {
  if (!Number.isSafeInteger(installationId) || installationId <= 0) throw new Error("invalid installation id");
  const url = assertAllowedGithubUrl(`${GITHUB_API}/app/installations/${installationId}`, "GET").toString();
  const res = await github.fetch(url, {
    method: "GET",
    headers: { ...GITHUB_JSON_HEADERS, Authorization: `Bearer ${github.appJwt()}` },
    redirect: "error",
  });
  if (res.status === 404) return "gone";
  if (!res.ok) throw githubErrorFrom(res);
  const body = (await res.json().catch(() => null)) as { id?: unknown; suspended_at?: unknown } | null;
  if (!body || body.id !== installationId) throw new GithubError("bad_response", res.status, "GitHub returned an unexpected installation");
  return typeof body.suspended_at === "string" && body.suspended_at !== "" ? "suspended" : "active";
}

async function confirmGone(github: GithubDeps, installationId: number): Promise<boolean> {
  try {
    return (await installationStateAtGithub(github, installationId)) === "gone";
  } catch {
    return false;
  }
}

/**
 * GitHub confirmed the installation is suspended. Suspending pauses, it does not withdraw
 * consent: the installation is marked removed (so nothing is read and its events are ignored)
 * but kept, so an unsuspend can bring it back. When it was the team's last active one, the
 * connection shows the problem ("github_suspended"). Counts already stored stay. Returns the
 * team id, or null for an installation we do not know or that is already paused.
 */
export async function suspendInstallation(
  installationId: number,
  deps: { db?: SupabaseClient; now?: Date } = {},
): Promise<string | null> {
  const db = deps.db ?? adminClient();
  const now = deps.now ?? new Date();
  const row = await db
    .from("github_installations")
    .select("id, team_id")
    .eq("installation_id", installationId)
    .is("removed_at", null)
    .maybeSingle();
  if (row.error) throw new Error(`Could not read the installation: ${row.error.code}`);
  if (!row.data) return null;
  const teamId = row.data.team_id as string;
  const mark = await db.from("github_installations").update({ removed_at: now.toISOString() }).eq("id", row.data.id);
  if (mark.error) throw new Error(`Could not mark the installation: ${mark.error.code}`);
  const others = await db.from("github_installations").select("id").eq("team_id", teamId).is("removed_at", null);
  if (others.error) throw new Error(`Could not read installations: ${others.error.code}`);
  if ((others.data ?? []).length === 0) {
    const upd = await db
      .from("intake_connections")
      .update({ status: "error", last_error_code: "github_suspended" })
      .eq("team_id", teamId)
      .eq("source", "github")
      .in("status", ["connected", "error"]);
    if (upd.error) throw new Error(`Could not update the connection: ${upd.error.code}`);
  }
  await logRun(db, teamId, now, now, { status: "skipped", code: "github_suspended" });
  return teamId;
}

/**
 * GitHub confirmed a suspended installation is active again. Brings it back only while it is
 * still ours: its row still exists (a disconnect deletes it) and the team's connection is live.
 * Returns the team id, or null when there is nothing to bring back.
 */
export async function unsuspendInstallation(
  installationId: number,
  deps: { db?: SupabaseClient; now?: Date } = {},
): Promise<string | null> {
  const db = deps.db ?? adminClient();
  const now = deps.now ?? new Date();
  const row = await db
    .from("github_installations")
    .select("id, team_id")
    .eq("installation_id", installationId)
    .not("removed_at", "is", null)
    .maybeSingle();
  if (row.error) throw new Error(`Could not read the installation: ${row.error.code}`);
  if (!row.data) return null;
  const teamId = row.data.team_id as string;
  const conn = await db
    .from("intake_connections")
    .select("id, last_error_code")
    .eq("team_id", teamId)
    .eq("source", "github")
    .in("status", ["connected", "error"])
    .maybeSingle();
  if (conn.error) throw new Error(`Could not read the connection: ${conn.error.code}`);
  if (!conn.data) return null;
  const back = await db.from("github_installations").update({ removed_at: null }).eq("id", row.data.id);
  if (back.error) throw new Error(`Could not update the installation: ${back.error.code}`);
  if (conn.data.last_error_code === "github_suspended") {
    const upd = await db
      .from("intake_connections")
      .update({ status: "connected", last_error_code: null })
      .eq("id", conn.data.id);
    if (upd.error) throw new Error(`Could not update the connection: ${upd.error.code}`);
  }
  await logRun(db, teamId, now, now, { status: "skipped", code: "github_unsuspended" });
  return teamId;
}

/**
 * Any installation row we hold for this id, removed (suspended) or not, with the team's live
 * connection. Null when we never linked it or the team is no longer connected.
 */
export async function linkedInstallation(
  installationId: number,
  db: SupabaseClient = adminClient(),
): Promise<{ teamId: string; connectionId: string; removed: boolean } | null> {
  const row = await db
    .from("github_installations")
    .select("team_id, removed_at")
    .eq("installation_id", installationId)
    .maybeSingle();
  if (row.error) throw new Error(`Could not read the installation: ${row.error.code}`);
  if (!row.data) return null;
  const teamId = row.data.team_id as string;
  const conn = await db
    .from("intake_connections")
    .select("id")
    .eq("team_id", teamId)
    .eq("source", "github")
    .in("status", ["connected", "error"])
    .maybeSingle();
  if (conn.error) throw new Error(`Could not read the connection: ${conn.error.code}`);
  if (!conn.data) return null;
  return { teamId, connectionId: conn.data.id as string, removed: row.data.removed_at !== null };
}
