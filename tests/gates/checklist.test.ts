import { describe, it, expect } from "vitest";
import { checklist } from "@/lib/gates/checklist";
import type {
  TeamData,
  Interview,
  Experiment,
  Decision,
  MetricRow,
  MetricStage,
} from "@/lib/data/types";

const interview = (i: number, notes: string | null = "raw notes"): Interview => ({
  id: `i${i}`,
  team_id: "t1",
  held_on: "2027-01-01",
  person: `Person ${i}`,
  notes,
  quotes: null,
  assumption: null,
});

const experiment = (id: string, over: Partial<Experiment> = {}): Experiment => ({
  id,
  team_id: "t1",
  hypothesis: "h",
  test: "t",
  success_bar: null,
  status: "done",
  result: null,
  data: "some data",
  created_at: "2027-01-01",
  ...over,
});

const decision = (id: string, experiment_id: string | null): Decision => ({
  id,
  team_id: "t1",
  experiment_id,
  outcome: "persist",
  reason: null,
  advice_followed: null,
  created_at: "2027-01-01",
});

const metric = (stage: MetricStage): MetricRow => ({
  id: `m-${stage}`,
  team_id: "t1",
  metric: "x",
  stage,
  value: 1,
  period_start: "2027-01-01",
  source: "manual",
});

const makeData = (over: Partial<TeamData> = {}): TeamData => ({
  team: { id: "t1", name: "T", tier: 1, llc_formed: false, showcase_notes: null },
  interviews: [],
  experiments: [],
  metrics: [],
  decisions: [],
  spend: [],
  ...over,
});

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("checklist", () => {
  it("tier 2 incomplete with 9 interviews", () => {
    const r = checklist(2, makeData({ interviews: range(9).map((i) => interview(i)) }));
    expect(r.items.find((i) => i.key === "interviews")).toMatchObject({
      have: 9,
      need: 10,
      met: false,
    });
    expect(r.complete).toBe(false);
  });

  it("tier 2 complete with 10 interviews, 2 complete experiments, llc true", () => {
    const r = checklist(
      2,
      makeData({
        team: { id: "t1", name: "T", tier: 1, llc_formed: true, showcase_notes: null },
        interviews: range(10).map((i) => interview(i)),
        experiments: [experiment("e1"), experiment("e2")],
        decisions: [decision("d1", "e1"), decision("d2", "e2")],
      }),
    );
    expect(r.items.every((i) => i.met)).toBe(true);
    expect(r.complete).toBe(true);
  });

  it("an experiment missing its decision does not count", () => {
    const r = checklist(
      2,
      makeData({
        experiments: [experiment("e1"), experiment("e2")],
        decisions: [decision("d1", "e1")],
      }),
    );
    expect(r.items.find((i) => i.key === "experiments")).toMatchObject({ have: 1, need: 2 });
  });

  it("interviews without notes do not count", () => {
    const r = checklist(
      2,
      makeData({
        interviews: [...range(5).map((i) => interview(i)), ...range(5).map((i) => interview(i + 5, null))],
      }),
    );
    expect(r.items.find((i) => i.key === "interviews")?.have).toBe(5);
  });

  it("whitespace-only notes do not count", () => {
    const r = checklist(2, makeData({ interviews: [interview(1, "   \n "), interview(2)] }));
    expect(r.items.find((i) => i.key === "interviews")?.have).toBe(1);
  });

  it("tier 3 needs all four stages", () => {
    const three = checklist(
      3,
      makeData({ metrics: [metric("acquisition"), metric("onboarding"), metric("use")] }),
    );
    expect(three.items).toHaveLength(4);
    expect(three.complete).toBe(false);
    const four = checklist(
      3,
      makeData({
        metrics: [metric("acquisition"), metric("onboarding"), metric("use"), metric("repeat")],
      }),
    );
    expect(four.complete).toBe(true);
  });

  it("tier 4 needs a decision linked to an experiment with data", () => {
    const noData = checklist(
      4,
      makeData({
        experiments: [experiment("e1", { data: "  " })],
        decisions: [decision("d1", "e1")],
      }),
    );
    expect(noData.complete).toBe(false);
    const ok = checklist(
      4,
      makeData({ experiments: [experiment("e1")], decisions: [decision("d1", "e1")] }),
    );
    expect(ok.complete).toBe(true);
  });

  it("tier 5 needs showcase notes", () => {
    const base = makeData();
    expect(checklist(5, base).complete).toBe(false);
    const blank = makeData({ team: { ...base.team, showcase_notes: "  " } });
    expect(checklist(5, blank).complete).toBe(false);
    const ok = makeData({ team: { ...base.team, showcase_notes: "We demo X" } });
    expect(checklist(5, ok).complete).toBe(true);
  });

  it("empty team data returns have 0 for every item and complete false", () => {
    for (const tier of [2, 3, 4, 5] as const) {
      const r = checklist(tier, makeData());
      expect(r.items.length).toBeGreaterThan(0);
      for (const item of r.items) {
        expect(item.have).toBe(0);
        expect(Number.isNaN(item.have)).toBe(false);
      }
      expect(r.complete).toBe(false);
    }
  });
});
