import Link from "next/link";
import type { ReactNode } from "react";
import { BenchmarkBar } from "@/components/charts/BenchmarkBar";
import { Funnel } from "@/components/charts/Funnel";
import { Pace } from "@/components/charts/Pace";
import { TierProgress } from "@/components/charts/TierProgress";
import type { Benchmarks } from "@/lib/benchmarks/compute";
import type { Snapshot } from "@/lib/home/snapshot";
import { DecisionBox, type DecisionExperiment } from "./DecisionBox";

const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Props only: no data fetching, no agents. The page and the advisor slot fill it in. */
export function HomeView({
  snapshot,
  teamName,
  openExperiments,
  advisorSlot,
  readOnly = false,
  benchmarks,
}: {
  snapshot: Snapshot;
  teamName: string;
  /** Experiments the founder can record a decision about (status shown in the picker). */
  openExperiments: DecisionExperiment[];
  advisorSlot: ReactNode;
  /** Staff view: no decision box. */
  readOnly?: boolean;
  /** Cohort medians of the other teams. Absent = section hidden. */
  benchmarks?: Benchmarks;
}) {
  return (
    <main>
      <h1>{teamName}</h1>

      <section>
        <h2>Where you are</h2>
        <div className="grid2">
          <div className="card">
            <p className="muted">Experiments finished</p>
            <p><strong>{snapshot.experimentsRun}</strong></p>
          </div>
          <div className="card">
            <p className="muted">Spent so far</p>
            <p><strong>{dollars(snapshot.spendCents)}</strong></p>
          </div>
        </div>
        <h3>Funnel, latest period</h3>
        <Funnel data={snapshot.funnel} />
        <h3>Interview pace</h3>
        <Pace data={snapshot.interviewsPerWeek} />
        <h3>Toward your next tier</h3>
        <TierProgress items={snapshot.tierProgress} />
        {!readOnly && (
          <p>
            <Link href="/access">Who has looked at your data</Link>
          </p>
        )}
      </section>

      {benchmarks?.available && (
        <section>
          <h2>How you compare</h2>
          <p className="muted">Medians of the other teams in the cohort. No names, no ranking.</p>
          <BenchmarkBar benchmarks={benchmarks} />
        </section>
      )}

      <section>
        <h2>Advisor notes</h2>
        {advisorSlot ?? (
          <p className="muted">Advisor notes will show up here after you log data.</p>
        )}
      </section>

      {!readOnly && (
        <p>
          <Link href="/prep">Get ready for your sprint circle</Link>
        </p>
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
    </main>
  );
}
