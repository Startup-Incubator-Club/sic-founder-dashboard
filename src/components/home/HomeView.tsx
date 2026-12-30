import Link from "next/link";
import { BenchmarkBar } from "@/components/charts/BenchmarkBar";
import { Funnel } from "@/components/charts/Funnel";
import { Pace } from "@/components/charts/Pace";
import { TierProgress } from "@/components/charts/TierProgress";
import type { Benchmarks } from "@/lib/benchmarks/compute";
import type { NextGate } from "@/lib/gates/gateDay";
import type { Snapshot } from "@/lib/home/snapshot";
import { DecisionBox, type DecisionExperiment } from "./DecisionBox";

const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

const awayText = (days: number) =>
  days < 0 ? "." : days === 0 ? ", today." : days === 1 ? ", tomorrow." : `, ${days} days away.`;

/** Props only: no data fetching. */
export function HomeView({
  snapshot,
  teamName,
  openExperiments,
  readOnly = false,
  benchmarks,
  nextGate,
}: {
  snapshot: Snapshot;
  teamName: string;
  /** Experiments the founder can record a decision about (status shown in the picker). */
  openExperiments: DecisionExperiment[];
  /** Staff view: no decision box. */
  readOnly?: boolean;
  /** Cohort medians of the other teams. Absent = section hidden. */
  benchmarks?: Benchmarks;
  /** The next gate, for the line above the progress tubes. Absent = no line. */
  nextGate?: NextGate;
}) {
  const interviews = snapshot.interviewsPerWeek.reduce((n, w) => n + w.count, 0);
  return (
    <main className="home">
      <h1>{teamName}</h1>

      <section>
        <h2>{readOnly ? "Toward the next tier" : "Toward your next tier"}</h2>
        {nextGate && (
          <p className="muted">
            Tier {nextGate.tier} gate: {nextGate.day}{awayText(nextGate.daysAway)}
          </p>
        )}
        <TierProgress items={snapshot.tierProgress} />
      </section>

      <dl className="facts">
        <div>
          <dt>Interviews logged</dt>
          <dd>{interviews}</dd>
        </div>
        <div>
          <dt>Experiments finished</dt>
          <dd>{snapshot.experimentsRun}</dd>
        </div>
        <div>
          <dt>Spent so far</dt>
          <dd>{dollars(snapshot.spendCents)}</dd>
        </div>
      </dl>

      <div className="pair">
        <section>
          <h2>Funnel, latest period</h2>
          <Funnel data={snapshot.funnel} />
        </section>
        <section>
          <h2>Interview pace</h2>
          <Pace data={snapshot.interviewsPerWeek} />
        </section>
      </div>

      {(benchmarks?.available || !readOnly) && (
        <div className="pair">
          {benchmarks?.available && (
            <section>
              <h2>How you compare</h2>
              <p className="muted">Medians of the other teams in the cohort. No names, no ranking.</p>
              <BenchmarkBar benchmarks={benchmarks} />
            </section>
          )}
          {!readOnly && (
            <section>
              <h2>Your decision</h2>
              <p className="muted">
                Persist, pivot or stop. It is your call, and what you write here is what your next
                experiment starts from.
              </p>
              <DecisionBox experiments={openExperiments} />
            </section>
          )}
        </div>
      )}

      {!readOnly && (
        <p className="more-links">
          <Link href="/prep">Get ready for your sprint circle</Link>
          <Link href="/access">Who has looked at your data</Link>
        </p>
      )}
    </main>
  );
}
