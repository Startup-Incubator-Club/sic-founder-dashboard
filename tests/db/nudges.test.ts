import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Every case here was also hand-checked in psql inside BEGIN ... ROLLBACK (C-tests.md).
const PERMISSION_DENIED = "42501";
const INVALID_PARAM = "22023";
const NO_DATA = "P0002";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const NIL = "00000000-0000-0000-0000-000000000000";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const admin = adminClient();

let teamA: string;
let teamB: string;
let teamC: string;
let founderA: string;
let founderB: string;
let founderNoConsent: string;
let staff: string;
let keshif: string;
let reviewer: string;
let conflicted: string;
const clients: Record<string, SupabaseClient> = {};

function expectCode(error: PostgrestError | null, code: string) {
  expect(error, `expected error ${code}`).not.toBeNull();
  expect(error!.code).toBe(code);
}

const anon = () =>
  createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });

type Sig = { trigger: string; facts: Record<string, unknown> };
async function sync(team: string, signals: Sig[]) {
  const { data, error } = await admin.rpc("sync_team_nudges", { team, signals });
  expect(error).toBeNull();
  const row = (Array.isArray(data) ? data[0] : data) as { opened: number; resolved: number; reopened: number };
  return row;
}

async function nudgesOf(team: string) {
  const { data, error } = await admin.from("nudges").select("*").eq("team_id", team).order("created_at");
  expect(error).toBeNull();
  return data ?? [];
}

async function insertNudge(row: Record<string, unknown>) {
  const { data, error } = await admin.from("nudges").insert(row).select("*").single();
  if (error) throw new Error(`insert nudge: ${error.message}`);
  return data;
}

async function tiers() {
  const { data } = await admin.from("teams").select("id, tier").order("id");
  return data;
}

beforeAll(async () => {
  await resetDb();
  const mk = async (name: string) => (await admin.from("teams").insert({ name }).select("id").single()).data!.id as string;
  teamA = await mk("Team A");
  teamB = await mk("Team B");
  teamC = await mk("Team C");
  founderA = (await createTestUser("founder", { teamId: teamA, name: "Ada Founder" })).id;
  founderB = (await createTestUser("founder", { teamId: teamB })).id;
  founderNoConsent = (await createTestUser("founder", { teamId: teamC })).id;
  staff = (await createTestUser("staff", { name: "Sam Staff" })).id;
  keshif = (await createTestUser("keshif")).id;
  reviewer = (await createTestUser("reviewer")).id;
  conflicted = (await createTestUser("reviewer")).id;
  await admin.from("conflicts").insert({ reviewer_id: conflicted, team_id: teamA });
  const consent = await admin
    .from("profiles")
    .update({ consented_at: new Date().toISOString() })
    .in("id", [founderA, founderB]);
  expect(consent.error).toBeNull();
  for (const [k, id] of Object.entries({ founderA, founderB, founderNoConsent, staff, keshif, reviewer, conflicted })) {
    clients[k] = await asUser(id);
  }
}, 60_000);

beforeEach(async () => {
  await admin.from("nudges").delete().neq("id", NIL);
  await admin.from("nudge_digests").delete().gte("sent_on", "1900-01-01");
});

