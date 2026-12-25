import Link from "next/link";
import { redirect } from "next/navigation";
import { HomeView } from "@/components/home/HomeView";
import { benchmarksFor } from "@/lib/benchmarks/load";
import { GithubWeekly } from "@/components/github/GithubWeekly";
import { githubLastActiveOn, githubWeeksForFounder } from "@/lib/data/github";
import { getTeamData } from "@/lib/data/teamData";
import { deriveSnapshot } from "@/lib/home/snapshot";
import { GATE_DAYS } from "@/lib/gates/tiers";
import { computeSignals } from "@/lib/signals/compute";
import { homeNotice } from "@/lib/signals/labels";
import { activeNudges, meetingRequestedAt, mergeLive, openSubmissionTeams } from "@/lib/signals/nudges";
import { chatModeOrOff } from "@/lib/intake/chatMode";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../team";
import { ChatBox } from "./ChatBox";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/login");
  const data = await getTeamData(ctx, teamId);

  // Benchmarks are optional: a failure here must not take the home page down.
  const benchmarks = await benchmarksFor(teamId).catch((e) => {
    console.error("benchmarks failed:", e instanceof Error ? e.message : e);
    return undefined;
  });
  // Signals are optional here too: a failure must not take the home page down.
  // Built from the live merge, as on /gate, so the notice says which signals are on SIC's
  // list already and which join it at 6 AM.
  const now = new Date();
  const signals = await Promise.all([
    activeNudges(ctx.db, [teamId]),
    openSubmissionTeams(ctx.db, [teamId]),
    githubLastActiveOn(ctx.db, teamId),
  ])
    .then(([nudges, open, githubLast]) =>
      mergeLive(computeSignals({ ...data, githubLastActiveOn: githubLast }, now, open.has(teamId), GATE_DAYS, meetingRequestedAt(nudges)), nudges, now),
    )
    .catch((e) => {
      console.error("signals failed:", e instanceof Error ? e.message : e);
      return [];
    });
  const home = (
    <HomeView
      benchmarks={benchmarks}
      snapshot={deriveSnapshot(data)}
      teamName={data.team.name}
      openExperiments={[...data.experiments]
        .reverse()
        .map((e) => ({ id: e.id, hypothesis: e.hypothesis, status: e.status }))}
    />
  );
  // The chat box is hidden unless INTAKE_CHAT_MODE is on.
  const chat = chatModeOrOff() !== "off" ? <ChatBox /> : null;
  // GitHub weekly numbers, only while GitHub is connected. Optional: a failure must not take home down.
  const githubWeeks = await githubWeeksForFounder(ctx, teamId, now).catch((e) => {
    console.error("github counts failed:", e instanceof Error ? e.message : e);
    return null;
  });
  const github = githubWeeks ? <GithubWeekly weeks={githubWeeks} audience="founder" /> : null;
  if (signals.length === 0 && !chat && !github) return home;
  // HomeView is shared with the staff founder page, so the notice and the chat box sit outside it.
  return (
    <>
      {signals.length > 0 && (
        <p className="card" role="status">
          <Link href="/gate">{homeNotice(signals)}</Link>
        </p>
      )}
      {chat}
      {github}
      {home}
    </>
  );
}
