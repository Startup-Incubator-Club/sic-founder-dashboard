// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AdvisorCards } from "@/components/home/AdvisorCards";
import { HomeView } from "@/components/home/HomeView";
import { citeLabel, newestBatch } from "@/lib/home/advisorCards";
import { deriveSnapshot } from "@/lib/home/snapshot";
import type { TeamData } from "@/lib/data/types";

afterEach(cleanup);

const data: TeamData = {
  team: { id: "t1", name: "Alpha", tier: 1, llc_formed: false, showcase_notes: null },
  interviews: [
    { id: "i1", team_id: "t1", held_on: "2027-01-30", person: "p", notes: "n", quotes: null, assumption: null },
  ],
  experiments: [],
  metrics: [],
  decisions: [],
  spend: [],
};

describe("advisor cards", () => {
  it("renders advisor name, claim, reasoning, confidence and readable cite labels", () => {
    render(
      <AdvisorCards
        cards={[
          {
            id: "c1",
            agent: "data_quality",
            claim: "Only three interviews so far.",
            reasoning: "Three is under the usual bar.",
            confidence: "medium",
            cites: ["interview, Jan 30"],
          },
        ]}
      />,
    );
    expect(screen.getByText("Data quality")).toBeTruthy();
    expect(screen.getByText("Only three interviews so far.")).toBeTruthy();
    expect(screen.getByText("Three is under the usual bar.")).toBeTruthy();
    expect(screen.getByText(/medium confidence/i)).toBeTruthy();
    expect(screen.getByText("interview, Jan 30")).toBeTruthy();
  });

  it("home keeps the empty state when there are no cards", () => {
    render(
      <HomeView snapshot={deriveSnapshot(data)} teamName="Alpha" openExperiments={[]} advisorSlot={null} />,
    );
    expect(screen.getByText(/advisor notes will show up here/i)).toBeTruthy();
  });

  it("citeLabel reads a cite as table and date, with no uuid", () => {
    expect(citeLabel({ table: "interviews", id: "i1" }, data)).toBe("interview, Jan 30");
    expect(citeLabel({ table: "interviews", id: "gone" }, data)).toBe("a row that is no longer there");
  });

  it("newestBatch keeps only the newest run's cards, newest first, and is empty for no cards", () => {
    const c = (id: string, at: string) => ({ id, created_at: at });
    expect(newestBatch([])).toEqual([]);
    const out = newestBatch([
      c("old", "2027-01-01T10:00:00Z"),
      c("a", "2027-02-01T10:00:00Z"),
      c("b", "2027-02-01T10:00:40Z"),
    ]);
    expect(out.map((x) => x.id)).toEqual(["b", "a"]);
  });
});
