// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: async () => ({ userId: "u", role: "founder", db: {} }) }));
vi.mock("@/app/(founder)/team", () => ({ founderTeamId: async () => "t1" }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/app/(founder)/(gated)/decision-form-actions", () => ({ submitDecision: vi.fn() }));
vi.mock("@/lib/data/teamData", () => ({ getTeamData: vi.fn() }));
vi.mock("@/lib/data/github", () => ({ githubLastActiveOn: vi.fn(), githubWeeksForFounder: vi.fn() }));
vi.mock("@/lib/benchmarks/load", () => ({ mediansFor: vi.fn() }));
vi.mock("@/lib/signals/nudges", async (real) => ({
  ...(await real<typeof import("@/lib/signals/nudges")>()),
  activeNudges: vi.fn(async () => []),
  openSubmissionTeams: vi.fn(async () => new Set()),
}));

import HomePage from "@/app/(founder)/(gated)/page";
import { mediansFor } from "@/lib/benchmarks/load";
import { githubLastActiveOn, githubWeeksForFounder } from "@/lib/data/github";
import { getTeamData } from "@/lib/data/teamData";
import { activeNudges } from "@/lib/signals/nudges";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getTeamData).mockResolvedValue({
    team: { id: "t1", name: "Alpha", tier: 1, llc_formed: false, showcase_notes: null },
    interviews: [], experiments: [], metrics: [], decisions: [], spend: [],
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("founder home", () => {
  it("still opens when benchmarks, signals and GitHub counts all fail", async () => {
    vi.mocked(mediansFor).mockRejectedValue(new Error("down"));
    vi.mocked(githubWeeksForFounder).mockRejectedValue(new Error("down"));
    vi.mocked(activeNudges).mockResolvedValueOnce(null as never); // the reads work, working out the signals crashes
    render(await HomePage());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Alpha");
    expect(vi.mocked(console.error).mock.calls.map((c) => c[0]).sort()).toEqual(["benchmarks failed:", "github counts failed:", "signals failed:"]);
  });

  it("fails when the team's own data can't be read, instead of showing an empty team", async () => {
    vi.mocked(getTeamData).mockRejectedValue(new Error("Could not read interviews: down"));
    vi.mocked(mediansFor).mockResolvedValue([]);
    vi.mocked(githubLastActiveOn).mockResolvedValue(null);
    vi.mocked(githubWeeksForFounder).mockResolvedValue(null);
    await expect(HomePage()).rejects.toThrow("Could not read interviews: down");
  });
});
