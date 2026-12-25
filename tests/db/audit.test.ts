import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { getTeamData, listAccessLog } from "@/lib/data/teamData";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

const PERMISSION_DENIED = "42501";

let teamA: string;
let teamB: string;

async function ctxFor(userId: string): Promise<Ctx> {
  return ctxFromClient(await asUser(userId));
}

async function auditRows(teamId: string) {
  const { data, error } = await adminClient().from("audit_log").select("*").eq("team_id", teamId);
  if (error) throw new Error(error.message);
  return data ?? [];
}

beforeEach(async () => {
  await resetDb();
  const admin = adminClient();
  const a = await admin.from("teams").insert({ name: "Team A" }).select("id").single();
  const b = await admin.from("teams").insert({ name: "Team B" }).select("id").single();
  if (a.error || b.error) throw new Error("team seed failed");
  teamA = a.data.id;
  teamB = b.data.id;
  await admin.from("interviews").insert({ team_id: teamA, held_on: "2026-01-01", person: "Pat", notes: "Notes" });
});

describe("audit log", () => {
  it("staff read of a team writes one audit row", async () => {
    const staff = await createTestUser("staff");
    const data = await getTeamData(await ctxFor(staff.id), teamA);
    expect(data.team.id).toBe(teamA);
    expect(data.interviews).toHaveLength(1);
    const rows = await auditRows(teamA);
    expect(rows).toHaveLength(1);
    expect(rows[0].reader_id).toBe(staff.id);
    expect(rows[0].what).toBe("team_data");
  });

  it("founder read of own team writes no audit row", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const data = await getTeamData(await ctxFor(founder.id), teamA);
    expect(data.team.id).toBe(teamA);
    expect(await auditRows(teamA)).toHaveLength(0);
  });

  it("founder can list who accessed their team", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const staff = await createTestUser("staff");
    await getTeamData(await ctxFor(staff.id), teamA);
    const log = await listAccessLog(await ctxFor(founder.id), teamA);
    expect(log).toHaveLength(1);
    expect(log[0].reader_id).toBe(staff.id);
  });

  it("founder cannot list another team's access log", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const staff = await createTestUser("staff");
    await getTeamData(await ctxFor(staff.id), teamB);
    expect(await auditRows(teamB)).toHaveLength(1);
    expect(await listAccessLog(await ctxFor(founder.id), teamB)).toEqual([]);
  });

  it("audit_log rows cannot be updated or deleted", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const staff = await createTestUser("staff");
    await getTeamData(await ctxFor(staff.id), teamA);
    const before = await auditRows(teamA);
    expect(before).toHaveLength(1);

    for (const id of [founder.id, staff.id]) {
      const db = await asUser(id);
      const upd = await db.from("audit_log").update({ what: "tampered" }).eq("team_id", teamA).select();
      if (upd.error) expect(upd.error.code).toBe(PERMISSION_DENIED);
      else expect(upd.data).toHaveLength(0);
      const del = await db.from("audit_log").delete().eq("team_id", teamA).select();
      if (del.error) expect(del.error.code).toBe(PERMISSION_DENIED);
      else expect(del.data).toHaveLength(0);
    }

    const adminUpd = await adminClient()
      .from("audit_log")
      .update({ what: "tampered" })
      .eq("team_id", teamA);
    expect(adminUpd.error, "service-role update must hit the trigger").not.toBeNull();

    expect(await auditRows(teamA)).toEqual(before);
  });

  it("conflicted reviewer read of a team throws and writes no audit row", async () => {
    const reviewer = await createTestUser("reviewer");
    await adminClient().from("conflicts").insert({ reviewer_id: reviewer.id, team_id: teamA });
    await expect(getTeamData(await ctxFor(reviewer.id), teamA)).rejects.toThrow();
    expect(await auditRows(teamA)).toHaveLength(0);
  });
});
