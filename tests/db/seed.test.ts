import { beforeAll, describe, expect, it } from "vitest";
import { adminClient } from "./helpers";
import { assertLocalTarget, seedCohort } from "../../scripts/seed";

type Seed = Awaited<ReturnType<typeof seedCohort>>;
const NOW = new Date();
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const cohortStart = new Date(NOW.getTime() - 56 * DAY);

let seed: Seed;
const admin = adminClient();

async function rows(table: string, teamId: string) {
  const { data, error } = await admin.from(table).select("*").eq("team_id", teamId);
  if (error) throw new Error(error.message);
  return data ?? [];
}

beforeAll(async () => {
  seed = await seedCohort({ now: NOW });
}, 120_000);

describe("seed", () => {
  it("seed creates six teams", async () => {
    expect(Object.keys(seed.teams).sort()).toEqual(
      ["late", "messy", "new", "stalled", "strong", "thin"].sort(),
    );
    const { data } = await admin.from("teams").select("id");
    expect(data).toHaveLength(6);
    expect(Object.keys(seed.users).sort()).toEqual(
      [
        "conflictedReviewer", "keshifUser", "late", "messy", "new", "reviewerUser",
        "staffUser", "stalled", "strong", "thin",
      ].sort(),
    );
    const { data: conflicts } = await admin
      .from("conflicts")
      .select("*")
      .eq("reviewer_id", seed.users.conflictedReviewer);
    expect(conflicts).toEqual([
      { reviewer_id: seed.users.conflictedReviewer, team_id: seed.teams.strong },
    ]);
    const { data: committee } = await admin.from("committee_members").select("user_id");
    expect((committee ?? []).map((m) => m.user_id).sort()).toEqual(
      [seed.users.staffUser, seed.users.keshifUser, seed.users.reviewerUser].sort(),
    );
  });

  it("strong team meets tier 2 raw counts (>= 10 interviews, >= 2 experiments)", async () => {
    const t = seed.teams.strong;
    const interviews = await rows("interviews", t);
    expect(interviews).toHaveLength(12);
    expect(interviews.every((i) => (i.notes ?? "").length > 0)).toBe(true);
    const exps = await rows("experiments", t);
    expect(exps).toHaveLength(3);
    for (const e of exps) {
      expect(e.status).toBe("done");
      expect(e.data).toBeTruthy();
      expect(e.result).toBeTruthy();
    }
    const decisions = await rows("decisions", t);
    expect(new Set(decisions.map((d) => d.experiment_id))).toEqual(new Set(exps.map((e) => e.id)));
    const pts = await rows("metric_points", t);
    const sum = (s: string) =>
      pts.filter((p) => p.stage === s).reduce((a, p) => a + Number(p.value), 0);
    expect(sum("repeat")).toBeGreaterThan(0);
    expect(sum("acquisition")).toBeGreaterThanOrEqual(sum("onboarding"));
    expect(sum("onboarding")).toBeGreaterThanOrEqual(sum("use"));
    expect(sum("use")).toBeGreaterThanOrEqual(sum("repeat"));
    expect(pts.some((p) => p.source === "csv")).toBe(true);
    expect((await rows("spend_entries", t)).length).toBeGreaterThan(0);
    const { data: team } = await admin.from("teams").select("llc_formed, tier").eq("id", t).single();
    expect(team?.llc_formed).toBe(true);
    // tier = highest tier cleared; strong is ready to submit for Tier 2.
    expect(team?.tier).toBe(1);
  });

  it("new team has zero rows in every log table", async () => {
    for (const table of ["interviews", "experiments", "metric_points", "decisions", "spend_entries"]) {
      expect(await rows(table, seed.teams.new), table).toHaveLength(0);
    }
  });

  it("stalled has 4 interviews and nothing after cohort start + 3 weeks", async () => {
    const t = seed.teams.stalled;
    const cutoff = iso(new Date(cohortStart.getTime() + 21 * DAY));
    const interviews = await rows("interviews", t);
    expect(interviews).toHaveLength(4);
    for (const i of interviews) expect(i.held_on <= cutoff).toBe(true);
    for (const m of await rows("metric_points", t)) expect(m.period_start <= cutoff).toBe(true);
    for (const e of await rows("experiments", t)) {
      expect(iso(new Date(e.created_at)) <= cutoff).toBe(true);
    }
    for (const d of await rows("decisions", t)) {
      expect(iso(new Date(d.created_at)) <= cutoff).toBe(true);
    }
  });

  it("thin has 3 interviews and one n = 4 experiment", async () => {
    const t = seed.teams.thin;
    expect(await rows("interviews", t)).toHaveLength(3);
    const exps = await rows("experiments", t);
    expect(exps).toHaveLength(1);
    expect(exps[0].data).toMatch(/n = 4/);
    const pts = await rows("metric_points", t);
    expect(pts.length).toBeGreaterThan(0);
    for (const p of pts) expect(Number(p.value)).toBeLessThan(10);
  });

  it("messy has more onboarded than acquired in some period", async () => {
    const pts = await rows("metric_points", seed.teams.messy);
    const by = new Map<string, Record<string, number>>();
    for (const p of pts) {
      const r = by.get(p.period_start) ?? {};
      r[p.stage] = (r[p.stage] ?? 0) + Number(p.value);
      by.set(p.period_start, r);
    }
    expect([...by.values()].some((r) => (r.onboarding ?? 0) > (r.acquisition ?? 0))).toBe(true);
  });

  it("late has data only in the last two weeks", async () => {
    const t = seed.teams.late;
    const from = iso(new Date(NOW.getTime() - 14 * DAY));
    const to = iso(NOW);
    const inWin = (d: string) => d >= from && d <= to;
    const interviews = await rows("interviews", t);
    expect(interviews.length).toBeGreaterThan(0);
    for (const i of interviews) expect(inWin(i.held_on)).toBe(true);
    const pts = await rows("metric_points", t);
    expect(pts.length).toBeGreaterThan(0);
    for (const m of pts) expect(inWin(m.period_start)).toBe(true);
    for (const e of await rows("experiments", t)) expect(inWin(iso(new Date(e.created_at)))).toBe(true);
  });

  it("only typed/csv sources, csv only on strong", async () => {
    const { data } = await admin.from("metric_points").select("source, team_id");
    for (const p of data ?? []) {
      if (p.source === "csv") expect(p.team_id).toBe(seed.teams.strong);
      else expect(p.source).toBe("typed");
    }
  });

  it("seed refuses a non-local SUPABASE_URL without --allow-remote", () => {
    expect(() => assertLocalTarget("https://abc.supabase.co", [])).toThrow(/allow-remote/);
    expect(() => assertLocalTarget("https://abc.supabase.co", ["--allow-remote"], {})).toThrow(/SEED_PASSWORD/);
    expect(() => assertLocalTarget("https://abc.supabase.co", ["--allow-remote"], { SEED_PASSWORD: "" })).toThrow(/SEED_PASSWORD/);
    expect(() => assertLocalTarget("https://abc.supabase.co", ["--allow-remote"], { SEED_PASSWORD: "x-long-secret" })).not.toThrow();
    expect(() => assertLocalTarget("http://127.0.0.1:54321", [])).not.toThrow();
    expect(() => assertLocalTarget("http://localhost:54321", [])).not.toThrow();
    expect(() => assertLocalTarget(undefined, [])).toThrow();
  });
});

describe("seed consent", () => {
  it("every seeded founder has consented except new@example.com", async () => {
    const { data } = await admin.from("profiles").select("email, consented_at").eq("role", "founder");
    for (const p of data ?? []) {
      if (p.email === "new@example.com") expect(p.consented_at).toBeNull();
      else expect(p.consented_at).not.toBeNull();
    }
    expect((data ?? []).length).toBe(6);
  });
});
