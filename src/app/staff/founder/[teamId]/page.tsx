import Link from "next/link";
import { notFound } from "next/navigation";
import { HomeView } from "@/components/home/HomeView";
import { AccessLogList } from "@/components/staff/AccessLogList";
import { GithubWeekly } from "@/components/github/GithubWeekly";
import { teamAccessLog } from "@/lib/data/accessLog";
import { githubWeeksForStaff } from "@/lib/data/github";
import { getTeamData } from "@/lib/data/teamData";
import { laDate, nextGate } from "@/lib/gates/gateDay";
import { latestSubmission } from "@/lib/gates/submit";
import { deriveSnapshot } from "@/lib/home/snapshot";
import { requireStaffCtx, UUID } from "../../guard";

export const dynamic = "force-dynamic";

export default async function FounderDetailPage({ params }: { params: Promise<{ teamId: string }> }) {
  const ctx = await requireStaffCtx();
  const { teamId } = await params;
  if (!UUID.test(teamId)) notFound();
  // RLS decides visibility (a conflicted reviewer gets no row). Nothing is audited for a miss.
  const visible = await ctx.db.from("teams").select("id").eq("id", teamId).maybeSingle();
  if (visible.error) throw new Error(`Could not read team: ${visible.error.message}`);
  if (!visible.data) notFound();

  const [data, latest, access, githubWeeks] = await Promise.all([
    getTeamData(ctx, teamId),
    latestSubmission(ctx, teamId),
    teamAccessLog(ctx, teamId),
    // Only when the founders share them; audited as github_counts (rule 7). Never for reviewers.
    githubWeeksForStaff(ctx, teamId),
  ]);

  return (
    <>
      <p>
        <Link href="/staff">Back to cohort</Link>
      </p>
      <HomeView
        readOnly
        snapshot={deriveSnapshot(data)}
        teamName={data.team.name}
        openExperiments={[]}
        nextGate={nextGate(data.team.tier)}
      />
      {githubWeeks && <GithubWeekly weeks={githubWeeks} audience="staff" />}
      <div className="pair below-home">
        <section>
          <h2>Latest gate submission</h2>
          {data.team.tier >= 5 && <p>Every tier cleared.</p>}
          {latest ? (
            <p>
              Tier {latest.tier}, submitted {laDate(latest.createdAt)}:{" "}
              {latest.decision
                ? latest.decision.result === "pass"
                  ? "passed"
                  : "sprint again"
                : "waiting for the committee"}
              .{" "}
              <Link href={`/staff/review/${latest.id}`}>Open the review room</Link>
            </p>
          ) : (
            <p className="muted">No submissions yet.</p>
          )}
        </section>

        <section>
          <h2>Who has looked at this team</h2>
          <AccessLogList entries={access} />
        </section>
      </div>
    </>
  );
}
