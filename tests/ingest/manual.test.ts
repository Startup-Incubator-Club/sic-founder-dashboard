import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { ImportError, importPoints } from "@/lib/ingest/manual";
import { registry } from "@/lib/ingest/registry";
import type { MetricPoint } from "@/lib/ingest/types";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
let teamId: string;
let otherTeamId: string;
let founderId: string;

type P = Omit<MetricPoint, "teamId" | "source">;
const pt = (over: Partial<P> = {}): P => ({
  metric: "signups",
  stage: "acquisition",
  value: 1,
  periodStart: "2026-02-01",
  ...over,
});

async function count(team: string) {
  const { count, error } = await admin
    .from("metric_points")
    .select("*", { count: "exact", head: true })
    .eq("team_id", team);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

beforeEach(async () => {
  await resetDb();
  const t = await admin.from("teams").insert({ name: "Alpha" }).select("id").single();
  const o = await admin.from("teams").insert({ name: "Beta" }).select("id").single();
  teamId = t.data!.id;
  otherTeamId = o.data!.id;
  founderId = (await createTestUser("founder", { teamId })).id;
});

async function ctx() {
  return ctxFromClient(await asUser(founderId));
}

describe("importPoints", () => {
  it("importPoints inserts nothing when any row is invalid", async () => {
    const points = [pt(), pt({ metric: "b", periodStart: "2026-02-30" }), pt({ metric: "c" })];
    const err = await importPoints(await ctx(), teamId, points, "csv").catch((e) => e);
    expect(err).toBeInstanceOf(ImportError);
    expect((err as ImportError).errors.map((e) => e.row)).toEqual([2]);
    expect(await count(teamId)).toBe(0);
  });

  it("duplicate (team, metric, stage, periodStart) rows are rejected with a row error", async () => {
    await importPoints(await ctx(), teamId, [pt()], "typed");
    const err = await importPoints(await ctx(), teamId, [pt({ metric: "new" }), pt({ value: 9 })], "typed").catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(ImportError);
    expect((err as ImportError).errors.map((e) => e.row)).toEqual([2]);
    expect(await count(teamId)).toBe(1);
  });

  it("importPoints rejects duplicates inside the batch", async () => {
    const err = await importPoints(await ctx(), teamId, [pt(), pt()], "csv").catch((e) => e);
    expect(err).toBeInstanceOf(ImportError);
    expect((err as ImportError).errors.map((e) => e.row)).toEqual([2]);
    expect(await count(teamId)).toBe(0);
  });

  it("imported rows carry source csv", async () => {
    const res = await importPoints(await ctx(), teamId, [pt(), pt({ metric: "b" })], "csv");
    expect(res).toEqual({ inserted: 2 });
    const { data } = await admin.from("metric_points").select("source").eq("team_id", teamId);
    expect(data).toHaveLength(2);
    expect(data!.every((r) => r.source === "csv")).toBe(true);
  });

  it("importPoints with no points inserts nothing", async () => {
    expect(await importPoints(await ctx(), teamId, [], "csv")).toEqual({ inserted: 0 });
  });

  it("importPoints into another team's id inserts nothing and throws", async () => {
    await expect(importPoints(await ctx(), otherTeamId, [pt()], "typed")).rejects.toThrow();
    expect(await count(otherTeamId)).toBe(0);
  });
});

describe("provenance and timestamps", () => {
  it("a founder cannot insert a metric with source integration:x", async () => {
    const db = await asUser(founderId);
    const { error } = await db.from("metric_points").insert({
      team_id: teamId,
      metric: "m",
      stage: "use",
      value: 1,
      period_start: "2026-02-01",
      source: "integration:x",
    });
    expect(error).not.toBeNull();
    expect(await count(teamId)).toBe(0);
  });

  it("a founder-supplied created_at on an experiment is ignored", async () => {
    const db = await asUser(founderId);
    const { data, error } = await db
      .from("experiments")
      .insert({ team_id: teamId, hypothesis: "h", test: "t", success_bar: "b", created_at: "2020-01-01T00:00:00Z" })
      .select("created_at")
      .single();
    expect(error).toBeNull();
    // Compare against another row stamped by the database clock, not the host clock (the Docker VM drifts).
    const control = await adminClient()
      .from("experiments")
      .insert({ team_id: teamId, hypothesis: "control", test: "t", success_bar: "b" })
      .select("created_at")
      .single();
    expect(control.error).toBeNull();
    const gap = Math.abs(new Date(control.data!.created_at).getTime() - new Date(data!.created_at).getTime());
    expect(gap).toBeLessThan(60_000);
  });
});

describe("registry", () => {
  it("registry.get throws for an unknown source id", () => {
    expect(() => registry.get("nope")).toThrow(/nope/);
  });

  it("registry returns a registered source", () => {
    const src = { id: "fake", fetch: async () => [] };
    registry.register(src);
    expect(registry.get("fake")).toBe(src);
  });
});
