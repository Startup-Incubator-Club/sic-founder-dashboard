import Link from "next/link";
import { agreementSummary, comparison } from "@/lib/agents/comparison";
import { auditRead } from "@/lib/data/teamData";
import { requireStaffCtx } from "../guard";

export const dynamic = "force-dynamic";

const LABEL: Record<string, string> = { pass: "Pass", sprint_again: "Sprint again", none: "no verdict" };

export default async function ComparePage() {
  const ctx = await requireStaffCtx();
  const rows = await comparison(ctx);
  // Listing a team's outcomes is a read of that team: log it once per team.
  for (const teamId of new Set(rows.map((r) => r.teamId))) await auditRead(ctx, teamId, "comparison");
  const sum = agreementSummary(rows);

  return (
    <main>
      <h1>Human vs shadow agent</h1>
      <p className="muted">
        The shadow agent scores each submission&apos;s frozen evidence on its own. Its verdict stays sealed until the
        committee has decided, and it decides nothing.
      </p>
      {rows.length === 0 ? (
        <p className="muted">No decided gates yet. Verdicts appear here once the committee decides.</p>
      ) : (
        <>
          <p>
            Agreement:{" "}
            {sum.pct === null ? "n/a (no verdicts yet)" : `${sum.agree} of ${sum.withVerdict} (${sum.pct}%)`}
          </p>
          {sum.missing > 0 && <p className="muted">{sum.missing} decided without a verdict, not counted above.</p>}
          {rows.map((r) => (
            <article key={r.submissionId} className="card">
              <p>
                <Link href={`/staff/founder/${r.teamId}`}><strong>{r.teamName}</strong></Link> Tier {r.tier} <span className="muted">decided {r.decidedAt.slice(0, 10)}</span>
              </p>
              <p>
                Committee: {LABEL[r.human] ?? r.human}. Shadow agent: {LABEL[r.shadow] ?? r.shadow}.{" "}
                {r.shadow === "none" ? "Not compared." : r.agree ? "They agree." : "They differ."}
              </p>
              <p className="muted">
                Earlier advice followed:{" "}
                {r.adviceFollowedRate === null ? "no earlier decisions with advice" : `${Math.round(r.adviceFollowedRate * 100)}%`}
              </p>
            </article>
          ))}
        </>
      )}
    </main>
  );
}
