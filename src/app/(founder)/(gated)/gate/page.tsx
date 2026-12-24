import { redirect } from "next/navigation";
import { TierProgress } from "@/components/charts/TierProgress";
import { FounderSignals } from "@/components/signals/FounderSignals";
import { EvidenceOrigin } from "@/components/staff/EvidenceOrigin";
import { githubLastActiveOn } from "@/lib/data/github";
import { getTeamData } from "@/lib/data/teamData";
import type { NudgeRow } from "@/lib/data/types";
import { checklist } from "@/lib/gates/checklist";
import { gateDayLabel, laDate } from "@/lib/gates/gateDay";
import { latestSubmission, type SubmissionStatus } from "@/lib/gates/submit";
import { GATE_DAYS, type Tier } from "@/lib/gates/tiers";
import { bookingLink, bookingVisible, type BookingLink } from "@/lib/signals/booking";
import { computeSignals } from "@/lib/signals/compute";
import { ELIGIBLE_TEXT } from "@/lib/signals/labels";
import { activeNudges, meetingRequestedAt, mergeLive, openSubmissionTeams } from "@/lib/signals/nudges";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../../team";
import { AskMeetingForm } from "./AskMeetingForm";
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

/** The Keshif booking link: a plain new-tab link with no referrer. Personal data only for known hosts. */
function BookingButton({ link }: { link: BookingLink }) {
  const host = new URL(link.href).hostname;
  return (
    <>
      <p>
        <a className="button" href={link.href} target="_blank" rel="noopener noreferrer">
          Book time with the Keshif partner
        </a>
      </p>
      <p className="muted">
        Opens {host}
        {link.prefilled ? " with your name and email filled in." : "."}
      </p>
    </>
  );
}

export default async function GatePage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/login");

  // The signal reads are optional: a failure there must never take down the checklist or
  // gate submission, so they are guarded on their own and fall back to "nothing known".
  let signalsFailed = false;
  const signalReads = Promise.all([activeNudges(ctx.db, [teamId]), openSubmissionTeams(ctx.db, [teamId])]).catch(
    (e): [NudgeRow[], Set<string>] => {
      console.error("signals failed:", e instanceof Error ? e.message : e);
      signalsFailed = true;
      return [[], new Set()];
    },
  );
  const [data, latest, [nudges, openTeams], profile, githubLast] = await Promise.all([
    getTeamData(ctx, teamId),
    latestSubmission(ctx, teamId),
    signalReads,
    ctx.db.from("profiles").select("name, email").eq("id", ctx.userId).maybeSingle(),
    githubLastActiveOn(ctx.db, teamId).catch(() => null),
  ]);
  if (profile.error) console.error("gate: could not read profile:", profile.error.message);
  const now = new Date();
  // While a submission is waiting the page already hides the prompt (latest, below), so a
  // failed openSubmissionTeams read cannot show the booking link during a review.
  const open = openTeams.has(teamId);
  // The same arithmetic staff see on /staff, on the same live data.
  const live = mergeLive(computeSignals({ ...data, githubLastActiveOn: githubLast }, now, open, GATE_DAYS, meetingRequestedAt(nudges)), nudges, now);

  if (data.team.tier >= 5) {
    return (
      <main>
        <h1>Gates</h1>
        <p>You have cleared every tier.</p>
        {latest && <Status sub={latest} />}
        <FounderSignals live={live} unavailable={signalsFailed} />
        <section>
          <h2>Talk to SIC</h2>
          <AskMeetingForm />
        </section>
      </main>
    );
  }

  const next = (data.team.tier + 1) as Tier;
  const list = checklist(next, data);
  const day = gateDayLabel(next);
  const waiting = latest !== null && latest.tier === next && latest.decision === null;
  const eligible = list.complete && !waiting;
  const released =
    nudges.find((n) => n.trigger === "checklist_complete")?.booking_released_at ?? null;
  const link =
    eligible &&
    bookingVisible({
      mode: process.env.KESHIF_BOOKING_RELEASE,
      complete: list.complete,
      open,
      booking_released_at: released,
    })
      ? bookingLink(process.env.KESHIF_BOOKING_URL, {
          name: (profile.data?.name as string | undefined) ?? "",
          email: (profile.data?.email as string | undefined) ?? "",
        })
      : null;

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

      <section>
        <h2>Where your evidence came from</h2>
        <p className="muted">The committee and SIC staff see these same labels next to your entries.</p>
        <EvidenceOrigin data={data} />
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

      {eligible ? (
        <div className="card gate-eligible">
          <p>
            <strong>{ELIGIBLE_TEXT}</strong>
          </p>
          {link && <BookingButton link={link} />}
          <AskMeetingForm />
        </div>
      ) : (
        <section>
          <h2>Talk to SIC</h2>
          <p className="muted">Stuck, or want a second opinion? SIC staff see your request on their dashboard right away.</p>
          <AskMeetingForm />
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

      <FounderSignals live={live} unavailable={signalsFailed} />
    </main>
  );
}
