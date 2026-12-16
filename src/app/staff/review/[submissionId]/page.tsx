import { notFound } from "next/navigation";
import type { AdvisorCardView } from "@/components/home/AdvisorCards";
import { ReviewView } from "@/components/staff/ReviewView";
import { auditRead } from "@/lib/data/teamData";
import type { TeamData } from "@/lib/data/types";
import { checklist } from "@/lib/gates/checklist";
import type { GateResult } from "@/lib/gates/submit";
import type { Tier } from "@/lib/gates/tiers";
import { citeLabel, newestBatch } from "@/lib/home/advisorCards";
import { requireStaffCtx, UUID } from "../../guard";
import { RecomputeForm, VoteForm } from "./VoteForm";

export const dynamic = "force-dynamic";

/** Reads only saved data: the frozen snapshot and the advisor cards already shown. No agent runs here. */
export default async function ReviewPage({ params }: { params: Promise<{ submissionId: string }> }) {
  const ctx = await requireStaffCtx();
  const { submissionId } = await params;
  if (!UUID.test(submissionId)) notFound();

  // RLS: a conflicted reviewer cannot see the team's submissions, so this is a miss for them.
  const sub = await ctx.db
    .from("gate_submissions")
    .select("id, team_id, tier, snapshot, created_at")
    .eq("id", submissionId)
    .maybeSingle();
  if (sub.error) throw new Error(`Could not read submission: ${sub.error.message}`);
  if (!sub.data) notFound();
  const teamId = sub.data.team_id as string;
  const tier = sub.data.tier as Tier;
  const frozen = sub.data.snapshot as TeamData;
  const submittedAt = sub.data.created_at as string;

  await auditRead(ctx, teamId, "gate_snapshot");

  const [dec, cards] = await Promise.all([
    ctx.db.from("gate_decisions").select("result, decided_at").eq("submission_id", submissionId).maybeSingle(),
    // What the founder could see when they submitted: the newest batch at or before that moment.
    ctx.db
      .from("advisor_cards")
      .select("id, batch_id, agent, claim, reasoning, confidence, cites, created_at")
      .eq("team_id", teamId)
      .lte("created_at", submittedAt)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);
  if (dec.error) throw new Error(`Could not read decision: ${dec.error.message}`);
  if (cards.error) throw new Error(`Could not read advisor cards: ${cards.error.message}`);

  const advisorCards: AdvisorCardView[] = newestBatch(cards.data ?? []).map((c) => ({
    id: c.id,
    agent: c.agent,
    claim: c.claim,
    reasoning: c.reasoning,
    confidence: c.confidence,
    cites: ((c.cites ?? []) as { table: string; id: string }[]).map((x) => citeLabel(x, frozen)),
  }));
  const decision = dec.data
    ? { result: dec.data.result as GateResult, decidedAt: dec.data.decided_at as string }
    : null;

  return (
    <ReviewView
      teamName={frozen.team.name}
      tier={tier}
      submittedAt={submittedAt}
      data={frozen}
      rubric={checklist(tier, frozen).items}
      advisorCards={advisorCards}
      decision={decision}
      voteSlot={
        decision ? (
          <p className="muted">Voting is closed: the result is in.</p>
        ) : (
          <VoteForm submissionId={submissionId} />
        )
      }
      recomputeSlot={ctx.role === "staff" ? <RecomputeForm submissionId={submissionId} /> : null}
    />
  );
}
