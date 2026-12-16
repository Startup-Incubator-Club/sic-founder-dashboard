import { beforeEach, describe, expect, it } from "vitest";
import { recordDecision } from "@/app/(founder)/(gated)/decision-actions";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
let teamId: string;
let otherTeamId: string;
let founderId: string;
let expId: string;
let otherExpId: string;

const next = (over = {}) => ({
  hypothesis: "Clinics will pay for a pilot",
  test: "Offer it to five clinics",
  success_bar: "Two say yes",
  ...over,
});

const ctxFor = async (id: string) => ctxFromClient(await asUser(id));

beforeEach(async () => {
  await resetDb();
  const t1 = await admin.from("teams").insert({ name: "Alpha" }).select("id").single();
  const t2 = await admin.from("teams").insert({ name: "Beta" }).select("id").single();
  if (t1.error || t2.error) throw new Error("team insert failed");
  teamId = t1.data.id;
  otherTeamId = t2.data.id;
  founderId = (await createTestUser("founder", { teamId })).id;
  await createTestUser("founder", { teamId: otherTeamId });
  const e1 = await admin
    .from("experiments")
    .insert({ team_id: teamId, hypothesis: "h1", test: "t", success_bar: "s" })
    .select("id")
    .single();
  const e2 = await admin
    .from("experiments")
    .insert({ team_id: otherTeamId, hypothesis: "h2", test: "t", success_bar: "s" })
    .select("id")
    .single();
  if (e1.error || e2.error) throw new Error("experiment insert failed");
  expId = e1.data.id;
  otherExpId = e2.data.id;
});

const count = async (table: string, team: string) =>
  (await admin.from(table).select("id").eq("team_id", team)).data?.length ?? 0;

describe("recordDecision", () => {
  it("recordDecision with persist creates the next experiment", async () => {
    const ctx = await ctxFor(founderId);
    const r = await recordDecision(ctx, teamId, {
      experimentId: expId,
      outcome: "persist",
      reason: "Signal is real",
      adviceFollowed: "none_shown",
      nextExperiment: next(),
    });
    expect(r.nextExperimentId).toBeTruthy();
    const exp = await admin.from("experiments").select("*").eq("id", r.nextExperimentId!).single();
    expect(exp.data?.team_id).toBe(teamId);
    expect(exp.data?.status).toBe("open");
    const dec = await admin.from("decisions").select("*").eq("id", r.decisionId).single();
    expect(dec.data).toMatchObject({ team_id: teamId, experiment_id: expId, outcome: "persist" });
  });

  it("recordDecision with pivot creates the next experiment", async () => {
    const ctx = await ctxFor(founderId);
    const r = await recordDecision(ctx, teamId, {
      experimentId: expId,
      outcome: "pivot",
      reason: "Wrong segment",
      adviceFollowed: "partly",
      nextExperiment: next({ hypothesis: "Dentists will pay" }),
    });
    expect(r.nextExperimentId).toBeTruthy();
    expect(await count("experiments", teamId)).toBe(2);
  });

  it("recordDecision with persist and no nextExperiment is rejected", async () => {
    const ctx = await ctxFor(founderId);
    await expect(
      recordDecision(ctx, teamId, {
        experimentId: expId,
        outcome: "persist",
        reason: "go",
        adviceFollowed: "none_shown",
      }),
    ).rejects.toThrow();
    expect(await count("decisions", teamId)).toBe(0);
  });

  it("stop without a next experiment succeeds", async () => {
    const ctx = await ctxFor(founderId);
    const r = await recordDecision(ctx, teamId, {
      experimentId: expId,
      outcome: "stop",
      reason: "No demand",
      adviceFollowed: "ignored",
    });
    expect(r.nextExperimentId).toBeNull();
    expect(await count("decisions", teamId)).toBe(1);
    expect(await count("experiments", teamId)).toBe(1);
  });

  it("recordDecision stores adviceFollowed", async () => {
    const ctx = await ctxFor(founderId);
    const r = await recordDecision(ctx, teamId, {
      experimentId: expId,
      outcome: "stop",
      reason: "  Done  ",
      adviceFollowed: "followed",
    });
    const dec = await admin.from("decisions").select("*").eq("id", r.decisionId).single();
    expect(dec.data?.advice_followed).toBe("followed");
    expect(dec.data?.reason).toBe("Done");
  });

  it("decision rejected when experiment belongs to another team", async () => {
    const ctx = await ctxFor(founderId);
    await expect(
      recordDecision(ctx, teamId, {
        experimentId: otherExpId,
        outcome: "stop",
        reason: "x",
        adviceFollowed: "none_shown",
      }),
    ).rejects.toThrow();
    expect(await count("decisions", teamId)).toBe(0);
    expect(await count("decisions", otherTeamId)).toBe(0);
  });

  it("failed next-experiment insert leaves no decision behind", async () => {
    // Real client, real RLS. Only the experiments INSERT is made to fail (a wrapper around
    // the Supabase client), which is the one step that can fail after the decision is in.
    const real = await ctxFor(founderId);
    const failing: Ctx = {
      ...real,
      db: new Proxy(real.db, {
        get(target, prop, recv) {
          if (prop !== "from") return Reflect.get(target, prop, recv);
          return (table: string) => {
            const q = target.from(table);
            if (table !== "experiments") return q;
            return new Proxy(q, {
              get(t, p, r) {
                if (p === "insert") {
                  return () => ({
                    select: () => ({
                      single: async () => ({ data: null, error: { message: "forced failure" } }),
                    }),
                  });
                }
                const v = Reflect.get(t, p, r);
                return typeof v === "function" ? v.bind(t) : v;
              },
            });
          };
        },
      }),
    };
    await expect(
      recordDecision(failing, teamId, {
        experimentId: expId,
        outcome: "persist",
        reason: "go",
        adviceFollowed: "none_shown",
        nextExperiment: next(),
      }),
    ).rejects.toThrow(/forced failure/);
    expect(await count("decisions", teamId)).toBe(0);
    expect(await count("experiments", teamId)).toBe(1);
  });
});
