import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { adminClient, asUser, createTestUser } from "../db/helpers";

/** Shared setup for the GitHub tests: a team with one consented founder. */

export type TeamSetup = { teamId: string; founderId: string; ctx: Ctx };

export async function makeTeam(name = "Test Team"): Promise<TeamSetup> {
  const admin = adminClient();
  const t = await admin.from("teams").insert({ name }).select("id").single();
  if (t.error) throw new Error(t.error.message);
  const founderId = (await createTestUser("founder", { teamId: t.data.id })).id;
  const c = await admin.from("profiles").update({ consented_at: new Date().toISOString() }).eq("id", founderId);
  if (c.error) throw new Error(c.error.message);
  const ctx = await ctxFromClient(await asUser(founderId));
  return { teamId: t.data.id as string, founderId, ctx };
}

export async function runsOf(teamId: string) {
  const { data } = await adminClient().from("intake_runs").select("*").eq("team_id", teamId).order("started_at");
  return data ?? [];
}
