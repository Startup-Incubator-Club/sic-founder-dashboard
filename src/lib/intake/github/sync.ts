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
import { GithubError, type GithubClient } from "./client";
import { weekStartOf, weeklyActivity, type GithubActivity } from "./counts";
import { githubFromEnv, type GithubDeps } from "./fromEnv";

/** Weeks recomputed by each sweep (this week and the 7 before it). */
export const GITHUB_SWEEP_WEEKS = 8;
/** Repositories read per installation per sync; the rest wait (founders pick a few at install). */
export const MAX_REPOS_PER_INSTALLATION = 20;

const DAY_MS = 86_400_000;

export type GithubSyncDeps = {
  db?: SupabaseClient;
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
    .select("id, status")
    .eq("team_id", teamId)
    .eq("source", "github")
    .in("status", ["connected", "error"])
    .maybeSingle();
  if (conn.error) throw new Error(`Could not read the connection: ${conn.error.code}`);
  if (!conn.data) {
    out.stoppedBy = "not_connected";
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

  const from = windowStart(clock(), weeks);
  const since = new Date(`${from}T00:00:00Z`); // before Pacific midnight of that Monday
  const activity: GithubActivity[] = [];
  try {
    const github = deps.github ?? githubFromEnv(deps.env);
    for (const inst of installs.data ?? []) {
      const client: GithubClient = await github.clientFor(Number(inst.installation_id));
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
      team_id: teamId,
      week_start: w.weekStart,
      merged_prs: w.mergedPrs,
      production_deployments: w.productionDeployments,
      active_days: w.activeDays,
      issues_closed: w.issuesClosed,
      last_active_on: w.lastActiveDay,
      updated_at: clock().toISOString(),
    }));
  // Weeks in the window with nothing in them lose any older row (an item can leave a week,
  // for example a deployment marked failed later).
  let stale = db.from("github_weekly_counts").delete().eq("team_id", teamId).gte("week_start", from);
  if (rows.length > 0) stale = stale.not("week_start", "in", `(${rows.map((r) => r.week_start).join(",")})`);
  const del = await stale;
  const up = del.error ? del : await db.from("github_weekly_counts").upsert(rows, { onConflict: "team_id,week_start" });
  if (up.error) {
    out.stoppedBy = "db_failed";
    await logRun(db, teamId, started, clock(), { status: "error", code: "db_failed", itemsRead: out.itemsRead });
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
      if (r.stoppedBy && (r.stoppedBy.startsWith("github_") || r.stoppedBy === "db_failed")) failed += 1;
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
 * Removes everything GitHub-related for a team: installation ids, weekly counts, replay ids and
 * pending GitHub drafts (none are made today), and withdraws the connection's consent. The
 * counts go too: they were shared under a consent that is now withdrawn (D7).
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
  if (conn.data) {
    await db.from("intake_webhook_events").delete().eq("connection_id", conn.data.id);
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
 * GitHub says an installation was deleted or suspended. Marks it removed; when it was the
 * team's last one, the team is disconnected (counts and ids deleted). Returns the team id, or
 * null for an installation we do not know.
 */
export async function removeInstallation(
  installationId: number,
  deps: { db?: SupabaseClient; now?: Date } = {},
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
    await clearGithubForTeam(db, teamId, { revokedBy: null, code: "github_uninstalled", now });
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

/** The team an active installation belongs to, or null. */
export async function teamOfInstallation(installationId: number, db: SupabaseClient = adminClient()): Promise<{ teamId: string; connectionId: string | null } | null> {
  const row = await db
    .from("github_installations")
    .select("team_id")
    .eq("installation_id", installationId)
    .is("removed_at", null)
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
  return { teamId, connectionId: (conn.data?.id as string | undefined) ?? null };
}
