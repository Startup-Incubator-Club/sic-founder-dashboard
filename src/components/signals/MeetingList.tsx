import Link from "next/link";
import type { NudgeRow } from "@/lib/data/types";
import type { BookingMode } from "@/lib/signals/booking";
import { reasonText } from "@/lib/signals/compute";
import { STAFF_STATE_TEXT, TRIGGER_LABEL } from "@/lib/signals/labels";
import { mergeLive, type LiveSignal, type NudgeAction } from "@/lib/signals/nudges";
import type { CohortRow } from "@/lib/staff/cohort";
import { NudgeActionForm } from "./NudgeActionForm";

type Item = { teamId: string; name: string; live: LiveSignal };

function actionsFor(n: NudgeRow, mode: BookingMode): NudgeAction[] {
  const out: NudgeAction[] = [];
  if (n.state !== "acknowledged") out.push("acknowledge");
  if (n.state !== "snoozed") out.push("snooze");
  if (n.state !== "booked") out.push("booked");
  if (mode === "staff" && n.trigger === "checklist_complete" && !n.booking_released_at) out.push("release_booking");
  return out;
}

function stateLine(n: NudgeRow | null): string {
  if (!n) return STAFF_STATE_TEXT.live();
  switch (n.state) {
    case "snoozed":
      return STAFF_STATE_TEXT.snoozed(n.snoozed_until);
    case "acknowledged":
      return STAFF_STATE_TEXT.acknowledged(n.acted_at);
    case "booked":
      return STAFF_STATE_TEXT.booked();
    default:
      return STAFF_STATE_TEXT.open();
  }
}

function NudgeCard({ item, mode }: { item: Item; mode: BookingMode }) {
  const { signal, nudge } = item.live;
  return (
    <article className="card">
      <p>
        <Link href={`/staff/founder/${item.teamId}`}>
          <strong>{item.name}</strong>
        </Link>
        : {TRIGGER_LABEL[signal.trigger]}
      </p>
      <p>{reasonText(signal)}</p>
      <p className="muted">
        {stateLine(nudge)}
        {nudge?.booking_released_at ? ". Booking link released." : ""}
      </p>
      {nudge && <NudgeActionForm nudgeId={nudge.id} actions={actionsFor(nudge, mode)} />}
    </article>
  );
}

/**
 * "Needs a meeting" on /staff (staff and keshif only). Built from cohortRows(), whose
 * every team read is already audited as cohort_summary. Live signals decide what shows:
 * a nudge whose condition has cleared is hidden until the cron resolves it.
 */
export function MeetingList({ rows, mode }: { rows: CohortRow[]; mode: BookingMode }) {
  const items: Item[] = rows.flatMap((r) =>
    mergeLive(r.signals, r.nudges).map((live) => ({ teamId: r.teamId, name: r.name, live })),
  );
  const open = items.filter((i) => !i.live.nudge || i.live.nudge.state === "open");
  const handled = items.filter((i) => i.live.nudge?.state === "acknowledged" || i.live.nudge?.state === "booked");
  const snoozed = items.filter((i) => i.live.nudge?.state === "snoozed");
  const key = (i: Item) => `${i.teamId}:${i.live.signal.trigger}`;

  return (
    <section>
      <h2>Needs a meeting</h2>
      <p className="muted">
        Worked out from counts and dates each morning at 6 AM. The founders see the same list on their Gate
        page.
      </p>
      {open.length === 0 && <p className="muted">No team is on the list right now.</p>}
      <div className="cards">
        {open.map((i) => (
          <NudgeCard key={key(i)} item={i} mode={mode} />
        ))}
      </div>
      {handled.length > 0 && (
        <details>
          <summary>Handled ({handled.length})</summary>
          {handled.map((i) => (
            <NudgeCard key={key(i)} item={i} mode={mode} />
          ))}
        </details>
      )}
      {snoozed.length > 0 && (
        <details>
          <summary>Snoozed ({snoozed.length})</summary>
          {snoozed.map((i) => (
            <NudgeCard key={key(i)} item={i} mode={mode} />
          ))}
        </details>
      )}
    </section>
  );
}
