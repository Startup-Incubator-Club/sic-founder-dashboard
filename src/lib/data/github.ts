/**
 * GitHub weekly counts for display and for the "stalled" rule. Reads go through the caller's
 * client, so RLS decides: founders of the team always; staff and keshif only while the founder's
 * GitHub connection shares the counts (migration 0016); reviewers never. Staff views audit
 * (AGENTS.md rule 7) as "github_counts".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { pacificToday } from "@/lib/dates";
import { weekStartOf } from "@/lib/intake/github/counts";
import type { Ctx } from "./ctx";
import { auditRead } from "./teamData";

export type GithubWeek = {
  weekStart: string;
  mergedPrs: number;
  productionDeployments: number;
  activeDays: number;
  issuesClosed: number;
};

/** Weeks shown on founder home and the staff founder page. */
export const GITHUB_WEEKS_SHOWN = 4;
const WEEK_MS = 7 * 86_400_000;

/** The last `n` Pacific weeks, newest first, with missing weeks as zeros. */
export function lastWeeks(rows: GithubWeek[], now: Date, n = GITHUB_WEEKS_SHOWN): GithubWeek[] {
  const byWeek = new Map(rows.map((r) => [r.weekStart, r]));
  const thisWeek = Date.parse(`${weekStartOf(pacificToday(now))}T00:00:00Z`);
  const out: GithubWeek[] = [];
  for (let i = 0; i < n; i++) {
    const w = new Date(thisWeek - i * WEEK_MS).toISOString().slice(0, 10);
    out.push(byWeek.get(w) ?? { weekStart: w, mergedPrs: 0, productionDeployments: 0, activeDays: 0, issuesClosed: 0 });
  }
  return out;
}

async function readWeeks(db: SupabaseClient, teamId: string, now: Date, n: number): Promise<GithubWeek[]> {
  const from = new Date(Date.parse(`${weekStartOf(pacificToday(now))}T00:00:00Z`) - (n - 1) * WEEK_MS)
    .toISOString()
    .slice(0, 10);
  const { data, error } = await db
    .from("github_weekly_counts")
    .select("week_start, merged_prs, production_deployments, active_days, issues_closed")
    .eq("team_id", teamId)
    .gte("week_start", from)
    .order("week_start", { ascending: false });
  if (error) throw new Error(`Could not read GitHub counts: ${error.message}`);
  return lastWeeks(
    (data ?? []).map((r) => ({
      weekStart: r.week_start as string,
      mergedPrs: r.merged_prs as number,
      productionDeployments: r.production_deployments as number,
      activeDays: r.active_days as number,
      issuesClosed: r.issues_closed as number,
    })),
    now,
    n,
  );
}

/** Founder home: the team's last 4 weeks while GitHub is connected; null when it is not. */
export async function githubWeeksForFounder(ctx: Ctx, teamId: string, now: Date = new Date()): Promise<GithubWeek[] | null> {
  if (ctx.role !== "founder") return null;
  const status = await ctx.db.rpc("intake_connection_status", { p_team: teamId });
  if (status.error) throw new Error(`Could not read connections: ${status.error.message}`);
  const gh = ((status.data ?? []) as { source: string; status: string }[]).find((r) => r.source === "github");
  if (!gh || gh.status === "disconnected") return null;
  return readWeeks(ctx.db, teamId, now, GITHUB_WEEKS_SHOWN);
}

/**
 * Staff founder page: the counts only when the founder shares them, audited before they are
 * returned. Null (and no audit row) when they are not shared or the caller is not staff/keshif.
 */
export async function githubWeeksForStaff(ctx: Ctx, teamId: string, now: Date = new Date()): Promise<GithubWeek[] | null> {
  if (ctx.role !== "staff" && ctx.role !== "keshif") return null;
  const shared = await ctx.db.rpc("github_counts_shared", { p_team: teamId });
  if (shared.error) throw new Error(`Could not read GitHub sharing: ${shared.error.message}`);
  if (shared.data !== true) return null;
  const weeks = await readWeeks(ctx.db, teamId, now, GITHUB_WEEKS_SHOWN);
  await auditRead(ctx, teamId, "github_counts");
  return weeks;
}

/**
 * Newest Pacific date with GitHub activity, for the "stalled" rule (src/lib/staff/risk.ts), or
 * null. Only while the founder shares the counts, so founders, staff and the daily cron all
 * compute the same signal. Callers that read for staff must already have audited the team read
 * (cohort_summary does).
 *
 * Throws on a database error rather than answering null: null means "no GitHub activity", and
 * the daily cron would then open a false "stalled" nudge. The cron counts a throwing team as
 * failed; founder pages catch it and show the page without signals.
 */
export async function githubLastActiveOn(db: SupabaseClient, teamId: string): Promise<string | null> {
  const shared = await db.rpc("github_counts_shared", { p_team: teamId });
  if (shared.error) throw new Error(`Could not read GitHub sharing: ${shared.error.message}`);
  if (shared.data !== true) return null;
  const { data, error } = await db
    .from("github_weekly_counts")
    .select("last_active_on")
    .eq("team_id", teamId)
    .not("last_active_on", "is", null)
    .order("last_active_on", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read GitHub counts: ${error.message}`);
  return (data?.last_active_on as string | undefined) ?? null;
}
