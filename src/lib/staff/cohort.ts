import type { Ctx } from "@/lib/data/ctx";
import { githubLastActiveOn } from "@/lib/data/github";
import { getTeamData } from "@/lib/data/teamData";
import type { NudgeRow } from "@/lib/data/types";
import { checklist } from "@/lib/gates/checklist";
import { gateDayLabel } from "@/lib/gates/gateDay";
import { GATE_DAYS, type Tier } from "@/lib/gates/tiers";
import { deriveSnapshot } from "@/lib/home/snapshot";
import { computeSignals, type Signal } from "@/lib/signals/compute";
import { activeNudges, meetingRequestedAt, openSubmissionTeams } from "@/lib/signals/nudges";
import { riskOf, type Risk } from "./risk";

export { MIN_INTERVIEWS, STALLED_AFTER_DAYS, newestActivity, riskOf, type Risk } from "./risk";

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

/**
 * One row per team the caller can see (RLS: a conflicted reviewer does not get that
 * team). Teams are read side by side. Each team read is audited as 'cohort_summary', and that
 * team's meeting signals and nudges are read after its audit, so the meeting list on /staff
 * cannot be built from an unaudited read.
 */
export async function cohortRows(ctx: Ctx, now: Date = new Date()): Promise<CohortRow[]> {
  const teams = await ctx.db.from("teams").select("id").order("name");
  if (teams.error) throw new Error(`Could not read teams: ${teams.error.message}`);

  return Promise.all((teams.data ?? []).map(({ id }) => cohortRow(ctx, id as string, now)));
}

async function cohortRow(ctx: Ctx, teamId: string, now: Date): Promise<CohortRow> {
  const teamData = await getTeamData(ctx, teamId, "cohort_summary");
  // Read after the cohort_summary audit; RLS returns GitHub counts only when the founder shares them.
  const [open, nudges, githubLast] = await Promise.all([
    openSubmissionTeams(ctx.db, [teamData.team.id]),
    activeNudges(ctx.db, [teamData.team.id]),
    githubLastActiveOn(ctx.db, teamData.team.id),
  ]);
  const data = { ...teamData, githubLastActiveOn: githubLast };
  const weeks = deriveSnapshot(data).interviewsPerWeek;
  const next = data.team.tier + 1;
  const top = next > 5;
  return {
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
  };
}
