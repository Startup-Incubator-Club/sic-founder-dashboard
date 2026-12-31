import Link from "next/link";
import { redirect } from "next/navigation";
import { HomeView } from "@/components/home/HomeView";
import { withYours } from "@/lib/benchmarks/compute";
import { mediansFor } from "@/lib/benchmarks/load";
import { GithubWeekly } from "@/components/github/GithubWeekly";
import { githubLastActiveOn, githubWeeksForFounder } from "@/lib/data/github";
import { getTeamData } from "@/lib/data/teamData";
import { deriveSnapshot } from "@/lib/home/snapshot";
import { nextGate } from "@/lib/gates/gateDay";
import { GATE_DAYS } from "@/lib/gates/tiers";
import { computeSignals } from "@/lib/signals/compute";
import { homeNotice } from "@/lib/signals/labels";
import { activeNudges, meetingRequestedAt, mergeLive, openSubmissionTeams } from "@/lib/signals/nudges";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../team";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/login");
  const now = new Date();
  const own = getTeamData(ctx, teamId);
  // Everything else is optional: a failure there must not take the home page down.
  const optional = (what: string) => (e: unknown) => {
    console.error(`${what} failed:`, e instanceof Error ? e.message : e);
    return undefined;
  };
  const [data, benchmarks, signals = [], githubWeeks] = await Promise.all([
    own,
    Promise.all([own, mediansFor(teamId)])
      .then(([mine, medians]) => withYours(medians, mine, now))
      .catch(optional("benchmarks")),
    // Built from the live merge, as on /gate, so the notice says which signals are on SIC's
    // list already and which join it at 6 AM.
    Promise.all([
      own,
      activeNudges(ctx.db, [teamId]),
      openSubmissionTeams(ctx.db, [teamId]),
      githubLastActiveOn(ctx.db, teamId),
    ])
      .then(([mine, nudges, open, githubLast]) =>
        mergeLive(computeSignals({ ...mine, githubLastActiveOn: githubLast }, now, open.has(teamId), GATE_DAYS, meetingRequestedAt(nudges)), nudges, now),
      )
      .catch(optional("signals")),
    // GitHub weekly numbers, only while GitHub is connected.
    githubWeeksForFounder(ctx, teamId, now).catch(optional("github counts")),
  ]);
  const home = (
    <HomeView
      benchmarks={benchmarks}
      snapshot={deriveSnapshot(data)}
      teamName={data.team.name}
      nextGate={nextGate(data.team.tier, now)}
      openExperiments={[...data.experiments]
        .reverse()
        .map((e) => ({ id: e.id, hypothesis: e.hypothesis, status: e.status }))}
    />
  );
  const github = githubWeeks ? <GithubWeekly weeks={githubWeeks} audience="founder" /> : null;
  if (signals.length === 0 && !github) return home;
  // HomeView is shared with the staff founder page, so the notice sits outside it.
  return (
    <>
      {signals.length > 0 && (
        <p className="notice" role="status">
          <Link href="/gate">{homeNotice(signals)}</Link>
        </p>
      )}
      {home}
      {github}
    </>
  );
}
