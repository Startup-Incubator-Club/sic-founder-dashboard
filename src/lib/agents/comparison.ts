import type { Ctx } from "@/lib/data/ctx";

export type ComparisonRow = {
  submissionId: string;
  teamId: string;
  teamName: string;
  tier: number;
  decidedAt: string;
  human: string;
  /** The shadow verdict, or 'none' when the agent produced no verdict. */
  shadow: string;
  agree: boolean;
  /** Share of the team's earlier shown-advice decisions that followed it (1, 0.5, 0); null when there are none. */
  adviceFollowedRate: number | null;
};

const WEIGHT: Record<string, number> = { followed: 1, partly: 0.5, ignored: 0 };

/** Decided submissions visible to the caller (RLS). The shadow verdict is itself sealed until the decision. */
export async function comparison(ctx: Ctx): Promise<ComparisonRow[]> {
  const decs = await ctx.db
    .from("gate_decisions")
    .select("submission_id, result, decided_at, gate_submissions(team_id, tier, created_at)")
    .order("decided_at", { ascending: false });
  if (decs.error) throw new Error(`Could not read decisions: ${decs.error.message}`);
  type Dec = {
    submission_id: string;
    result: string;
    decided_at: string;
    gate_submissions: { team_id: string; tier: number; created_at: string } | { team_id: string; tier: number; created_at: string }[] | null;
  };
  const decisions = ((decs.data ?? []) as unknown as Dec[]).flatMap((d) => {
    const s = Array.isArray(d.gate_submissions) ? d.gate_submissions[0] : d.gate_submissions;
    // The showcase (tier 5) is diagnostic and has no shadow by design: it is not compared.
    return s && s.tier <= 4 ? [{ ...d, sub: s }] : [];
  });
  if (decisions.length === 0) return [];

  const [teams, verdicts, advice] = await Promise.all([
    ctx.db.from("teams").select("id, name"),
    ctx.db.from("shadow_verdicts").select("submission_id, verdict"),
    ctx.db.from("decisions").select("team_id, advice_followed, created_at").not("advice_followed", "is", null),
  ]);
  if (teams.error) throw new Error(`Could not read teams: ${teams.error.message}`);
  if (verdicts.error) throw new Error(`Could not read shadow verdicts: ${verdicts.error.message}`);
  if (advice.error) throw new Error(`Could not read decisions: ${advice.error.message}`);
  const nameOf = new Map((teams.data ?? []).map((t) => [t.id as string, t.name as string]));
  const verdictOf = new Map((verdicts.data ?? []).map((v) => [v.submission_id as string, v.verdict as string]));

  return decisions.map((d) => {
    const shadow = verdictOf.get(d.submission_id) ?? "none";
    const scores = (advice.data ?? [])
      .filter(
        (a) =>
          a.team_id === d.sub.team_id &&
          a.advice_followed !== "none_shown" &&
          new Date(a.created_at as string) < new Date(d.sub.created_at),
      )
      .map((a) => WEIGHT[a.advice_followed as string]);
    return {
      submissionId: d.submission_id,
      teamId: d.sub.team_id,
      teamName: nameOf.get(d.sub.team_id) ?? "Unknown team",
      tier: d.sub.tier,
      decidedAt: d.decided_at,
      human: d.result,
      shadow,
      agree: shadow !== "none" && shadow === d.result,
      adviceFollowedRate: scores.length === 0 ? null : scores.reduce((a, b) => a + b, 0) / scores.length,
    };
  });
}

export type AgreementSummary = {
  /** Rows that have a shadow verdict: the only ones agreement is measured over. */
  withVerdict: number;
  agree: number;
  /** Decided rows with no verdict (failed or timed-out shadow run). Left out of the agreement figure. */
  missing: number;
  /** Whole percent, or null when no row has a verdict. */
  pct: number | null;
};

export function agreementSummary(rows: Pick<ComparisonRow, "shadow" | "agree">[]): AgreementSummary {
  const scored = rows.filter((r) => r.shadow !== "none");
  const agree = scored.filter((r) => r.agree).length;
  return {
    withVerdict: scored.length,
    agree,
    missing: rows.length - scored.length,
    pct: scored.length === 0 ? null : Math.round((agree / scored.length) * 100),
  };
}
