import type { NudgeRow } from "@/lib/data/types";
import type { Signal } from "@/lib/signals/compute";
import { FOUNDER_TEXT, SIGNALS_UNAVAILABLE, STATE_TEXT } from "@/lib/signals/labels";
import type { LiveSignal } from "@/lib/signals/nudges";

function founderText(s: Signal): string {
  switch (s.trigger) {
    case "checklist_complete":
      return FOUNDER_TEXT.checklist_complete(s.facts);
    case "stalled":
      return FOUNDER_TEXT.stalled(s.facts);
    case "gate_soon":
      return FOUNDER_TEXT.gate_soon(s.facts);
    case "meeting_requested":
      return FOUNDER_TEXT.meeting_requested(s.facts);
  }
}

function stateText(n: NudgeRow | null): string {
  if (!n) return STATE_TEXT.live();
  switch (n.state) {
    case "acknowledged":
      return STATE_TEXT.acknowledged(n.acted_at);
    case "snoozed":
      return STATE_TEXT.snoozed(n.snoozed_until);
    case "booked":
      return STATE_TEXT.booked();
    default:
      return STATE_TEXT.open();
  }
}

/**
 * "What SIC sees about your team": the same live signals and numbers staff see.
 * `unavailable`: the nudge reads failed, so the list is not shown rather than shown wrong.
 */
export function FounderSignals({ live, unavailable = false }: { live: LiveSignal[]; unavailable?: boolean }) {
  return (
    <section>
      <h2>What SIC sees about your team</h2>
      {unavailable ? (
        <p className="muted">{SIGNALS_UNAVAILABLE}</p>
      ) : live.length === 0 ? (
        <p className="muted">{STATE_TEXT.none()}</p>
      ) : (
        <ul>
          {live.map(({ signal, nudge }) => (
            <li key={signal.trigger}>
              {founderText(signal)} <span className="muted">({stateText(nudge)})</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
