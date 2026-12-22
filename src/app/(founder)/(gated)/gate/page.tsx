import { redirect } from "next/navigation";
import { TierProgress } from "@/components/charts/TierProgress";
import { getTeamData } from "@/lib/data/teamData";
import { checklist } from "@/lib/gates/checklist";
import { gateDayLabel, laDate } from "@/lib/gates/gateDay";
import { latestSubmission, type SubmissionStatus } from "@/lib/gates/submit";
import type { Tier } from "@/lib/gates/tiers";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../../team";
import { LlcForm, ShowcaseNotesForm } from "./AttestForms";
import { SubmitGateForm } from "./SubmitGateForm";

export const dynamic = "force-dynamic";
// The submit action runs here; the submit plus the 180 s shadow in after() must fit.
export const maxDuration = 300;

function Status({ sub }: { sub: SubmissionStatus }) {
  if (!sub.decision) {
    return (
      <div className="card">
        <p>
          <strong>Tier {sub.tier}: waiting for the committee.</strong>
        </p>
        <p className="muted">
          Submitted {laDate(sub.createdAt)}. The committee reviews the snapshot taken then, so
          anything you log from here on counts toward your next step, not this review.
        </p>
      </div>
    );
  }
  const passed = sub.decision.result === "pass";
  return (
    <div className="card">
      <p>
        <strong>
          Tier {sub.tier}: {passed ? "passed" : "sprint again"}
        </strong>{" "}
        <span className="muted">({laDate(sub.decision.decidedAt)})</span>
      </p>
      {!passed && (
        <p className="muted">
          Not a rejection: the committee wants another sprint of evidence. Submit again when the
          checklist is complete.
        </p>
      )}
      {sub.votes.length > 0 && (
        <>
          <p className="muted">What the committee said:</p>
          <ul>
            {sub.votes.map((v, i) => (
              <li key={i}>
                <strong>{v.value === "pass" ? "Pass" : "Sprint again"}</strong>: {v.reasons}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export default async function GatePage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/login");

  const [data, latest] = await Promise.all([
    getTeamData(ctx, teamId),
    latestSubmission(ctx, teamId),
  ]);

  if (data.team.tier >= 5) {
    return (
      <main>
        <h1>Gates</h1>
        <p>You have cleared every tier.</p>
        {latest && <Status sub={latest} />}
      </main>
    );
  }

  const next = (data.team.tier + 1) as Tier;
  const list = checklist(next, data);
  const day = gateDayLabel(next);
  const waiting = latest !== null && latest.tier === next && latest.decision === null;

  return (
    <main>
      <h1>Tier {next} gate</h1>
      <p className="muted">
        {day ? <>Gate day: <strong>{day}</strong> (Pacific time). </> : null}
        You do not have to wait for it: you can ask for an early review as soon as the checklist
        is complete.
      </p>

      {latest && <Status sub={latest} />}

      <section>
        <h2>Checklist</h2>
        <TierProgress items={list.items} />
      </section>

      {next === 2 && (
        <section>
          <h2>Your LLC</h2>
          <p className="muted">You confirm this yourself; the committee sees your answer with your evidence.</p>
          <LlcForm formed={data.team.llc_formed} />
        </section>
      )}
      {next === 5 && (
        <section>
          <h2>Showcase notes</h2>
          <ShowcaseNotesForm notes={data.team.showcase_notes ?? ""} />
        </section>
      )}

      {!waiting && (
        <section>
          <h2>Ask for review</h2>
          <p className="muted">
            Submitting freezes a copy of everything you have logged. The committee reviews that
            copy.
          </p>
          <SubmitGateForm tier={next} complete={list.complete} />
        </section>
      )}
    </main>
  );
}
