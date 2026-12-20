// Meeting signals are arithmetic over counts and dates (design D6), never model output.
// Pure: no database, no network, and nothing from @/lib/agents. A test follows every
// import from here, transitively, and fails if one reaches the database or agent code.
import { daysUntilPacific } from "@/lib/dates";
import type { NudgeTrigger } from "@/lib/data/types";
import { checklist } from "@/lib/gates/checklist";
import { GATE_DAYS, type Tier } from "@/lib/gates/tiers";
import { GITHUB_COUNTS_AS_ACTIVITY, daysSinceNewest, newestActivity, riskOf, type RiskInput } from "@/lib/staff/risk";
import { STAFF_REASON } from "./labels";

/** A gate day this many Pacific days away or fewer, with items missing, is a signal. */
export const GATE_SOON_DAYS = 14;

const DAY = 86_400_000;

export type Trigger = NudgeTrigger;

export type Signal =
  | { trigger: "checklist_complete"; facts: { tier: number; met: number; total: number; days_to_gate: number | null } }
  // github: 1 when the founder's shared GitHub activity counted towards the date (wording only).
  | { trigger: "stalled"; facts: { days_since_last_entry: number; github?: number } }
  | { trigger: "gate_soon"; facts: { tier: number; days_to_gate: number; missing: number; total: number } }
  | { trigger: "meeting_requested"; facts: { days_since_asked: number } };

/** Display order everywhere: the same on /staff, /gate and in the digest. */
export const TRIGGER_ORDER: Trigger[] = ["meeting_requested", "checklist_complete", "gate_soon", "stalled"];

/**
 * Every signal for one team right now.
 *
 * @param openSubmission an undecided gate_submissions row exists for this team
 * @param meetingRequestedAt created_at of the team's active meeting_requested nudge, if any
 */
export function computeSignals(
  data: RiskInput,
  now: Date,
  openSubmission: boolean,
  gateDays: Record<2 | 3 | 4, string> = GATE_DAYS,
  meetingRequestedAt: string | null = null,
): Signal[] {
  const out: Signal[] = [];

  if (meetingRequestedAt !== null) {
    const asked = Date.parse(meetingRequestedAt);
    const days = Number.isNaN(asked) ? 0 : Math.max(0, Math.floor((now.getTime() - asked) / DAY));
    out.push({ trigger: "meeting_requested", facts: { days_since_asked: days } });
  }

  const next = data.team.tier + 1;
  if (next >= 2 && next <= 5) {
    const list = checklist(next as Tier, data);
    const met = list.items.filter((i) => i.met).length;
    const total = list.items.length;
    const gateDay = next === 5 ? null : gateDays[next as 2 | 3 | 4];
    const daysToGate = gateDay ? daysUntilPacific(gateDay, now) : null;
    if (list.complete) {
      if (!openSubmission) {
        out.push({ trigger: "checklist_complete", facts: { tier: next, met, total, days_to_gate: daysToGate } });
      }
    } else if (daysToGate !== null && daysToGate >= 0 && daysToGate <= GATE_SOON_DAYS) {
      out.push({
        trigger: "gate_soon",
        facts: { tier: next, days_to_gate: daysToGate, missing: total - met, total },
      });
    }
  }

  if (riskOf(data, now) === "stalled") {
    const newest = newestActivity(data);
    if (newest !== null) {
      out.push({
        trigger: "stalled",
        facts: {
          days_since_last_entry: daysSinceNewest(newest, now),
          ...(GITHUB_COUNTS_AS_ACTIVITY && data.githubLastActiveOn ? { github: 1 } : {}),
        },
      });
    }
  }

  return out.sort((a, b) => TRIGGER_ORDER.indexOf(a.trigger) - TRIGGER_ORDER.indexOf(b.trigger));
}

/** The reason as numbers, for staff: "16 days since last entry". */
export function reasonText(signal: Signal): string {
  switch (signal.trigger) {
    case "checklist_complete":
      return STAFF_REASON.checklist_complete(signal.facts);
    case "stalled":
      return STAFF_REASON.stalled(signal.facts);
    case "gate_soon":
      return STAFF_REASON.gate_soon(signal.facts);
    case "meeting_requested":
      return STAFF_REASON.meeting_requested(signal.facts);
  }
}
