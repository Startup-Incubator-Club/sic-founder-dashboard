import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromBearer } from "@/lib/mcp/auth";
import { adminClient, asUser, createTestUser, oauthTokenFor, resetDb } from "../db/helpers";

const admin = adminClient();
let teamA: string;

beforeEach(async () => {
  await resetDb();
  const t = await admin.from("teams").insert({ name: "Team A" }).select("id").single();
  teamA = t.data!.id as string;
});

describe("ctxFromBearer", { timeout: 60_000 }, () => {
  it("accepts a founder token and returns their team", async () => {
    const f = await createTestUser("founder", { teamId: teamA });
    const r = await ctxFromBearer(await oauthTokenFor(f.id));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.teamId).toBe(teamA);
    expect(r.ctx.userId).toBe(f.id);
    expect(r.ctx.role).toBe("founder");
    // The ctx reads as the founder, through RLS.
    const own = await r.ctx.db.from("teams").select("name");
    expect(own.data).toEqual([{ name: "Team A" }]);
  });

  it.each(["staff", "keshif", "reviewer"] as const)("refuses a %s connector token with not_founder", async (role) => {
    const u = await createTestUser(role);
    expect(await ctxFromBearer(await oauthTokenFor(u.id))).toEqual({ ok: false, reason: "not_founder" });
  });

  it("refuses a staff dashboard session token with not_founder too", async () => {
    const u = await createTestUser("staff");
    const token = (await (await asUser(u.id)).auth.getSession()).data.session!.access_token;
    expect(await ctxFromBearer(token)).toEqual({ ok: false, reason: "not_founder" });
  });

  it("refuses a bad token with invalid", async () => {
    expect(await ctxFromBearer("not.a.jwt")).toEqual({ ok: false, reason: "invalid" });
    expect(await ctxFromBearer("")).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses a founder with no team with no_team", async () => {
    const f = await createTestUser("founder");
    expect(await ctxFromBearer(await oauthTokenFor(f.id))).toEqual({ ok: false, reason: "no_team" });
  });

  it("re-reads team and role on every call", async () => {
    const f = await createTestUser("founder", { teamId: teamA });
    const token = await oauthTokenFor(f.id);
    expect((await ctxFromBearer(token)).ok).toBe(true);
    await admin.from("team_members").delete().eq("user_id", f.id);
    expect(await ctxFromBearer(token)).toEqual({ ok: false, reason: "no_team" });
    await admin.from("team_members").insert({ team_id: teamA, user_id: f.id });
    await admin.from("profiles").update({ role: "staff" }).eq("id", f.id);
    expect(await ctxFromBearer(token)).toEqual({ ok: false, reason: "not_founder" });
  });
});
