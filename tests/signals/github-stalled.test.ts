import { describe, expect, it } from "vitest";
import type { Interview, TeamData } from "@/lib/data/types";
import { computeSignals } from "@/lib/signals/compute";
import { FOUNDER_TEXT, STAFF_REASON } from "@/lib/signals/labels";
import { GITHUB_COUNTS_AS_ACTIVITY, newestActivity, riskOf } from "@/lib/staff/risk";

const NOW = new Date("2026-12-20T20:00:00Z");
const interview = (i: number, held_on: string): Interview => ({
  id: `i${i}`, team_id: "t1", held_on, person: `P${i}`, notes: "n", quotes: null, assumption: null,
});
const data = (): TeamData => ({
  team: { id: "t1", name: "T", tier: 1, llc_formed: false, showcase_notes: null } as TeamData["team"],
  interviews: [1, 2, 3, 4, 5].map((i) => interview(i, "2026-11-01")),
  experiments: [],
  metrics: [],
  decisions: [],
  spend: [],
});

describe("GitHub activity and the stalled rule (design Q16, pending James)", () => {
  it("defaults to counting GitHub activity, as the design doc recommends", () => {
    expect(GITHUB_COUNTS_AS_ACTIVITY).toBe(true);
  });

  it("a team with only old entries is stalled, unless GitHub was active recently", () => {
    expect(riskOf(data(), NOW)).toBe("stalled");
    expect(riskOf({ ...data(), githubLastActiveOn: "2026-12-18" }, NOW)).not.toBe("stalled");
    expect(riskOf({ ...data(), githubLastActiveOn: "2026-11-02" }, NOW)).toBe("stalled");
    expect(riskOf({ ...data(), githubLastActiveOn: null }, NOW)).toBe("stalled");
  });

  it("the stalled signal's day count uses the newest of both", () => {
    const s = computeSignals({ ...data(), githubLastActiveOn: "2026-11-20" }, NOW, false);
    const stalled = s.find((x) => x.trigger === "stalled");
    expect(stalled).toEqual({ trigger: "stalled", facts: { days_since_last_entry: 31, github: 1 } });
    expect(newestActivity({ ...data(), githubLastActiveOn: "2026-11-20" })).toBe(Date.parse("2026-11-20"));
  });

  it("GitHub activity alone does not make a team with no entries look fine", () => {
    const empty = { ...data(), interviews: [] };
    expect(riskOf({ ...empty, githubLastActiveOn: "2026-12-19" }, NOW)).toBe("thin_data");
  });

  it("the wording names GitHub activity only when it counted", () => {
    const withGithub = computeSignals({ ...data(), githubLastActiveOn: "2026-11-20" }, NOW, false).find((x) => x.trigger === "stalled")!;
    const without = computeSignals(data(), NOW, false).find((x) => x.trigger === "stalled")!;
    expect(without.facts).toEqual({ days_since_last_entry: 50 });
    if (withGithub.trigger !== "stalled" || without.trigger !== "stalled") throw new Error("expected stalled");
    expect(STAFF_REASON.stalled(withGithub.facts)).toBe("31 days since last entry or GitHub activity");
    expect(FOUNDER_TEXT.stalled(withGithub.facts)).toBe("31 days since your last entry or GitHub activity. SIC is told after 14.");
    expect(STAFF_REASON.stalled(without.facts)).toBe("50 days since last entry");
    expect(FOUNDER_TEXT.stalled(without.facts)).toBe("50 days since your last entry. SIC is told after 14.");
  });
});
