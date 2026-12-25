import { createClient, type PostgrestError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { latestSubmission, submitForGate } from "@/lib/gates/submit";
import { castVote, finalize } from "@/lib/gates/vote";
import { addToCommittee, adminClient, asUser, createTestUser, resetDb } from "./helpers";

const PERMISSION_DENIED = "42501";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";

let team: string;
let otherTeam: string;
let founder: string;
let otherFounder: string;
let staff: string;
let keshif: string;
let reviewer: string;
let conflicted: string;

async function ctxFor(userId: string): Promise<Ctx> {
  return ctxFromClient(await asUser(userId));
}

function expectPermissionDenied(error: PostgrestError | null) {
  expect(error, "expected a permission error").not.toBeNull();
  expect(error!.code).toBe(PERMISSION_DENIED);
}

/** Everything the Tier 2 checklist needs: 10 interviews with notes, 2 complete experiments. */
async function seedTier2Evidence(teamId: string) {
  const admin = adminClient();
  const interviews = await admin.from("interviews").insert(
    Array.from({ length: 10 }, (_, i) => ({
      team_id: teamId,
      held_on: `2026-02-${String(i + 1).padStart(2, "0")}`,
      person: `Person ${i + 1}`,
      notes: `Original notes ${i + 1}`,
    })),
  );
  if (interviews.error) throw new Error(interviews.error.message);
  const exps = await admin
    .from("experiments")
    .insert(
      [1, 2].map((n) => ({
        team_id: teamId,
        hypothesis: `Hypothesis ${n}`,
        test: `Test ${n}`,
        success_bar: `Bar ${n}`,
        data: `Data ${n}`,
        result: `Result ${n}`,
        status: "done",
      })),
    )
    .select("id");
  if (exps.error) throw new Error(exps.error.message);
  const decisions = await admin
    .from("decisions")
    .insert(exps.data.map((e) => ({ team_id: teamId, experiment_id: e.id, outcome: "persist", reason: "On track" })));
  if (decisions.error) throw new Error(decisions.error.message);
}

async function submit(): Promise<string> {
  const { submissionId } = await submitForGate(await ctxFor(founder), team, 2);
  return submissionId;
}

async function rowsWhere(table: string, col: string, value: string) {
  const { data, error } = await adminClient().from(table).select("*").eq(col, value);
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function teamTier(id: string): Promise<number> {
  const { data, error } = await adminClient().from("teams").select("tier").eq("id", id).single();
  if (error) throw new Error(error.message);
  return data.tier as number;
}

describe("gates", { timeout: 30_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const admin = adminClient();
    const teams = await admin
      .from("teams")
      .insert([
        { name: "Gate Team", llc_formed: true },
        { name: "Other Team", llc_formed: true },
      ])
      .select("id, name");
    if (teams.error) throw new Error(teams.error.message);
    team = teams.data.find((t) => t.name === "Gate Team")!.id;
    otherTeam = teams.data.find((t) => t.name === "Other Team")!.id;

    founder = (await createTestUser("founder", { teamId: team })).id;
    otherFounder = (await createTestUser("founder", { teamId: otherTeam })).id;
    staff = (await createTestUser("staff")).id;
    keshif = (await createTestUser("keshif")).id;
    reviewer = (await createTestUser("reviewer")).id;
    conflicted = (await createTestUser("reviewer")).id;
    const c = await admin.from("conflicts").insert({ reviewer_id: conflicted, team_id: team });
    if (c.error) throw new Error(c.error.message);
    // The committee: staff, keshif and one reviewer. `conflicted` is not seated.
    for (const id of [staff, keshif, reviewer]) await addToCommittee(id);

    await seedTier2Evidence(team);
    await seedTier2Evidence(otherTeam);
  }, 60_000);

  it("submitForGate rejects an incomplete checklist", async () => {
    const admin = adminClient();
    const one = await rowsWhere("interviews", "team_id", team);
    const del = await admin.from("interviews").delete().eq("id", one[0].id);
    expect(del.error).toBeNull();

    await expect(submitForGate(await ctxFor(founder), team, 2)).rejects.toThrow(/checklist/i);
    expect(await rowsWhere("gate_submissions", "team_id", team)).toHaveLength(0);
  });

  it("snapshot is unchanged after the founder edits or deletes an interview (Review Focus 4)", async () => {
    const sub = await submit();
    const [row] = await rowsWhere("gate_submissions", "id", sub);
    const before = row.snapshot;
    expect(before.team.id).toBe(team);
    expect(before.interviews).toHaveLength(10);

    const fdb = await asUser(founder);
    const [first, second] = before.interviews as { id: string }[];
    const upd = await fdb
      .from("interviews")
      .update({ notes: "Rewritten after submitting" })
      .eq("id", first.id)
      .select("id");
    expect(upd.error).toBeNull();
    expect(upd.data).toHaveLength(1);
    const del = await fdb.from("interviews").delete().eq("id", second.id).select("id");
    expect(del.error).toBeNull();
    expect(del.data).toHaveLength(1);

    // The live data really changed...
    const live = await rowsWhere("interviews", "team_id", team);
    expect(live).toHaveLength(9);
    expect(live.find((i) => i.id === first.id)!.notes).toBe("Rewritten after submitting");

    // ...the frozen snapshot did not, and the founder cannot rewrite it.
    const tamper = await fdb
      .from("gate_submissions")
      .update({ snapshot: { forged: true } })
      .eq("id", sub)
      .select();
    if (tamper.error) expect(tamper.error.code).toBe(PERMISSION_DENIED);
    else expect(tamper.data).toHaveLength(0);

    const [after] = await rowsWhere("gate_submissions", "id", sub);
    expect(after.snapshot).toEqual(before);
    expect(after.snapshot.interviews.find((i: { id: string }) => i.id === first.id).notes).toBe(
      "Original notes 1",
    );
  });

  it("a second vote by the same reviewer is rejected by the database (Review Focus 5)", async () => {
    const sub = await submit();
    const ctx = await ctxFor(reviewer);
    await castVote(ctx, sub, "pass", "Ten real interviews and two finished experiments.");
    await expect(castVote(ctx, sub, "sprint_again", "Changed my mind.")).rejects.toThrow(
      /already voted/i,
    );

    // Straight to PostgREST, bypassing castVote: the unique constraint holds.
    const raw = await ctx.db.from("gate_votes").insert({
      submission_id: sub,
      reviewer_id: reviewer,
      value: "sprint_again",
      reasons: "Second try.",
    });
    expect(raw.error).not.toBeNull();
    expect(raw.error!.code).toBe(UNIQUE_VIOLATION);

    const votes = await rowsWhere("gate_votes", "submission_id", sub);
    expect(votes).toHaveLength(1);
    expect(votes[0].value).toBe("pass");
  });

  it("two simultaneous votes from different reviewers both succeed", async () => {
    const sub = await submit();
    const [s, k] = await Promise.all([ctxFor(staff), ctxFor(keshif)]);
    // Fired together: neither call waits for the other. Promise.all rejects if either fails.
    await Promise.all([
      castVote(s, sub, "pass", "Evidence is solid."),
      castVote(k, sub, "pass", "Keshif agrees, money can move."),
    ]);

    const votes = await rowsWhere("gate_votes", "submission_id", sub);
    expect(votes.map((v) => v.reviewer_id).sort()).toEqual([staff, keshif].sort());
    // Both votes may race to finalize: still exactly one decision.
    const decisions = await rowsWhere("gate_decisions", "submission_id", sub);
    expect(decisions).toHaveLength(1);
    expect(decisions[0].result).toBe("pass");
    expect(await teamTier(team)).toBe(2);
  });

  it("conflicted reviewer cannot vote", async () => {
    // Seat the conflicted reviewer in place of the other one, so the conflict (not a
    // missing seat) is what stops them.
    const unseat = await adminClient().from("committee_members").delete().eq("user_id", reviewer);
    expect(unseat.error).toBeNull();
    await addToCommittee(conflicted);

    const sub = await submit();
    const ctx = await ctxFor(conflicted);
    await expect(castVote(ctx, sub, "pass", "Looks fine to me.")).rejects.toThrow(
      /cannot vote on this submission/i,
    );

    const raw = await ctx.db.from("gate_votes").insert({
      submission_id: sub,
      reviewer_id: conflicted,
      value: "pass",
      reasons: "Direct insert.",
    });
    expectPermissionDenied(raw.error);

    // Cannot see the submission or its votes either.
    const seen = await ctx.db.from("gate_submissions").select("id").eq("id", sub);
    expect(seen.error).toBeNull();
    expect(seen.data).toHaveLength(0);

    expect(await rowsWhere("gate_votes", "submission_id", sub)).toHaveLength(0);
  });

  it("votes cannot be updated or deleted", async () => {
    const sub = await submit();
    await castVote(await ctxFor(reviewer), sub, "pass", "Good evidence.");
    const before = await rowsWhere("gate_votes", "submission_id", sub);
    expect(before).toHaveLength(1);

    for (const id of [reviewer, staff, keshif, founder]) {
      const db = await asUser(id);
      const upd = await db
        .from("gate_votes")
        .update({ value: "sprint_again", reasons: "tampered" })
        .eq("submission_id", sub)
        .select();
      if (upd.error) expect(upd.error.code).toBe(PERMISSION_DENIED);
      else expect(upd.data).toHaveLength(0);
      const del = await db.from("gate_votes").delete().eq("submission_id", sub).select();
      if (del.error) expect(del.error.code).toBe(PERMISSION_DENIED);
      else expect(del.data).toHaveLength(0);
    }

    const adminUpd = await adminClient()
      .from("gate_votes")
      .update({ value: "sprint_again" })
      .eq("submission_id", sub);
    expect(adminUpd.error, "service-role update must hit the trigger").not.toBeNull();

    expect(await rowsWhere("gate_votes", "submission_id", sub)).toEqual(before);
  });

  it("finalize on a money gate without keshif pass yields sprint_again", async () => {
    // Keshif votes sprint_again while the other two pass.
    const sub = await submit();
    await castVote(await ctxFor(staff), sub, "pass", "Strong interviews.");
    await castVote(await ctxFor(reviewer), sub, "pass", "Experiments are real.");
    expect(await finalize(sub)).toBe("pending");
    await castVote(await ctxFor(keshif), sub, "sprint_again", "Not yet convinced on demand.");
    expect(await finalize(sub)).toBe("sprint_again");
    const decisions = await rowsWhere("gate_decisions", "submission_id", sub);
    expect(decisions).toHaveLength(1);
    expect(decisions[0].result).toBe("sprint_again");
    expect(await teamTier(team)).toBe(1);

    // Keshif recused (conflict): two passes are not enough on a money gate.
    const conflict = await adminClient()
      .from("conflicts")
      .insert({ reviewer_id: keshif, team_id: team });
    expect(conflict.error).toBeNull();
    const again = await submit();
    await castVote(await ctxFor(staff), again, "pass", "Still strong.");
    await castVote(await ctxFor(reviewer), again, "pass", "Still real.");
    expect(await finalize(again)).toBe("sprint_again");
    expect((await rowsWhere("gate_decisions", "submission_id", again))[0].result).toBe(
      "sprint_again",
    );
    expect(await teamTier(team)).toBe(1);
  });

  it("pass at tier 2 sets team tier to 2", async () => {
    const sub = await submit();
    await castVote(await ctxFor(staff), sub, "pass", "Clear evidence.");
    expect(await finalize(sub)).toBe("pending");
    expect(await teamTier(team)).toBe(1);
    await castVote(await ctxFor(keshif), sub, "pass", "Release the money.");
    expect(await finalize(sub)).toBe("pass");

    const decisions = await rowsWhere("gate_decisions", "submission_id", sub);
    expect(decisions).toHaveLength(1);
    expect(decisions[0].result).toBe("pass");
    expect(await teamTier(team)).toBe(2);
    expect(await teamTier(otherTeam)).toBe(1);
  });

  it("founder cannot read votes before the decision", async () => {
    const sub = await submit();
    await castVote(await ctxFor(staff), sub, "pass", "Clear evidence.");
    const fdb = await asUser(founder);

    const before = await fdb.from("gate_votes").select("*").eq("submission_id", sub);
    expect(before.error).toBeNull();
    expect(before.data).toHaveLength(0);
    // Control: the vote exists, and committee members can read it.
    expect(await rowsWhere("gate_votes", "submission_id", sub)).toHaveLength(1);
    const sdb = await asUser(reviewer);
    expect((await sdb.from("gate_votes").select("id").eq("submission_id", sub)).data).toHaveLength(1);

    await castVote(await ctxFor(keshif), sub, "pass", "Release the money.");
    expect(await rowsWhere("gate_decisions", "submission_id", sub)).toHaveLength(1);

    const after = await fdb.from("gate_votes").select("value, reasons").eq("submission_id", sub);
    expect(after.error).toBeNull();
    expect(after.data).toHaveLength(2);

    // Another team's founder never sees them.
    const odb = await asUser(otherFounder);
    const other = await odb.from("gate_votes").select("id").eq("submission_id", sub);
    expect(other.data).toHaveLength(0);
  });

  it("vote after a decision exists is rejected", async () => {
    const sub = await submit();
    await castVote(await ctxFor(staff), sub, "pass", "Clear evidence.");
    await castVote(await ctxFor(keshif), sub, "pass", "Release the money.");
    expect(await rowsWhere("gate_decisions", "submission_id", sub)).toHaveLength(1);

    const ctx = await ctxFor(reviewer);
    await expect(castVote(ctx, sub, "sprint_again", "Too late?")).rejects.toThrow();
    const raw = await ctx.db.from("gate_votes").insert({
      submission_id: sub,
      reviewer_id: reviewer,
      value: "sprint_again",
      reasons: "Direct insert after the decision.",
    });
    expectPermissionDenied(raw.error);
    expect(await rowsWhere("gate_votes", "submission_id", sub)).toHaveLength(2);
  });

  it("founder cannot insert a gate_submission directly", async () => {
    const fdb = await asUser(founder);
    const { error } = await fdb
      .from("gate_submissions")
      .insert({ team_id: team, tier: 2, snapshot: { forged: true } });
    expectPermissionDenied(error);
    expect(await rowsWhere("gate_submissions", "team_id", team)).toHaveLength(0);
  });

  it("founder cannot insert a gate_decision directly", async () => {
    const sub = await submit();
    for (const id of [founder, staff, keshif]) {
      const db = await asUser(id);
      const { error } = await db.from("gate_decisions").insert({ submission_id: sub, result: "pass" });
      expectPermissionDenied(error);
    }
    expect(await rowsWhere("gate_decisions", "submission_id", sub)).toHaveLength(0);
    expect(await teamTier(team)).toBe(1);
  });

  it("submitForGate rejects a tier other than the next one", async () => {
    const ctx = await ctxFor(founder);
    await expect(submitForGate(ctx, team, 3)).rejects.toThrow(/tier 2/i);
    await expect(submitForGate(ctx, team, 5)).rejects.toThrow(/tier 2/i);
    expect(await rowsWhere("gate_submissions", "team_id", team)).toHaveLength(0);
    // Control: the next tier is accepted.
    await expect(submitForGate(ctx, team, 2)).resolves.toHaveProperty("submissionId");
  });

  it("a reviewer cannot vote with someone else's reviewer_id", async () => {
    const sub = await submit();
    const rdb = await asUser(reviewer);
    const { error } = await rdb.from("gate_votes").insert({
      submission_id: sub,
      reviewer_id: keshif,
      value: "pass",
      reasons: "Voting as Keshif.",
    });
    expectPermissionDenied(error);
    expect(await rowsWhere("gate_votes", "submission_id", sub)).toHaveLength(0);
  });

  it("a vote cannot be back-dated or upserted over", async () => {
    const sub = await submit();
    const rdb = await asUser(reviewer);
    const dated = await rdb.from("gate_votes").insert({
      submission_id: sub,
      reviewer_id: reviewer,
      value: "pass",
      reasons: "Back-dated.",
      created_at: "2020-01-01T00:00:00Z",
    });
    expectPermissionDenied(dated.error);

    await castVote(await ctxFor(reviewer), sub, "pass", "Real vote.");
    // ON CONFLICT DO UPDATE needs UPDATE, which clients do not have.
    const upsert = await rdb
      .from("gate_votes")
      .upsert(
        { submission_id: sub, reviewer_id: reviewer, value: "sprint_again", reasons: "Overwrite." },
        { onConflict: "submission_id,reviewer_id" },
      );
    expectPermissionDenied(upsert.error);
    const votes = await rowsWhere("gate_votes", "submission_id", sub);
    expect(votes).toHaveLength(1);
    expect(votes[0].value).toBe("pass");
    expect(votes[0].reasons).toBe("Real vote.");
  });

  it("empty reasons are rejected", async () => {
    const sub = await submit();
    const ctx = await ctxFor(reviewer);
    await expect(castVote(ctx, sub, "pass", "   ")).rejects.toThrow();
    await expect(castVote(ctx, sub, "pass", "")).rejects.toThrow();
    // The database refuses blank reasons even without castVote.
    const raw = await ctx.db.from("gate_votes").insert({
      submission_id: sub,
      reviewer_id: reviewer,
      value: "pass",
      reasons: "  \n ",
    });
    expect(raw.error).not.toBeNull();
    expect(raw.error!.code).toBe(CHECK_VIOLATION);
    expect(await rowsWhere("gate_votes", "submission_id", sub)).toHaveLength(0);
  });

  it("a founder cannot vote, even on their own submission", async () => {
    const sub = await submit();
    const ctx = await ctxFor(founder);
    await expect(castVote(ctx, sub, "pass", "We are great.")).rejects.toThrow();
    const raw = await ctx.db.from("gate_votes").insert({
      submission_id: sub,
      reviewer_id: founder,
      value: "pass",
      reasons: "We are great.",
    });
    expectPermissionDenied(raw.error);
    expect(await rowsWhere("gate_votes", "submission_id", sub)).toHaveLength(0);
  });

  it("only the team's own founder can submit, and only one open submission per tier", async () => {
    await expect(submitForGate(await ctxFor(otherFounder), team, 2)).rejects.toThrow();
    await expect(submitForGate(await ctxFor(staff), team, 2)).rejects.toThrow(/founder/i);
    expect(await rowsWhere("gate_submissions", "team_id", team)).toHaveLength(0);

    const sub = await submit();
    await expect(submit()).rejects.toThrow(/already/i);
    expect(await rowsWhere("gate_submissions", "team_id", team)).toHaveLength(1);

    // After a sprint_again decision the team may submit again. (Keshif's sprint_again
    // settles a money gate on its own.)
    await castVote(await ctxFor(keshif), sub, "sprint_again", "Not yet.");
    expect((await rowsWhere("gate_decisions", "submission_id", sub))[0].result).toBe(
      "sprint_again",
    );
    await expect(submit()).resolves.toBeTruthy();
    expect(await rowsWhere("gate_submissions", "team_id", team)).toHaveLength(2);
  });

  it("two concurrent submits record one submission", async () => {
    const [a, b] = await Promise.all([ctxFor(founder), ctxFor(founder)]);
    const results = await Promise.allSettled([
      submitForGate(a, team, 2),
      submitForGate(b, team, 2),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/already/i);
    expect(await rowsWhere("gate_submissions", "team_id", team)).toHaveLength(1);
  });

  it("decisions and submissions cannot be updated, even by the service role", async () => {
    const sub = await submit();
    await castVote(await ctxFor(keshif), sub, "sprint_again", "Not yet.");
    const admin = adminClient();
    const dec = await admin.from("gate_decisions").update({ result: "pass" }).eq("submission_id", sub);
    expect(dec.error).not.toBeNull();
    const snap = await admin.from("gate_submissions").update({ snapshot: {} }).eq("id", sub);
    expect(snap.error).not.toBeNull();
    expect((await rowsWhere("gate_decisions", "submission_id", sub))[0].result).toBe("sprint_again");

    const sdb = await asUser(staff);
    const cli = await sdb.from("gate_decisions").update({ result: "pass" }).eq("submission_id", sub).select();
    if (cli.error) expect(cli.error.code).toBe(PERMISSION_DENIED);
    else expect(cli.data).toHaveLength(0);
  });

  it("a voter who is not on the committee cannot vote", async () => {
    // A fourth committee-role profile with no conflict, but no seat.
    const outsider = (await createTestUser("reviewer")).id;
    const sub = await submit();
    const ctx = await ctxFor(outsider);
    await expect(castVote(ctx, sub, "pass", "Let me in.")).rejects.toThrow(/not on the gate committee/i);
    const raw = await ctx.db.from("gate_votes").insert({
      submission_id: sub,
      reviewer_id: outsider,
      value: "pass",
      reasons: "Direct insert without a seat.",
    });
    expectPermissionDenied(raw.error);
    expect(await rowsWhere("gate_votes", "submission_id", sub)).toHaveLength(0);

    // Nor does the unseated profile stall the gate: with 3 seats, two sprint_again
    // votes leave one pass at most, so it settles now (it would stay pending if the
    // outsider counted as eligible).
    await castVote(await ctxFor(staff), sub, "sprint_again", "Thin demand evidence.");
    await castVote(await ctxFor(reviewer), sub, "sprint_again", "Agree, one more sprint.");
    expect(await finalize(sub)).toBe("sprint_again");
    expect((await rowsWhere("gate_decisions", "submission_id", sub))[0].result).toBe("sprint_again");
  });

  it("a 2-2 split cannot happen: committee is capped at 3", async () => {
    const admin = adminClient();
    const fourth = (await createTestUser("reviewer")).id;
    const extra = await admin.from("committee_members").insert({ user_id: fourth });
    expect(extra.error, "a 4th seat must be refused").not.toBeNull();
    expect(extra.error!.message).toMatch(/3 seats/);

    // Racing for one free seat: exactly one insert wins.
    const fifth = (await createTestUser("staff")).id;
    expect((await admin.from("committee_members").delete().eq("user_id", reviewer)).error).toBeNull();
    const race = await Promise.all([
      admin.from("committee_members").insert({ user_id: fourth }),
      admin.from("committee_members").insert({ user_id: fifth }),
    ]);
    expect(race.filter((r) => r.error === null)).toHaveLength(1);
    const { count } = await admin
      .from("committee_members")
      .select("*", { count: "exact", head: true });
    expect(count).toBe(3);
  });

  it("committee seats are managed by the service role only", async () => {
    const admin = adminClient();
    // A founder can never hold a seat, even when one is free.
    expect((await admin.from("committee_members").delete().eq("user_id", reviewer)).error).toBeNull();
    const founderSeat = await admin.from("committee_members").insert({ user_id: founder });
    expect(founderSeat.error).not.toBeNull();

    for (const id of [staff, keshif, founder]) {
      const db = await asUser(id);
      const ins = await db.from("committee_members").insert({ user_id: reviewer });
      expectPermissionDenied(ins.error);
      const del = await db.from("committee_members").delete().eq("user_id", staff).select();
      if (del.error) expect(del.error.code).toBe(PERMISSION_DENIED);
      else expect(del.data).toHaveLength(0);
    }
    // Committee roles can see who is seated; founders cannot.
    const seen = await (await asUser(keshif)).from("committee_members").select("user_id");
    expect(seen.data).toHaveLength(2);
    const fseen = await (await asUser(founder)).from("committee_members").select("user_id");
    expect(fseen.error).toBeNull();
    expect(fseen.data).toHaveLength(0);
  });

  it("a committee member conflicted after voting is not counted", async () => {
    const sub = await submit();
    await castVote(await ctxFor(staff), sub, "pass", "Strong interviews.");
    const conflict = await adminClient().from("conflicts").insert({ reviewer_id: staff, team_id: team });
    expect(conflict.error).toBeNull();

    // Keshif's pass would make two passes with staff's; staff no longer counts.
    await castVote(await ctxFor(keshif), sub, "pass", "Release the money.");
    expect(await finalize(sub)).toBe("pending");
    expect(await rowsWhere("gate_decisions", "submission_id", sub)).toHaveLength(0);
    expect(await teamTier(team)).toBe(1);

    await castVote(await ctxFor(reviewer), sub, "pass", "Experiments are real.");
    expect(await finalize(sub)).toBe("pass");
    expect(await teamTier(team)).toBe(2);
  });

  it("money gate: staff and reviewer pass, keshif sprint_again -> sprint_again", async () => {
    const sub = await submit();
    await castVote(await ctxFor(staff), sub, "pass", "Strong interviews.");
    await castVote(await ctxFor(reviewer), sub, "pass", "Experiments are real.");
    expect(await rowsWhere("gate_decisions", "submission_id", sub)).toHaveLength(0);
    await castVote(await ctxFor(keshif), sub, "sprint_again", "Not yet convinced on demand.");

    const decisions = await rowsWhere("gate_decisions", "submission_id", sub);
    expect(decisions).toHaveLength(1);
    expect(decisions[0].result).toBe("sprint_again");
    expect(await finalize(sub)).toBe("sprint_again");
    expect(await teamTier(team)).toBe(1);
  });

  it("latestSubmission shows the founder their status, and reasons only after the decision", async () => {
    const fctx = await ctxFor(founder);
    expect(await latestSubmission(fctx, team)).toBeNull();

    const sub = await submit();
    await castVote(await ctxFor(staff), sub, "pass", "Clear evidence.");
    const waiting = await latestSubmission(fctx, team);
    expect(waiting).toMatchObject({ id: sub, tier: 2, decision: null, votes: [] });

    await castVote(await ctxFor(keshif), sub, "pass", "Release the money.");
    const done = await latestSubmission(fctx, team);
    expect(done!.decision!.result).toBe("pass");
    expect(done!.votes.map((v) => v.reasons).sort()).toEqual(["Clear evidence.", "Release the money."]);

    // Another team's founder sees nothing of it.
    expect(await latestSubmission(await ctxFor(otherFounder), team)).toBeNull();
  });

  it("anon gets nothing from the gate tables", async () => {
    await submit();
    const url = process.env.SUPABASE_URL!;
    const anonKey = process.env.SUPABASE_ANON_KEY!;
    const anon = createClient(url, anonKey, { auth: { persistSession: false } });
    for (const table of ["gate_submissions", "gate_votes", "gate_decisions"]) {
      const { data, error } = await anon.from(table).select("*");
      if (error) expect(error.code, table).toBe(PERMISSION_DENIED);
      else expect(data, table).toHaveLength(0);
    }
  });
});
