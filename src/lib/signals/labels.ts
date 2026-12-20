// The only source of wording for meeting signals: the staff list, the founder's Gate page,
// the founder home notice and the digest email all read from here.
//
// Rule: computed states say "checklist complete" and "eligible for review". The words
// "ready", "passed" and "cleared" never appear here (a test scans this file's maps).
import type { NudgeState, NudgeTrigger } from "@/lib/data/types";
import type { Signal } from "./compute";

type Facts<T extends NudgeTrigger> = Extract<Signal, { trigger: T }>["facts"];

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const gateIn = (n: number) => (n === 0 ? "gate today" : `gate in ${days(n)}`);

/** Short trigger label: the staff list and the digest email. */
export const TRIGGER_LABEL: Record<NudgeTrigger, string> = {
  checklist_complete: "checklist complete",
  stalled: "stalled",
  gate_soon: "gate day soon, items missing",
  meeting_requested: "asked for a meeting",
};

/** The reason as numbers, for staff. Never in the digest. */
export const STAFF_REASON: { [T in NudgeTrigger]: (f: Facts<T>) => string } = {
  checklist_complete: (f) =>
    `Tier ${f.tier} checklist: ${f.met} of ${f.total} items met` +
    (f.days_to_gate !== null && f.days_to_gate >= 0 ? `, ${gateIn(f.days_to_gate)}` : ""),
  stalled: (f) => `${days(f.days_since_last_entry)} since last entry`,
  gate_soon: (f) => `${gateIn(f.days_to_gate)}, ${f.missing} of ${f.total} items missing`,
  meeting_requested: (f) => (f.days_since_asked === 0 ? "asked today" : `asked ${days(f.days_since_asked)} ago`),
};

/** The same signal and the same numbers, worded for the founder on /gate. */
export const FOUNDER_TEXT: { [T in NudgeTrigger]: (f: Facts<T>) => string } = {
  checklist_complete: (f) =>
    `Tier ${f.tier} checklist complete (${f.met} of ${f.total}). SIC is told you are eligible for review.`,
  stalled: (f) => `${days(f.days_since_last_entry)} since your last entry. SIC is told after 14.`,
  gate_soon: (f) => {
    const g = f.days_to_gate === 0 ? "Gate day is today" : `Gate day in ${days(f.days_to_gate)}`;
    return `${g}, ${f.missing} of ${f.total} items missing.`;
  },
  meeting_requested: (f) =>
    f.days_since_asked === 0
      ? "You asked for a meeting today."
      : `You asked for a meeting ${days(f.days_since_asked)} ago.`,
};

const SHORT_DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
});

/** "Jan 3", Pacific. */
export function shortDate(iso: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : SHORT_DATE.format(new Date(t));
}

type StateKey = Exclude<NudgeState, "resolved"> | "live" | "none";

/**
 * What the founder sees next to each signal. `at` is acted_at for acknowledged and
 * snoozed_until for snoozed; the others ignore it.
 */
export const STATE_TEXT: Record<StateKey, (at?: string | null) => string> = {
  open: () => "On SIC's list today",
  acknowledged: (at) => `SIC staff saw this on ${shortDate(at ?? null)}`,
  snoozed: (at) => `SIC will look again on ${shortDate(at ?? null)}`,
  booked: () => "Meeting booked",
  live: () => "Goes on SIC's list at 6 AM",
  none: () => "SIC is not being told anything about your team right now.",
};

/** Staff-side state line. */
export const STAFF_STATE_TEXT: Record<Exclude<NudgeState, "resolved"> | "live", (at?: string | null) => string> = {
  open: () => "Open",
  acknowledged: (at) => `Acknowledged ${shortDate(at ?? null)}`,
  snoozed: (at) => `Snoozed until ${shortDate(at ?? null)}`,
  booked: () => "Booked",
  live: () => "New since this morning's 6 AM check",
};

export const ACTION_LABEL = {
  acknowledge: "Acknowledge",
  snooze: "Snooze 7 days",
  booked: "Booked",
  release_booking: "Release booking link",
} as const;

/** The founder's prompt on /gate. Exact text: do not reword without James. */
export const ELIGIBLE_TEXT = "Checklist complete. You are eligible for committee review. Submitting is your call.";

export const ASK_SENT = "Sent. SIC staff see it on their dashboard now and in the 6 AM email.";
export const ASK_ALREADY = "You asked in the last 24 hours. SIC staff already have it.";

/** One line above the founder home when at least one signal exists. */
export function homeNotice(triggers: NudgeTrigger[]): string {
  return `SIC has been told: ${triggers.map((t) => TRIGGER_LABEL[t]).join(", ")}. See Gate.`;
}
