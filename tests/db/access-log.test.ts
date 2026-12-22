import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { getTeamData } from "@/lib/data/teamData";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

let teamA: string;
let teamB: string;
let founderA: string;
let founderB: string;
let staff: string;

beforeEach(async () => {
  await resetDb();
  const admin = adminClient();
  const a = await admin.from("teams").insert({ name: "Team A" }).select("id").single();
  const b = await admin.from("teams").insert({ name: "Team B" }).select("id").single();
  if (a.error || b.error) throw new Error("team seed failed");
  teamA = a.data.id;
  teamB = b.data.id;
  founderA = (await createTestUser("founder", { teamId: teamA })).id;
  founderB = (await createTestUser("founder", { teamId: teamB })).id;
  staff = (await createTestUser("staff", { name: "Sam Staff" })).id;
  await getTeamData(await ctxFromClient(await asUser(staff)), teamA);
});

describe("team_access_log", () => {
  it("a founder sees names and roles for their own team, never emails", async () => {
    const db = await asUser(founderA);
    const { data, error } = await db.rpc("team_access_log", { team: teamA });
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ what: "team_data", reader_name: "Sam Staff", reader_role: "staff" });
    expect(Object.keys(data[0]).sort()).toEqual(["at", "reader_name", "reader_role", "what"]);
  });

  it("a founder of another team gets zero rows", async () => {
    const db = await asUser(founderB);
    const { data, error } = await db.rpc("team_access_log", { team: teamA });
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("founders still cannot read staff profiles directly", async () => {
    const db = await asUser(founderA);
    const { data } = await db.from("profiles").select("id").eq("id", staff);
    expect(data).toEqual([]);
  });

  it("anon cannot execute it", async () => {
    const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false },
    });
    const { data, error } = await anon.rpc("team_access_log", { team: teamA });
    expect(error?.code).toBe("42501");
    expect(data).toBeNull();
  });
});
