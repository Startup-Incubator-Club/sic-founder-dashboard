import type { ReactNode } from "react";
import { Funnel } from "@/components/charts/Funnel";
import { Pace } from "@/components/charts/Pace";
import { TierProgress } from "@/components/charts/TierProgress";
import type { TeamData } from "@/lib/data/types";
import type { ChecklistItem } from "@/lib/gates/checklist";
import { laDate } from "@/lib/gates/gateDay";
import { STANDING_QUESTIONS } from "@/lib/gates/questions";
import { deriveSnapshot } from "@/lib/home/snapshot";
import { EvidenceOrigin } from "./EvidenceOrigin";
import { SpendTable } from "./SpendTable";

/** Props only. `data` is the frozen snapshot, never live data. */
export function ReviewView({
  teamName,
  tier,
  submittedAt,
  data,
  rubric,
  decision,
  voteSlot,
  recomputeSlot,
}: {
  teamName: string;
  tier: number;
  submittedAt: string;
  data: TeamData;
  rubric: ChecklistItem[];
  decision: { result: "pass" | "sprint_again"; decidedAt: string } | null;
  voteSlot: ReactNode;
  recomputeSlot: ReactNode;
}) {
  const snap = deriveSnapshot(data);
  return (
    <main>
      <h1>
        {teamName}: Tier {tier} review
      </h1>
      <p className="muted">
        Evidence frozen when the founder submitted, {laDate(submittedAt)}. Nothing they log later
        appears here.
      </p>

      {decision && (
        <div className="card">
          <p>
            <strong>Result: {decision.result === "pass" ? "pass" : "sprint again"}</strong>{" "}
            <span className="muted">(decided {laDate(decision.decidedAt)})</span>
          </p>
        </div>
      )}

      <section>
        <h2>Rubric inputs</h2>
        <ul>
          {rubric.map((i) => (
            <li key={i.key}>
              {i.met ? "Met" : "Not met"}: {i.label} ({Math.min(i.have, i.need)} of {i.need})
            </li>
          ))}
        </ul>
        <TierProgress items={rubric} />
      </section>

      <section>
        <h2>Evidence</h2>
        <div className="grid2">
          <div className="card">
            <p className="muted">Interviews</p>
            <p><strong>{data.interviews.length}</strong></p>
          </div>
          <div className="card">
            <p className="muted">Experiments finished</p>
            <p><strong>{snap.experimentsRun}</strong></p>
          </div>
        </div>
        <h3>Where the evidence came from</h3>
        <EvidenceOrigin data={data} />
        <h3>Funnel, latest period</h3>
        <Funnel data={snap.funnel} />
        <h3>Interview pace</h3>
        <Pace data={snap.interviewsPerWeek} />
      </section>

      <section>
        <h2>Spend versus outcome</h2>
        <SpendTable spend={data.spend} />
      </section>

      <section>
        <h2>Standing questions</h2>
        <ol>
          {STANDING_QUESTIONS.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ol>
      </section>

      <section>
        <h2>Decisions</h2>
        {data.decisions.length === 0 ? (
          <p className="muted">No decisions logged yet.</p>
        ) : (
          <ul>
            {data.decisions.map((d) => (
              <li key={d.id}>
                {d.outcome}: {d.reason ?? "no reason given"}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2>Your vote</h2>
        {voteSlot}
        {recomputeSlot}
      </section>
    </main>
  );
}
