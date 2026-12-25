import { createClient, type PostgrestError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Postgres "insufficient_privilege": raised both for missing GRANTs and for
// "new row violates row-level security policy". Asserting this code (rather than
// any error) keeps the error tests from passing on a missing table or a typo.
const PERMISSION_DENIED = "42501";

const ALL_TABLES = [
  "recordings",
  "team_secrets",
  "profiles",
  "teams",
  "team_members",
  "conflicts",
  "interviews",
  "experiments",
  "metric_points",
  "decisions",
  "spend_entries",
  "intake_runs",
  "intake_connections",
  "intake_webhook_events",
  "github_installations",
  "github_weekly_counts",
  "github_sync_state",
];

let teamA: string;
let teamB: string;
let interviewA: string;
let interviewB: string;

function expectPermissionDenied(error: PostgrestError | null) {
  expect(error, "expected a permission error").not.toBeNull();
  expect(error!.code).toBe(PERMISSION_DENIED);
}

async function adminInterview(id: string) {
  const { data, error } = await adminClient().from("interviews").select("*").eq("id", id).single();
  expect(error).toBeNull();
  return data!;
}

async function adminTeam(id: string) {
  const { data, error } = await adminClient().from("teams").select("*").eq("id", id).single();
  expect(error).toBeNull();
  return data!;
}

async function adminInterviewCount(teamId: string) {
  const { count, error } = await adminClient()
    .from("interviews")
    .select("*", { count: "exact", head: true })
    .eq("team_id", teamId);
  expect(error).toBeNull();
  return count;
}

describe("row-level security", () => {
  beforeEach(async () => {
    await resetDb();
    const admin = adminClient();

    const teams = await admin
      .from("teams")
      .insert([{ name: "Team A" }, { name: "Team B" }])
      .select("id, name");
    expect(teams.error).toBeNull();
    teamA = teams.data!.find((t) => t.name === "Team A")!.id;
    teamB = teams.data!.find((t) => t.name === "Team B")!.id;

    const interviews = await admin
      .from("interviews")
      .insert([
        { team_id: teamA, held_on: "2026-01-05", person: "Alice", notes: "A notes" },
        { team_id: teamB, held_on: "2026-01-06", person: "Bob", notes: "B notes" },
      ])
      .select("id, team_id");
    expect(interviews.error).toBeNull();
    interviewA = interviews.data!.find((i) => i.team_id === teamA)!.id;
    interviewB = interviews.data!.find((i) => i.team_id === teamB)!.id;
  });

  it("founder A cannot read team B interviews", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const teamBRows = await client.from("interviews").select("id").eq("team_id", teamB);
    expect(teamBRows.error).toBeNull();
    expect(teamBRows.data).toHaveLength(0);

    // Control: the same client does see its own team's interview.
    const all = await client.from("interviews").select("id");
    expect(all.error).toBeNull();
    expect(all.data!.map((r) => r.id)).toEqual([interviewA]);
  });

  it("a founder cannot move their own row to another team by updating team_id", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const { data, error } = await client
      .from("interviews")
      .update({ team_id: teamB })
      .eq("id", interviewA)
      .select();
    // WITH CHECK (is_team_member(team_id)) rejects the new team.
    expect(error?.code).toBe("42501");
    expect(data).toBeNull();
    const row = await adminClient().from("interviews").select("team_id").eq("id", interviewA).single();
    expect(row.data!.team_id).toBe(teamA);
  });

  it("founder A cannot insert a row for team B", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const { error } = await client
      .from("interviews")
      .insert({ team_id: teamB, held_on: "2026-02-01", person: "Mallory", notes: "n" });
    expectPermissionDenied(error);
    expect(await adminInterviewCount(teamB)).toBe(1);

    // Control: inserting for their own team works.
    const own = await client
      .from("interviews")
      .insert({ team_id: teamA, held_on: "2026-02-01", person: "Carol", notes: "n" });
    expect(own.error).toBeNull();
    expect(await adminInterviewCount(teamA)).toBe(2);
  });

  it("staff can read both teams", async () => {
    const staff = await createTestUser("staff");
    const client = await asUser(staff.id);
    const { data, error } = await client.from("interviews").select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
  });

  it("keshif can read both teams", async () => {
    const keshif = await createTestUser("keshif");
    const client = await asUser(keshif.id);
    const { data, error } = await client.from("interviews").select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
  });

  it("staff cannot update a founder's interview", async () => {
    const staff = await createTestUser("staff");
    const client = await asUser(staff.id);

    const { data, error } = await client
      .from("interviews")
      .update({ notes: "edited by staff" })
      .eq("id", interviewA)
      .select();
    expect(error).toBeNull();
    expect(data).toHaveLength(0);
    expect((await adminInterview(interviewA)).notes).toBe("A notes");
  });

  it("reviewer with a conflict on team B sees only team A", async () => {
    const reviewer = await createTestUser("reviewer");
    const conflict = await adminClient()
      .from("conflicts")
      .insert({ reviewer_id: reviewer.id, team_id: teamB });
    expect(conflict.error).toBeNull();
    const client = await asUser(reviewer.id);

    const interviews = await client.from("interviews").select("id");
    expect(interviews.error).toBeNull();
    expect(interviews.data!.map((r) => r.id)).toEqual([interviewA]);

    const teams = await client.from("teams").select("id");
    expect(teams.error).toBeNull();
    expect(teams.data!.map((r) => r.id)).toEqual([teamA]);
  });

  it("a user with no team membership sees nothing", async () => {
    const loner = await createTestUser("founder");
    const client = await asUser(loner.id);

    const interviews = await client.from("interviews").select("id");
    expect(interviews.error).toBeNull();
    expect(interviews.data).toHaveLength(0);

    const teams = await client.from("teams").select("id");
    expect(teams.error).toBeNull();
    expect(teams.data).toHaveLength(0);
  });

  it("founder cannot change their team's tier", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const { data, error } = await client.from("teams").update({ tier: 3 }).eq("id", teamA).select();
    // The column grant (llc_formed, showcase_notes only) rejects the statement outright.
    expect(error?.code).toBe(PERMISSION_DENIED);
    expect(data).toBeNull();
    expect((await adminTeam(teamA)).tier).toBe(1);
  });

  it("founder can mark their own team llc_formed", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const { data, error } = await client
      .from("teams")
      .update({ llc_formed: true })
      .eq("id", teamA)
      .select("id, llc_formed");
    expect(error).toBeNull();
    expect(data).toEqual([{ id: teamA, llc_formed: true }]);
    expect((await adminTeam(teamA)).llc_formed).toBe(true);
  });

  it("founder cannot mark another team llc_formed", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const { data, error } = await client
      .from("teams")
      .update({ llc_formed: true })
      .eq("id", teamB)
      .select();
    expect(error).toBeNull();
    expect(data).toHaveLength(0);
    expect((await adminTeam(teamB)).llc_formed).toBe(false);
  });

  it("founder cannot change their own profile role", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const { data, error } = await client
      .from("profiles")
      .update({ role: "staff" })
      .eq("id", founder.id)
      .select();
    // Clients have no UPDATE privilege on profiles at all.
    expect(error?.code).toBe(PERMISSION_DENIED);
    expect(data).toBeNull();

    const profile = await adminClient().from("profiles").select("role").eq("id", founder.id).single();
    expect(profile.error).toBeNull();
    expect(profile.data!.role).toBe("founder");
  });

  it("founder cannot add themselves to another team", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const { error } = await client.from("team_members").insert({ team_id: teamB, user_id: founder.id });
    expectPermissionDenied(error);

    const rows = await adminClient().from("team_members").select("team_id").eq("user_id", founder.id);
    expect(rows.error).toBeNull();
    expect(rows.data!.map((r) => r.team_id)).toEqual([teamA]);
  });

  it("founder A cannot update or delete team B interviews", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const upd = await client.from("interviews").update({ notes: "x" }).eq("id", interviewB).select();
    expect(upd.error).toBeNull();
    expect(upd.data).toHaveLength(0);

    const del = await client.from("interviews").delete().eq("id", interviewB).select();
    expect(del.error).toBeNull();
    expect(del.data).toHaveLength(0);

    expect((await adminInterview(interviewB)).notes).toBe("B notes");
  });

  it("founder cannot link a decision to another team's experiment", async () => {
    const admin = adminClient();
    const exps = await admin
      .from("experiments")
      .insert([
        { team_id: teamA, hypothesis: "A hyp", test: "A test", success_bar: "A bar" },
        { team_id: teamB, hypothesis: "B hyp", test: "B test", success_bar: "B bar" },
      ])
      .select("id, team_id");
    expect(exps.error).toBeNull();
    const expA = exps.data!.find((e) => e.team_id === teamA)!.id;
    const expB = exps.data!.find((e) => e.team_id === teamB)!.id;

    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);

    const bad = await client
      .from("decisions")
      .insert({ team_id: teamA, experiment_id: expB, outcome: "persist", reason: "r" });
    expectPermissionDenied(bad.error);

    // Control: linking to their own team's experiment works.
    const good = await client
      .from("decisions")
      .insert({ team_id: teamA, experiment_id: expA, outcome: "persist", reason: "r" });
    expect(good.error).toBeNull();

    const rows = await admin.from("decisions").select("experiment_id");
    expect(rows.error).toBeNull();
    expect(rows.data!.map((r) => r.experiment_id)).toEqual([expA]);
  });

  it("anon client sees no rows", async () => {
    // Populate profiles and team_members too, so an empty result there means something.
    await createTestUser("founder", { teamId: teamA });
    const url = process.env.SUPABASE_URL!;
    const anonKey = process.env.SUPABASE_ANON_KEY!;
    const anon = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    for (const table of ALL_TABLES) {
      const { data, error } = await anon.from(table).select("*");
      // Either denied outright or an empty result; never a "table not found" error.
      if (error) expect(error.code, `anon select ${table}`).toBe(PERMISSION_DENIED);
      else expect(data, `anon select ${table}`).toHaveLength(0);
    }

    const insert = await anon
      .from("interviews")
      .insert({ team_id: teamA, held_on: "2026-02-01", person: "Anon", notes: "n" });
    expectPermissionDenied(insert.error);
    expect(await adminInterviewCount(teamA)).toBe(1);
  });
});
