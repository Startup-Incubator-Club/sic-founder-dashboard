import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctx } from "@/lib/data/ctx";

/** Every read, in the order it started, and a way to finish it. Nothing answers until told to. */
let started: string[] = [];
let finish: Record<string, () => void> = {};
const read = <T,>(name: string, value: T) =>
  new Promise<T>((resolve) => {
    started.push(name);
    finish[name] = () => resolve(value);
  });
const settle = () => new Promise((r) => setTimeout(r, 0));
/** Waits until these reads have started. */
const begun = (...names: string[]) => vi.waitFor(() => expect(started).toEqual(expect.arrayContaining(names)));

/** A database client whose queries are named after their table. */
function fakeDb(answers: Record<string, unknown> = {}): SupabaseClient {
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "maybeSingle", "in", "neq"]) q[m] = () => q;
    q.then = (ok: (v: unknown) => void, no: (e: unknown) => void) =>
      read(table, { data: table in answers ? answers[table] : [], error: null }).then(ok, no);
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

beforeEach(() => {
  started = [];
  finish = {};
  vi.resetModules();
});

describe("loadTeamData", () => {
  const TABLES = ["teams", "interviews", "experiments", "metric_points", "decisions", "spend_entries"];
  const finishAll = () => TABLES.forEach((t) => finish[t]());

  it("starts all six reads together instead of waiting for the team first", async () => {
    const { loadTeamData } = await import("@/lib/data/teamData");
    const data = loadTeamData(fakeDb({ teams: { id: "t1", name: "Alpha" } }), "t1");
    await settle();
    expect([...started].sort()).toEqual([...TABLES].sort());
    finishAll();
    expect((await data).team.name).toBe("Alpha");
  });

  it("still refuses a team the caller cannot see", async () => {
    const { loadTeamData } = await import("@/lib/data/teamData");
    const data = loadTeamData(fakeDb({ teams: null }), "t1");
    const refused = expect(data).rejects.toThrow("Team t1 not found");
    await settle();
    finishAll();
    await refused;
  });
});

describe("cohortRows", () => {
  const team = (id: string) => ({
    team: { id, name: `Team ${id}`, tier: 1, llc_formed: false, showcase_notes: null },
    interviews: [], experiments: [], metrics: [], decisions: [], spend: [],
  });

  async function start() {
    // getTeamData answers only after its access-log row is written (tests/db/audit.test.ts), so
    // "answered" here means "audited".
    vi.doMock("@/lib/data/teamData", () => ({ getTeamData: (_c: Ctx, id: string, what: string) => read(`${what} ${id}`, team(id)) }));
    vi.doMock("@/lib/data/github", () => ({ githubLastActiveOn: (_db: unknown, id: string) => read(`github ${id}`, null) }));
    vi.doMock("@/lib/signals/nudges", () => ({
      activeNudges: (_db: unknown, [id]: string[]) => read(`nudges ${id}`, []),
      openSubmissionTeams: (_db: unknown, [id]: string[]) => read(`submissions ${id}`, new Set()),
      meetingRequestedAt: () => null,
    }));
    const { cohortRows } = await import("@/lib/staff/cohort");
    const rows = cohortRows({ userId: "u", role: "staff", db: fakeDb({ teams: [{ id: "a" }, { id: "b" }, { id: "c" }] }) });
    await begun("teams");
    finish.teams();
    return { rows };
  }

  it("reads every team at the same time", async () => {
    await start();
    await settle();
    expect(started).toEqual(["teams", "cohort_summary a", "cohort_summary b", "cohort_summary c"]);
  });

  it("reads a team's meeting signals only after that team's own access-log row, and keeps the order", async () => {
    const { rows } = await start();
    await begun("cohort_summary a", "cohort_summary b", "cohort_summary c");
    finish["cohort_summary b"]();
    await settle();
    expect(started.slice(4).sort()).toEqual(["github b", "nudges b", "submissions b"]);
    finish["cohort_summary c"]();
    finish["cohort_summary a"]();
    await settle();
    for (const id of ["c", "b", "a"]) for (const r of ["github", "nudges", "submissions"]) finish[`${r} ${id}`]();
    expect((await rows).map((r) => r.name)).toEqual(["Team a", "Team b", "Team c"]);
  });
});
