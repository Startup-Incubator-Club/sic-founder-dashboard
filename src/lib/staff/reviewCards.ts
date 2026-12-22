import type { AdvisorCardView } from "@/components/home/AdvisorCards";
import type { Ctx } from "@/lib/data/ctx";
import type { TeamData } from "@/lib/data/types";
import { citeLabel, newestBatch } from "@/lib/home/advisorCards";

/**
 * The advisor cards the founder saw when they submitted (newest batch at or before that moment).
 * Spec anti-goal 1: agent output must not influence the human decision before it is logged, so
 * until a gate_decisions row exists this returns nothing and does not even query the cards.
 */
export async function reviewAdvisorCards(
  ctx: Ctx,
  teamId: string,
  submittedAt: string,
  frozen: TeamData,
  decided: boolean,
): Promise<AdvisorCardView[]> {
  if (!decided) return [];
  const res = await ctx.db
    .from("advisor_cards")
    .select("id, batch_id, agent, claim, reasoning, confidence, cites, created_at")
    .eq("team_id", teamId)
    .lte("created_at", submittedAt)
    .order("created_at", { ascending: false })
    .limit(50);
  if (res.error) throw new Error(`Could not read advisor cards: ${res.error.message}`);
  return newestBatch(res.data ?? []).map((c) => ({
    id: c.id,
    agent: c.agent,
    claim: c.claim,
    reasoning: c.reasoning,
    confidence: c.confidence,
    cites: ((c.cites ?? []) as { table: string; id: string }[]).map((x) => citeLabel(x, frozen)),
  }));
}
