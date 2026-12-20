import Link from "next/link";
import { notFound } from "next/navigation";
import { TierProgress } from "@/components/charts/TierProgress";
import { AdvisorCards, type AdvisorCardView } from "@/components/home/AdvisorCards";
import { HomeView } from "@/components/home/HomeView";
import { AccessLogList } from "@/components/staff/AccessLogList";
import { EvidenceOrigin } from "@/components/staff/EvidenceOrigin";
import { GithubWeekly } from "@/components/github/GithubWeekly";
import { teamAccessLog } from "@/lib/data/accessLog";
import { githubWeeksForStaff } from "@/lib/data/github";
import { getTeamData } from "@/lib/data/teamData";
import { checklist } from "@/lib/gates/checklist";
import { gateDayLabel, laDate } from "@/lib/gates/gateDay";
import { latestSubmission } from "@/lib/gates/submit";
import type { Tier } from "@/lib/gates/tiers";
import { citeLabel, newestBatch } from "@/lib/home/advisorCards";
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

  const [data, latest, access, saved, githubWeeks] = await Promise.all([
    getTeamData(ctx, teamId),
    latestSubmission(ctx, teamId),
    teamAccessLog(ctx, teamId),
    ctx.db
      .from("advisor_cards")
      .select("id, batch_id, agent, claim, reasoning, confidence, cites, created_at")
      .eq("team_id", teamId)
      .order("created_at", { ascending: false })
      .limit(50),
    // Only when the founders share them; audited as github_counts (rule 7). Never for reviewers.
    githubWeeksForStaff(ctx, teamId),
  ]);
  const cards: AdvisorCardView[] = newestBatch(saved.data ?? []).map((c) => ({
    id: c.id,
    agent: c.agent,
    claim: c.claim,
    reasoning: c.reasoning,
    confidence: c.confidence,
    cites: ((c.cites ?? []) as { table: string; id: string }[]).map((x) => citeLabel(x, data)),
  }));

  const next = data.team.tier + 1;
  const list = next <= 5 ? checklist(next as Tier, data) : null;
  const day = next <= 5 ? gateDayLabel(next as Tier) : null;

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
        advisorSlot={cards.length > 0 ? <AdvisorCards cards={cards} /> : null}
      />
      {githubWeeks && <GithubWeekly weeks={githubWeeks} audience="staff" />}
      <div>
        <section>
          <h2>{list ? `Tier ${next} checklist` : "Every tier cleared"}</h2>
          {list && (
            <>
              {day && <p className="muted">Gate day: {day} (Pacific time).</p>}
              <TierProgress items={list.items} />
            </>
          )}
        </section>

        <section>
          <h2>Where the evidence came from</h2>
          <EvidenceOrigin data={data} />
        </section>

        <section>
          <h2>Latest gate submission</h2>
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