describe("nudges RLS", () => {
  it("anon cannot read nudges or nudge_digests", async () => {
    await insertNudge({ team_id: teamA, trigger: "stalled", facts: { days_since_last_entry: 16 } });
    const a = anon();
    const n = await a.from("nudges").select("id");
    expectCode(n.error, PERMISSION_DENIED);
    const d = await a.from("nudge_digests").select("sent_on");
    expectCode(d.error, PERMISSION_DENIED);
    for (const fn of ["request_meeting", "act_on_nudge", "sync_team_nudges"]) {
      const args = fn === "act_on_nudge" ? { nudge: NIL, action: "acknowledge" } : fn === "sync_team_nudges" ? { team: teamA, signals: [] } : {};
      const r = await a.rpc(fn, args);
      expect(r.error, fn).not.toBeNull();
    }
  });

  it("founders see only their own team's nudges", async () => {
    await insertNudge({ team_id: teamA, trigger: "stalled", facts: { days_since_last_entry: 16 } });
    await insertNudge({ team_id: teamA, trigger: "gate_soon", facts: { tier: 2, days_to_gate: 9, missing: 2, total: 3 } });
    await insertNudge({ team_id: teamB, trigger: "stalled", facts: { days_since_last_entry: 20 } });

    const a = await clients.founderA.from("nudges").select("id, team_id");
    expect(a.error).toBeNull();
    expect(a.data).toHaveLength(2);
    expect(a.data!.every((r) => r.team_id === teamA)).toBe(true);

    const b = await clients.founderB.from("nudges").select("id, team_id").eq("team_id", teamA);
    expect(b.error).toBeNull();
    expect(b.data).toEqual([]);
    const bAll = await clients.founderB.from("nudges").select("id, team_id");
    expect(bAll.data!.map((r) => r.team_id)).toEqual([teamB]);
  });

  it("founders see every column of their own nudges (no staff-only fields)", async () => {
    const row = await insertNudge({ team_id: teamA, trigger: "stalled", facts: { days_since_last_entry: 16 } });
    const { data } = await clients.founderA.from("nudges").select("*").eq("id", row.id).single();
    expect(Object.keys(data!).sort()).toEqual(Object.keys(row).sort());
  });

  it("staff and keshif see every team's nudges", async () => {
    await insertNudge({ team_id: teamA, trigger: "stalled", facts: {} });
    await insertNudge({ team_id: teamB, trigger: "stalled", facts: {} });
    await insertNudge({ team_id: teamC, trigger: "gate_soon", facts: {} });
    const all = (await admin.from("nudges").select("id")).data!.length;
    expect(all).toBe(3);
    for (const who of ["staff", "keshif"]) {
      const { data, error } = await clients[who].from("nudges").select("id");
      expect(error).toBeNull();
      expect(data, who).toHaveLength(all);
    }
  });

  it("reviewers see no nudges, conflicted or not", async () => {
    await insertNudge({ team_id: teamA, trigger: "stalled", facts: {} });
    await insertNudge({ team_id: teamB, trigger: "stalled", facts: {} });
    for (const who of ["reviewer", "conflicted"]) {
      const { data, error } = await clients[who].from("nudges").select("id");
      expect(error).toBeNull();
      expect(data, who).toEqual([]);
    }
  });

  it("no client can insert, update or delete nudges directly", async () => {
    const row = await insertNudge({ team_id: teamA, trigger: "stalled", facts: { days_since_last_entry: 16 } });
    for (const who of ["founderA", "staff", "keshif"]) {
      const db = clients[who];
      const ins = await db.from("nudges").insert({ team_id: teamA, trigger: "gate_soon", facts: {} });
      expectCode(ins.error, PERMISSION_DENIED);
      const upd = await db.from("nudges").update({ state: "acknowledged" }).eq("id", row.id);
      expectCode(upd.error, PERMISSION_DENIED);
      const upd2 = await db.from("nudges").update({ facts: { days_since_last_entry: 1 } }).eq("id", row.id);
      expectCode(upd2.error, PERMISSION_DENIED);
      const del = await db.from("nudges").delete().eq("id", row.id);
      expectCode(del.error, PERMISSION_DENIED);
    }
    const after = (await admin.from("nudges").select("*").eq("id", row.id).single()).data!;
    expect(after.state).toBe("open");
    expect(after.facts).toEqual({ days_since_last_entry: 16 });
    // Founder of team B cannot plant a meeting request on team A either.
    const forged = await clients.founderB
      .from("nudges")
      .insert({ team_id: teamA, trigger: "meeting_requested", requested_by: founderB });
    expectCode(forged.error, PERMISSION_DENIED);
  });

  it("no client can read or write nudge_digests", async () => {
    await admin.from("nudge_digests").insert({ sent_on: "2027-02-01", recipients: 1, teams: 1 });
    for (const who of ["founderA", "staff", "keshif", "reviewer"]) {
      const db = clients[who];
      const sel = await db.from("nudge_digests").select("sent_on");
      expectCode(sel.error, PERMISSION_DENIED);
      const ins = await db.from("nudge_digests").insert({ sent_on: "2027-02-02", recipients: 0, teams: 0 });
      expectCode(ins.error, PERMISSION_DENIED);
      const del = await db.from("nudge_digests").delete().eq("sent_on", "2027-02-01");
      expectCode(del.error, PERMISSION_DENIED);
    }
    expect((await admin.from("nudge_digests").select("sent_on")).data).toEqual([{ sent_on: "2027-02-01" }]);
  });
});

