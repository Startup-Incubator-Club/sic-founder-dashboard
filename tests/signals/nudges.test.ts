import { describe, expect, it } from "vitest";
import type { NudgeRow } from "@/lib/data/types";
import type { Signal } from "@/lib/signals/compute";
import { homeNotice, STATE_TEXT } from "@/lib/signals/labels";
import { mergeLive } from "@/lib/signals/nudges";

const BANNED = /\b(ready|passed|cleared)\b/i;

const row = (trigger: NudgeRow["trigger"], over: Partial<NudgeRow> = {}): NudgeRow => ({
  id: `n-${trigger}`,
  team_id: "t1",
  trigger,
  state: "open",
  facts: {},
  snoozed_until: null,
  booking_released_at: null,
  requested_by: null,
  acted_by: null,
  acted_at: null,
  created_at: "2027-02-01T14:00:00Z",
  updated_at: "2027-02-01T14:00:00Z",
  resolved_at: null,
  resolved_reason: null,
  ...over,
});

const stalled: Signal = { trigger: "stalled", facts: { days_since_last_entry: 20 } };
const asked: Signal = { trigger: "meeting_requested", facts: { days_since_asked: 1 } };

describe("mergeLive", () => {
  it("a snooze that has run out shows as open before the next cron run", () => {
    // Snoozed at 09:00 Pacific on Feb 1: until Feb 8 09:00. The cron runs at 06:00.
    const n = row("stalled", { state: "snoozed", snoozed_until: "2027-02-08T17:00:00Z" });
    const before = mergeLive([stalled], [n], new Date("2027-02-08T16:59:59Z"));
    expect(before[0].nudge).toMatchObject({ state: "snoozed", snoozed_until: "2027-02-08T17:00:00Z" });
    const at = mergeLive([stalled], [n], new Date("2027-02-08T17:00:00Z"));
    expect(at[0].nudge).toMatchObject({ id: n.id, state: "open", snoozed_until: null });
    // The input row is not changed.
    expect(n.state).toBe("snoozed");
  });

  it("other states are passed through", () => {
    const later = new Date("2030-01-01T00:00:00Z");
    for (const state of ["open", "acknowledged", "booked"] as const) {
      expect(mergeLive([stalled], [row("stalled", { state })], later)[0].nudge?.state).toBe(state);
    }
    expect(mergeLive([stalled], [], later)[0].nudge).toBeNull();
  });
});

describe("homeNotice", () => {
  it("a signal with no nudge row is not announced as already on SIC's list", () => {
    const text = homeNotice(mergeLive([stalled], []));
    expect(text).toBe("Goes on SIC's list at 6 AM: stalled. See Gate.");
    expect(text).toBe(`${STATE_TEXT.live()}: stalled. See Gate.`);
    expect(text).not.toMatch(/told/);
  });

  it("signals with a row are on the list; the rest join it at 6 AM", () => {
    expect(homeNotice(mergeLive([asked, stalled], [row("meeting_requested")]))).toBe(
      "On SIC's list about your team: asked for a meeting. Joins the list at 6 AM: stalled. See Gate.",
    );
    expect(homeNotice(mergeLive([asked, stalled], [row("meeting_requested"), row("stalled")]))).toBe(
      "On SIC's list about your team: asked for a meeting, stalled. See Gate.",
    );
  });

  it("never says ready, passed or cleared", () => {
    const all: Signal[] = [
      asked,
      { trigger: "checklist_complete", facts: { tier: 2, met: 3, total: 3, days_to_gate: 5 } },
      { trigger: "gate_soon", facts: { tier: 2, days_to_gate: 5, missing: 1, total: 3 } },
      stalled,
    ];
    expect(homeNotice(mergeLive(all, []))).not.toMatch(BANNED);
    expect(homeNotice(mergeLive(all, all.map((s) => row(s.trigger))))).not.toMatch(BANNED);
  });
});
