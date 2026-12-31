import { describe, expect, it } from "vitest";
import { cohortMedians, withYours } from "@/lib/benchmarks/compute";
import type { TeamData } from "@/lib/data/types";

/** As the home page does it: medians of the other teams, then the founder's own numbers. */
const computeBenchmarks = (cohort: TeamData[], me: string, now: Date) =>
  withYours(cohortMedians(cohort.filter((t) => t.team.id !== me), now), cohort.find((t) => t.team.id === me)!, now);

const NOW = new Date("2027-03-01T00:00:00Z");

/** A team whose first row was `weeks` weeks before NOW, with `interviews` interviews. */
function team(id: string, interviews: number, weeks = 4, extra: Partial<TeamData> = {}): TeamData {
  const start = new Date(NOW.getTime() - weeks * 7 * 86_400_000).toISOString().slice(0, 10);
  return {
    team: { id, name: `Secret ${id}`, tier: 1, llc_formed: false, showcase_notes: null },
    interviews: Array.from({ length: interviews }, (_, i) => ({
      id: `${id}-i${i}`, team_id: id, held_on: start, person: "p", notes: null, quotes: null, assumption: null,
    })),
    experiments: [],
    metrics: [],
    decisions: [],
    spend: [],
    ...extra,
  };
}

const noRows = (id: string): TeamData => team(id, 0, 1, {});

describe("computeBenchmarks", () => {
  it("returns available false for 3 teams", () => {
    const cohort = [team("a", 4), team("b", 8), team("c", 12)];
    expect(computeBenchmarks(cohort, "a", NOW)).toEqual({ available: false });
  });

  it("with 4 teams in total nothing is shown, because the requesting team is excluded", () => {
    const cohort = [team("a", 4), team("b", 8), team("c", 12), team("d", 16)];
    expect(computeBenchmarks(cohort, "a", NOW)).toEqual({ available: false });
  });

  it("returns available true when 4 other teams have data, with the median of the others", () => {
    // others: 4, 8, 12, 16 interviews over 4 weeks -> 1, 2, 3, 4 per week; median 2.5
    const cohort = [team("me", 100), team("b", 4), team("c", 8), team("d", 12), team("e", 16)];
    const r = computeBenchmarks(cohort, "me", NOW);
    expect(r.available).toBe(true);
    if (!r.available) return;
    const m = r.metrics.find((x) => x.key === "interviewsPerWeek")!;
    expect(m.median).toBe(2.5);
    expect(m.yours).toBe(25);
    expect(m.n).toBe(4);
    expect(m.p25).toBeNull();
    expect(m.p75).toBeNull();
    expect(r.metrics.map((x) => x.key)).not.toContain("funnelConversion");
  });

  it("gives p25 and p75 only with at least 8 other teams, and never min or max", () => {
    const cohort = [team("me", 4), ...[4, 8, 12, 16, 20, 24, 28, 32].map((n, i) => team(`o${i}`, n))];
    const r = computeBenchmarks(cohort, "me", NOW);
    if (!r.available) throw new Error("expected available");
    const m = r.metrics[0];
    expect(m.n).toBe(8);
    expect(m.median).toBe(4.5);
    expect(m.p25).toBe(2.8); // 2.75 -> 2.8
    expect(m.p75).toBe(6.3); // 6.25 -> 6.3
    expect(Object.keys(m).sort()).toEqual(["key", "median", "n", "p25", "p75", "yours"]);
  });

  it("result contains no other team id or per-team value", () => {
    const cohort = [team("me", 4), team("zz-b", 7), team("zz-c", 9), team("zz-d", 11), team("zz-e", 13)];
    const json = JSON.stringify(computeBenchmarks(cohort, "me", NOW));
    expect(json).not.toContain("zz-");
    expect(json).not.toContain("Secret");
    // per-team values 1.75, 2.25, 2.75, 3.25 must not appear (median 2.5 is fine)
    for (const v of ["1.75", "2.25", "2.75", "3.25"]) expect(json).not.toContain(v);
  });

  it("the founder's own number is live: the same medians with a new interview give a new value", () => {
    const medians = cohortMedians([team("b", 4), team("c", 8), team("d", 12), team("e", 16)], NOW);
    const yours = (n: number) => {
      const r = withYours(medians, team("me", n), NOW);
      return r.available ? r.metrics[0].yours : undefined;
    };
    expect([yours(4), yours(8)]).toEqual([1, 2]);
  });

  it("a team with no data gets yours null, not zero", () => {
    const cohort = [noRows("me"), team("b", 4), team("c", 8), team("d", 12), team("e", 16)];
    const r = computeBenchmarks(cohort, "me", NOW);
    if (!r.available) throw new Error("expected available");
    expect(r.metrics[0].yours).toBeNull();
  });

  it("teams with no rows are not counted in n", () => {
    const cohort = [team("me", 4), noRows("b"), team("c", 8), team("d", 12), team("e", 16)];
    expect(computeBenchmarks(cohort, "me", NOW)).toEqual({ available: false });
  });

  it("computes experiments per month, funnel conversion and spend per experiment", () => {
    const exp = (id: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${id}-e${i}`, team_id: id, hypothesis: "h", test: null, success_bar: null,
        status: "done" as const, result: null, data: null, created_at: "2027-01-30T00:00:00Z",
      }));
    const mk = (id: string, ex: number, acq: number, rep: number, cents: number) =>
      team(id, 0, 4, {
        experiments: exp(id, ex),
        metrics: [
          { id: `${id}-m1`, team_id: id, metric: "x", stage: "acquisition", value: acq, period_start: "2027-02-01", source: "s" },
          { id: `${id}-m2`, team_id: id, metric: "x", stage: "repeat", value: rep, period_start: "2027-02-01", source: "s" },
        ],
        spend: [{ id: `${id}-s`, team_id: id, amount_cents: cents, what: "w", outcome_bought: null }],
      });
    const cohort = [
      mk("me", 1, 10, 5, 1000),
      mk("a", 2, 100, 10, 10_000),
      mk("b", 2, 100, 20, 20_000),
      mk("c", 2, 100, 30, 30_000),
      mk("d", 2, 100, 40, 40_000),
    ];
    const r = computeBenchmarks(cohort, "me", NOW);
    if (!r.available) throw new Error("expected available");
    const by = Object.fromEntries(r.metrics.map((m) => [m.key, m]));
    expect(by.funnelConversion.median).toBe(0.25);
    expect(by.funnelConversion.yours).toBe(0.5);
    expect(by.spendPerExperiment.median).toBe(125); // 50,100,150,200 -> 125
    expect(by.spendPerExperiment.yours).toBe(10);
    expect(by.experimentsPerMonth.yours).toBe(1);
  });

  it("funnel conversion is null when acquisition sums to 0", () => {
    const me = team("me", 1, 4, {
      metrics: [{ id: "m", team_id: "me", metric: "x", stage: "acquisition", value: 0, period_start: "2027-02-01", source: "s" }],
    });
    const r = computeBenchmarks([me, team("b", 4), team("c", 8), team("d", 12), team("e", 16)], "me", NOW);
    if (!r.available) throw new Error("expected available");
    expect(r.metrics.find((m) => m.key === "funnelConversion")).toBeUndefined();
  });
});