describe("request_meeting", () => {
  it("request_meeting uses the caller's own team and is idempotent", async () => {
    const one = await clients.founderA.rpc("request_meeting");
    expect(one.error).toBeNull();
    const two = await clients.founderA.rpc("request_meeting");
    expect(two.error).toBeNull();
    expect(two.data).toBe(one.data);
    const rows = await nudgesOf(teamA);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: one.data,
      team_id: teamA,
      trigger: "meeting_requested",
      state: "open",
      requested_by: founderA,
      facts: {},
    });
    // A team id from the client is not accepted: the function takes no arguments.
    const forged = await clients.founderA.rpc("request_meeting", { team: teamB });
    expect(forged.error).not.toBeNull();
    expect(await nudgesOf(teamB)).toEqual([]);
  });

  it("request_meeting refuses non-founders and founders without consent", async () => {
    for (const who of ["staff", "keshif", "reviewer", "conflicted", "founderNoConsent"]) {
      const r = await clients[who].rpc("request_meeting");
      expectCode(r.error, PERMISSION_DENIED);
    }
    expect((await admin.from("nudges").select("id")).data).toEqual([]);
  });

  it("request_meeting has a 24 h cooldown after a resolved request", async () => {
    const first = await clients.founderA.rpc("request_meeting");
    expect(first.error).toBeNull();
    const booked = await clients.staff.rpc("act_on_nudge", { nudge: first.data, action: "booked" });
    expect(booked.error).toBeNull();

    const again = await clients.founderA.rpc("request_meeting");
    expect(again.error).not.toBeNull();
    expect(again.error!.message).toContain("meeting_request_cooldown");
    expect((await nudgesOf(teamA)).filter((n) => n.state !== "resolved")).toEqual([]);

    const back = new Date(Date.now() - 25 * HOUR).toISOString();
    expect((await admin.from("nudges").update({ created_at: back }).eq("id", first.data)).error).toBeNull();
    const later = await clients.founderA.rpc("request_meeting");
    expect(later.error).toBeNull();
    expect(later.data).not.toBe(first.data);
    const active = (await nudgesOf(teamA)).filter((n) => n.state !== "resolved");
    expect(active.map((n) => n.id)).toEqual([later.data]);
  });
});

