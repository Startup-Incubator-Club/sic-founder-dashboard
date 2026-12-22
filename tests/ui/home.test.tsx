// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HomeView } from "@/components/home/HomeView";
import type { MetricRow, TeamData } from "@/lib/data/types";
import { deriveSnapshot } from "@/lib/home/snapshot";

afterEach(cleanup);

const empty = (over: Partial<TeamData> = {}): TeamData => ({
  team: { id: "t1", name: "Alpha", tier: 1, llc_formed: false, showcase_notes: null },
  interviews: [],
  experiments: [],
  metrics: [],
  decisions: [],
  spend: [],
  ...over,
});

const metric = (stage: MetricRow["stage"], value: number, period_start: string): MetricRow => ({
  id: `${stage}-${period_start}-${value}`,
  team_id: "t1",
  metric: "m",
  stage,
  value,
  period_start,
  source: "typed",
});

const interview = (held_on: string) => ({
  id: held_on,
  team_id: "t1",
  held_on,
  person: "p",
  notes: "n",
  quotes: null,
  assumption: null,
});

describe("home snapshot", () => {
  it("deriveSnapshot on empty data returns null funnel values, empty arrays, zeros (no NaN)", () => {
    const s = deriveSnapshot(empty());
    expect(s.funnel).toEqual([
      { stage: "acquisition", value: null },
      { stage: "onboarding", value: null },
      { stage: "use", value: null },
      { stage: "repeat", value: null },
    ]);
    expect(s.interviewsPerWeek).toEqual([]);
    expect(s.experimentsRun).toBe(0);
    expect(s.spendCents).toBe(0);
    expect(Array.isArray(s.tierProgress)).toBe(true);
    expect(JSON.stringify(s)).not.toContain("NaN");
  });

  it("deriveSnapshot funnel uses the latest period and null for missing stages", () => {
    const s = deriveSnapshot(
      empty({
        metrics: [
          metric("acquisition", 100, "2027-02-01"),
          metric("repeat", 5, "2027-02-01"),
          metric("acquisition", 40, "2027-02-08"),
          metric("acquisition", 2, "2027-02-08"),
          metric("use", 9, "2027-02-08"),
        ],
      }),
    );
    expect(s.funnel).toEqual([
      { stage: "acquisition", value: 42 },
      { stage: "onboarding", value: null },
      { stage: "use", value: 9 },
      { stage: "repeat", value: null },
    ]);
  });

  it("interviewsPerWeek fills empty weeks with 0", () => {
    // 2027-02-01 is a Monday. 02-03 same week; 02-17 is two weeks later.
    const s = deriveSnapshot(
      empty({ interviews: [interview("2027-02-01"), interview("2027-02-03"), interview("2027-02-17")] }),
    );
    expect(s.interviewsPerWeek).toEqual([
      { week: "2027-02-01", count: 2 },
      { week: "2027-02-08", count: 0 },
      { week: "2027-02-15", count: 1 },
    ]);
  });

  it("home renders empty states for a new team without throwing", () => {
    render(
      <HomeView
        snapshot={deriveSnapshot(empty())}
        teamName="Alpha"
        openExperiments={[]}
        advisorSlot={null}
      />,
    );
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getAllByText(/no data/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/no interviews logged yet/i)).toBeTruthy();
    expect(screen.getByText(/advisor notes will show up here/i)).toBeTruthy();
    expect(screen.getByText(/no experiments to decide on yet/i)).toBeTruthy();
  });
});
