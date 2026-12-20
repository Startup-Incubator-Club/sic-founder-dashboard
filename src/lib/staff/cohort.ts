import type { Ctx } from "@/lib/data/ctx";
import { getTeamData } from "@/lib/data/teamData";
import type { NudgeRow, TeamData } from "@/lib/data/types";
import { checklist } from "@/lib/gates/checklist";
import { gateDayLabel } from "@/lib/gates/gateDay";
import { GATE_DAYS, type Tier } from "@/lib/gates/tiers";
import { deriveSnapshot } from "@/lib/home/snapshot";
import { computeSignals, type Signal } from "@/lib/signals/compute";
import { activeNudges, meetingRequestedAt, openSubmissionTeams } from "@/lib/signals/nudges";

/** No new interview, experiment, metric or decision for more than this many days = stalled. */
export const STALLED_AFTER_DAYS = 14;
/** Fewer interviews than this, or no experiment with data, = thin data. */
export const MIN_INTERVIEWS = 5;

const DAY = 86_400_000;

export type Risk = "ok" | "stalled" | "thin_data";

export type CohortRow = {
  teamId: string;
  name: string;
  tier: number;
  /** Interviews in the latest week on the home Pace chart. */
  pace: number;
  /** Unmet checklist items for the next tier. */
  missing: string[];
  nextGate: string | null;
  risk: Risk;
  /** Live meeting signals (arithmetic, src/lib/signals/compute.ts). */
  signals: Signal[];
  /** Active (not resolved) nudges; RLS gives reviewers none. */
  nudges: NudgeRow[];
};

export function newestActivity(data: TeamData): number | null {
  const times = [
    ...data.interviews.map((i) => Date.parse(i.held_on)),
    ...data.experiments.map((e) => Date.parse(e.created_at)),
    ...data.metrics.map((m) => Date.parse(m.period_start)),
    ...data.decisions.map((d) => Date.parse(d.created_at)),
  ].filter((t) => !Number.isNaN(t));
  return times.length === 0 ? null : Math.max(...times);
}

export function riskOf(data: TeamData, now: Date): Risk {
  const newest = newestActivity(data);
  if (newest === null) return "thin_data";
  if (now.getTime() - newest > STALLED_AFTER_DAYS * DAY) return "stalled";
  const withData = data.experiments.filter((e) => (e.data ?? "").trim().length > 0).length;
  return data.interviews.length < MIN_INTERVIEWS || withData === 0 ? "thin_data" : "ok";
}

/**
 * One row per team the caller can see (RLS: a conflicted reviewer does not get that
 * team). Each team read is audited as 'cohort_summary'. The team's meeting signals and
 * nudges are read in the same loop, after that audit, so the meeting list on /staff
 * cannot be built from an unaudited read.
 */
export async function cohortRows(ctx: Ctx, now: Date = new Date()): Promise<CohortRow[]> {
  const teams = await ctx.db.from("teams").select("id").order("name");
  if (teams.error) throw new Error(`Could not read teams: ${teams.error.message}`);

  const rows: CohortRow[] = [];
  for (const { id } of teams.data ?? []) {
    const data = await getTeamData(ctx, id as string, "cohort_summary");
    const [open, nudges] = await Promise.all([
      openSubmissionTeams(ctx.db, [data.team.id]),
      activeNudges(ctx.db, [data.team.id]),
    ]);
    const weeks = deriveSnapshot(data).interviewsPerWeek;
    const next = data.team.tier + 1;
    const top = next > 5;
    rows.push({
      teamId: data.team.id,
      name: data.team.name,
      tier: data.team.tier,
      pace: weeks.length === 0 ? 0 : weeks[weeks.length - 1].count,
      missing: top
        ? []
        : checklist(next as Tier, data)
            .items.filter((i) => !i.met)
            .map((i) => i.label),
      nextGate: top ? null : gateDayLabel(next as Tier),
      risk: riskOf(data, now),
      signals: computeSignals(data, now, open.has(data.team.id), GATE_DAYS, meetingRequestedAt(nudges)),
      nudges,
    });
  }
  return rows;
}