describe("act_on_nudge", () => {
  it("act_on_nudge is staff/keshif only", async () => {
    const row = await insertNudge({ team_id: teamA, trigger: "stalled", facts: {} });
    for (const who of ["founderA", "founderB", "reviewer", "conflicted"]) {
      for (const action of ["acknowledge", "snooze", "booked"]) {
        const r = await clients[who].rpc("act_on_nudge", { nudge: row.id, action });
        expectCode(r.error, PERMISSION_DENIED);
      }
    }
    expect((await nudgesOf(teamA))[0]).toMatchObject({ state: "open", acted_by: null, acted_at: null });

    const k = await clients.keshif.rpc("act_on_nudge", { nudge: row.id, action: "acknowledge" });
    expect(k.error).toBeNull();
    expect((await nudgesOf(teamA))[0]).toMatchObject({ state: "acknowledged", acted_by: keshif });
  });

  it("act_on_nudge snooze sets 7 days server-side and records the actor", async () => {
    const row = await insertNudge({ team_id: teamA, trigger: "stalled", facts: {} });
    const before = Date.now();
    // Extra arguments are not part of the signature: the snooze length cannot be chosen.
    const forged = await clients.staff.rpc("act_on_nudge", { nudge: row.id, action: "snooze", days: 365 });
    expect(forged.error).not.toBeNull();
    const r = await clients.staff.rpc("act_on_nudge", { nudge: row.id, action: "snooze" });
    expect(r.error).toBeNull();
    const n = (await nudgesOf(teamA))[0];
    expect(n.state).toBe("snoozed");
    expect(n.acted_by).toBe(staff);
    expect(n.acted_at).not.toBeNull();
    const until = Date.parse(n.snoozed_until);
    expect(Math.abs(until - (before + 7 * DAY))).toBeLessThan(5 * 60_000);
    expect(Math.abs(Date.parse(n.acted_at) - before)).toBeLessThan(5 * 60_000);
  });

  it("act_on_nudge booked resolves meeting_requested but keeps computed triggers active as booked", async () => {
    const req = await clients.founderA.rpc("request_meeting");
    const stalled = await insertNudge({ team_id: teamA, trigger: "stalled", facts: {} });
    expect((await clients.staff.rpc("act_on_nudge", { nudge: req.data, action: "booked" })).error).toBeNull();
    expect((await clients.staff.rpc("act_on_nudge", { nudge: stalled.id, action: "booked" })).error).toBeNull();
    const by = Object.fromEntries((await nudgesOf(teamA)).map((n) => [n.trigger, n]));
    expect(by.meeting_requested).toMatchObject({ state: "resolved", resolved_reason: "booked", acted_by: staff });
    expect(by.meeting_requested.resolved_at).not.toBeNull();
    expect(by.stalled).toMatchObject({ state: "booked", resolved_reason: null, acted_by: staff });

    // The cron keeps a booked computed nudge booked while its condition holds.
    await sync(teamA, [{ trigger: "stalled", facts: { days_since_last_entry: 17 } }]);
    const kept = (await nudgesOf(teamA)).find((n) => n.trigger === "stalled")!;
    expect(kept).toMatchObject({ state: "booked", facts: { days_since_last_entry: 17 } });
  });

  it("act_on_nudge release_booking sets booking_released_at on checklist_complete only", async () => {
    const cc = await insertNudge({ team_id: teamA, trigger: "checklist_complete", facts: {} });
    const r = await clients.staff.rpc("act_on_nudge", { nudge: cc.id, action: "release_booking" });
    expect(r.error).toBeNull();
    const n = (await nudgesOf(teamA))[0];
    expect(n.booking_released_at).not.toBeNull();
    expect(n.state).toBe("open");
    expect(n.acted_by).toBe(staff);
  });

  it("act_on_nudge rejects unknown actions, release_booking on non-checklist triggers, and resolved nudges", async () => {
    const stalled = await insertNudge({ team_id: teamA, trigger: "stalled", facts: {} });
    expectCode((await clients.staff.rpc("act_on_nudge", { nudge: stalled.id, action: "delete" })).error, INVALID_PARAM);
    expectCode((await clients.staff.rpc("act_on_nudge", { nudge: stalled.id, action: "resolve" })).error, INVALID_PARAM);
    expectCode(
      (await clients.staff.rpc("act_on_nudge", { nudge: stalled.id, action: "release_booking" })).error,
      INVALID_PARAM,
    );
    const resolved = await insertNudge({
      team_id: teamA,
      trigger: "gate_soon",
      facts: {},
      state: "resolved",
      resolved_at: new Date().toISOString(),
      resolved_reason: "condition_cleared",
    });
    expectCode((await clients.staff.rpc("act_on_nudge", { nudge: resolved.id, action: "acknowledge" })).error, NO_DATA);
    expectCode((await clients.staff.rpc("act_on_nudge", { nudge: NIL, action: "acknowledge" })).error, NO_DATA);
    // Nothing changed.
    const after = Object.fromEntries((await nudgesOf(teamA)).map((n) => [n.id, n]));
    expect(after[stalled.id]).toMatchObject({ state: "open", acted_by: null });
    expect(after[resolved.id]).toMatchObject({ state: "resolved", acted_by: null });
  });
});

