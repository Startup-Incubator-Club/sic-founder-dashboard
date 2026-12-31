import { beforeEach, describe, expect, it, vi } from "vitest";

const cached: { value: unknown; keys: unknown; options: unknown }[] = [];
// Stands in for Next's cache, which only exists inside a running server: records what would be stored.
vi.mock("next/cache", () => ({
  unstable_cache:
    (fn: (...a: unknown[]) => Promise<unknown>, keys: unknown, options: unknown) =>
    async (...args: unknown[]) => {
      const value = await fn(...args);
      cached.push({ value, keys, options });
      return value;
    },
}));
const neq = vi.fn(async () => ({ data: ["b", "c", "d", "e"].map((id) => ({ id })), error: null as { message: string } | null }));
vi.mock("@/lib/supabase/admin", () => ({ adminClient: () => ({ from: () => ({ select: () => ({ neq }) }) }) }));
vi.mock("@/lib/data/teamData", () => ({ loadTeamData: vi.fn() }));

import { mediansFor } from "@/lib/benchmarks/load";
import { loadTeamData } from "@/lib/data/teamData";

beforeEach(() => {
  cached.length = 0;
  vi.mocked(loadTeamData).mockReset().mockImplementation(async (_db, id) => ({
    team: { id, name: `Secret ${id}`, tier: 1, llc_formed: false, showcase_notes: null },
    interviews: [{ id: `row-${id}`, team_id: id, held_on: "2027-02-01", person: "Private person", notes: "Private notes", quotes: null, assumption: null }],
    experiments: [],
    metrics: [],
    decisions: [],
    spend: [],
  }));
});

describe("mediansFor", () => {
  it("stores only the medians: no names, ids or rows of any team", async () => {
    await mediansFor("me");
    expect(cached).toHaveLength(1);
    expect(cached[0].value).toEqual([
      { key: "interviewsPerWeek", median: expect.any(Number), p25: null, p75: null, n: 4 },
      { key: "experimentsPerMonth", median: 0, p25: null, p75: null, n: 4 },
    ]);
    expect(JSON.stringify(cached[0].value)).not.toMatch(/Secret|Private|row-/);
  });

  it("never reads the founder's own team with the service role", async () => {
    await mediansFor("me");
    expect(neq).toHaveBeenLastCalledWith("id", "me");
    expect(vi.mocked(loadTeamData).mock.calls.map((c) => c[1])).toEqual(["b", "c", "d", "e"]);
  });

  it("keeps them for ten minutes", async () => {
    await mediansFor("me");
    expect(cached[0].options).toEqual({ revalidate: 600 });
  });

  it("a failed read throws, so nothing is stored", async () => {
    neq.mockResolvedValueOnce({ data: [], error: { message: "down" } });
    await expect(mediansFor("me")).rejects.toThrow("Could not list teams: down");
    expect(cached).toHaveLength(0);
  });
});
