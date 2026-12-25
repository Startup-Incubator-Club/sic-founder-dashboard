import { describe, expect, it } from "vitest";
import type { Decision, Experiment, TeamData } from "@/lib/data/types";
import { NOT_YET, sprintSummary } from "@/lib/prep/summary";

const exp = (p: Partial<Experiment>): Experiment => ({
  id: "e",
  team_id: "t",
  hypothesis: "h",
  test: "t",
  success_bar: "s",
  status: "open",
  result: null,
  data: null,
  created_at: "2026-12-01T00:00:00Z",
  ...p,
});
const dec = (p: Partial<Decision>): Decision => ({
  id: "d",
  team_id: "t",
  experiment_id: null,
  outcome: "persist",
  reason: "r",
  advice_followed: null,
  created_at: "2026-12-01T00:00:00Z",
  ...p,
});
const teamData = (p: Partial<TeamData>): TeamData => ({
  team: { id: "t", name: "Alpha", tier: 1, llc_formed: false, showcase_notes: null },
  interviews: [],
  experiments: [],
  metrics: [],
  decisions: [],
  spend: [],
  ...p,
});

describe("sprintSummary", () => {
  it("uses the latest experiment and the latest decision", () => {
    const s = sprintSummary(
      teamData({
        experiments: [
          exp({ id: "e2", created_at: "2026-12-10T00:00:00Z", hypothesis: "Students pay $5", test: "Landing page", result: "3 of 40 paid" }),
          exp({ id: "e1", created_at: "2026-12-01T00:00:00Z", hypothesis: "old" }),
        ],
        decisions: [dec({ id: "d1", created_at: "2026-12-11T00:00:00Z", outcome: "pivot", reason: "Too few paid" })],
      }),
    );
    expect(s.thought).toEqual({ text: "Students pay $5", cite: { table: "experiments", id: "e2" } });
    expect(s.ran.text).toBe("Landing page");
    expect(s.learned.text).toBe("3 of 40 paid");
    expect(s.decided).toEqual({ text: "pivot: Too few paid", cite: { table: "decisions", id: "d1" } });
  });

  it("says Not logged yet where there is nothing", () => {
    const s = sprintSummary(teamData({}));
    for (const p of [s.thought, s.ran, s.learned, s.decided]) expect(p).toEqual({ text: NOT_YET, cite: null });
  });

  it("an open experiment has no result yet", () => {
    const s = sprintSummary(teamData({ experiments: [exp({ id: "e1", result: null })] }));
    expect(s.learned).toEqual({ text: NOT_YET, cite: null });
  });
});