describe("sync_team_nudges", () => {
  it("sync_team_nudges is service-role only", async () => {
    for (const who of ["founderA", "staff", "keshif", "reviewer"]) {
      const r = await clients[who].rpc("sync_team_nudges", {
        team: teamA,
        signals: [{ trigger: "stalled", facts: { days_since_last_entry: 16 } }],
      });
      expectCode(r.error, PERMISSION_DENIED);
    }
    expect(await nudgesOf(teamA)).toEqual([]);
  });

  it("sync_team_nudges opens, refreshes, reopens and auto-resolves", async () => {
    // 1. Open stalled and gate_soon.
    const s1 = await sync(teamA, [
      { trigger: "stalled", facts: { days_since_last_entry: 16 } },
      { trigger: "gate_soon", facts: { tier: 2, days_to_gate: 9, missing: 2, total: 3 } },
    ]);
    expect(s1).toEqual({ opened: 2, resolved: 0, reopened: 0 });
    expect((await nudgesOf(teamA)).map((n) => [n.trigger, n.state]).sort()).toEqual([
      ["gate_soon", "open"],
      ["stalled", "open"],
    ]);

    // 2. stalled still holds with new numbers; gate_soon cleared.
    const s2 = await sync(teamA, [{ trigger: "stalled", facts: { days_since_last_entry: 17 } }]);
    expect(s2).toEqual({ opened: 0, resolved: 1, reopened: 0 });
    let by = Object.fromEntries((await nudgesOf(teamA)).map((n) => [n.trigger, n]));
    expect(by.stalled).toMatchObject({ state: "open", facts: { days_since_last_entry: 17 } });
    expect(by.gate_soon).toMatchObject({ state: "resolved", resolved_reason: "condition_cleared" });

    // 3. A snooze that has run out goes back to open.
    expect((await clients.staff.rpc("act_on_nudge", { nudge: by.stalled.id, action: "snooze" })).error).toBeNull();
    const notYet = await sync(teamA, [{ trigger: "stalled", facts: { days_since_last_entry: 18 } }]);
    expect(notYet.reopened).toBe(0);
    expect((await nudgesOf(teamA)).find((n) => n.trigger === "stalled")!.state).toBe("snoozed");
    await admin
      .from("nudges")
      .update({ snoozed_until: new Date(Date.now() - 60_000).toISOString() })
      .eq("id", by.stalled.id);
    const s3 = await sync(teamA, [{ trigger: "stalled", facts: { days_since_last_entry: 25 } }]);
    expect(s3).toEqual({ opened: 0, resolved: 0, reopened: 1 });
    by = Object.fromEntries((await nudgesOf(teamA)).filter((n) => n.state !== "resolved").map((n) => [n.trigger, n]));
    expect(by.stalled).toMatchObject({ state: "open", snoozed_until: null, facts: { days_since_last_entry: 25 } });

    // 4. An empty array resolves every computed nudge and leaves meeting_requested alone.
    const req = await clients.founderA.rpc("request_meeting");
    expect(req.error).toBeNull();
    const s4 = await sync(teamA, []);
    expect(s4.resolved).toBe(1);
    const active = (await nudgesOf(teamA)).filter((n) => n.state !== "resolved");
    expect(active.map((n) => n.trigger)).toEqual(["meeting_requested"]);
    expect(active[0].id).toBe(req.data);

    // Other teams are untouched throughout.
    expect(await nudgesOf(teamB)).toEqual([]);
  });

  it("sync_team_nudges rejects meeting_requested and non-number facts", async () => {
    const mr = await admin.rpc("sync_team_nudges", {
      team: teamA,
      signals: [{ trigger: "meeting_requested", facts: { days_since_asked: 0 } }],
    });
    expectCode(mr.error, INVALID_PARAM);
    const unknown = await admin.rpc("sync_team_nudges", { team: teamA, signals: [{ trigger: "ready", facts: {} }] });
    expectCode(unknown.error, INVALID_PARAM);
    const notArray = await admin.rpc("sync_team_nudges", { team: teamA, signals: { trigger: "stalled" } });
    expectCode(notArray.error, INVALID_PARAM);
    for (const facts of [{ days_since_last_entry: "16" }, { note: "founder text" }, { nested: { a: 1 } }, { list: ["x"] }, { ok: true }]) {
      const r = await admin.rpc("sync_team_nudges", { team: teamA, signals: [{ trigger: "stalled", facts }] });
      expectCode(r.error, CHECK_VIOLATION);
    }
    expect(await nudgesOf(teamA)).toEqual([]);
    // Numbers and null are fine.
    await sync(teamA, [{ trigger: "checklist_complete", facts: { tier: 5, met: 1, total: 1, days_to_gate: null } }]);
    expect(await nudgesOf(teamA)).toHaveLength(1);
  });

  it("facts rejects an array of numbers too (numbers only means scalars)", async () => {
    // Lax-mode jsonpath unwraps arrays, so `$.* ? (@.type() ...)` lets [1] through.
    // The check needs `strict $.*`. See P2-test-findings.md.
    const r = await admin.rpc("sync_team_nudges", {
      team: teamA,
      signals: [{ trigger: "stalled", facts: { list: [1, 2] } }],
    });
    expectCode(r.error, CHECK_VIOLATION);
  });

  it("facts check also holds for a direct service-role insert", async () => {
    await expect(
      insertNudge({ team_id: teamA, trigger: "stalled", facts: { days_since_last_entry: "a note" } }),
    ).rejects.toThrow();
    await expect(insertNudge({ team_id: teamA, trigger: "stalled", facts: [1, 2] })).rejects.toThrow();
  });
});

describe("constraints", () => {
  it("one active nudge per team per trigger", async () => {
    await insertNudge({ team_id: teamA, trigger: "stalled", facts: {} });
    const dup = await admin.from("nudges").insert({ team_id: teamA, trigger: "stalled", facts: {}, state: "acknowledged" });
    expectCode(dup.error, UNIQUE_VIOLATION);
    // Another team, or another trigger, is fine.
    await insertNudge({ team_id: teamB, trigger: "stalled", facts: {} });
    await insertNudge({ team_id: teamA, trigger: "gate_soon", facts: {} });

    // A resolved one plus a new active one is fine.
    await insertNudge({
      team_id: teamC,
      trigger: "stalled",
      facts: {},
      state: "resolved",
      resolved_at: new Date().toISOString(),
      resolved_reason: "condition_cleared",
    });
    await insertNudge({ team_id: teamC, trigger: "stalled", facts: {} });
    expect(await nudgesOf(teamC)).toHaveLength(2);

    // request_meeting twice still gives one active row.
    await clients.founderA.rpc("request_meeting");
    await clients.founderA.rpc("request_meeting");
    expect((await nudgesOf(teamA)).filter((n) => n.trigger === "meeting_requested")).toHaveLength(1);
  });

  it("state check constraints hold", async () => {
    const bad: Record<string, unknown>[] = [
      { state: "snoozed" },
      { state: "open", snoozed_until: new Date().toISOString() },
      { state: "resolved" },
      { state: "resolved", resolved_at: new Date().toISOString() },
      { state: "resolved", resolved_reason: "booked" },
      { state: "open", resolved_at: new Date().toISOString(), resolved_reason: "booked" },
      { state: "resolved", resolved_at: new Date().toISOString(), resolved_reason: "because" },
      { state: "done" },
      { trigger: "ready" },
      { trigger: "stalled", requested_by: founderA },
      { trigger: "stalled", booking_released_at: new Date().toISOString() },
    ];
    for (const over of bad) {
      const { error } = await admin.from("nudges").insert({ team_id: teamA, trigger: "stalled", facts: {}, ...over });
      expectCode(error, CHECK_VIOLATION);
    }
    expect(await nudgesOf(teamA)).toEqual([]);
  });

  it("no nudge function changes teams.tier", async () => {
    const before = await tiers();
    const req = await clients.founderA.rpc("request_meeting");
    await clients.staff.rpc("act_on_nudge", { nudge: req.data, action: "acknowledge" });
    await sync(teamA, [{ trigger: "checklist_complete", facts: { tier: 2, met: 3, total: 3, days_to_gate: 9 } }]);
    const cc = (await nudgesOf(teamA)).find((n) => n.trigger === "checklist_complete")!;
    for (const action of ["release_booking", "acknowledge", "snooze", "booked"]) {
      expect((await clients.staff.rpc("act_on_nudge", { nudge: cc.id, action })).error, action).toBeNull();
    }
    await clients.staff.rpc("act_on_nudge", { nudge: req.data, action: "booked" });
    await sync(teamA, []);
    await sync(teamB, [{ trigger: "gate_soon", facts: { tier: 2, days_to_gate: 0, missing: 3, total: 3 } }]);
    expect(await tiers()).toEqual(before);
  });

  it("deleting a team cascades its nudges", async () => {
    const t = (await admin.from("teams").insert({ name: "Doomed" }).select("id").single()).data!.id as string;
    await sync(t, [{ trigger: "stalled", facts: { days_since_last_entry: 30 } }]);
    expect(await nudgesOf(t)).toHaveLength(1);
    expect((await admin.from("teams").delete().eq("id", t)).error).toBeNull();
    expect(await nudgesOf(t)).toEqual([]);
  });
});
