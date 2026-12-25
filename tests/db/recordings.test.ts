import { beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadTeamData } from "@/lib/data/teamData";
import { adminClient, asToken, asUser, createTestUser, oauthTokenFor, resetDb } from "./helpers";

const admin = adminClient();
const PERMISSION_DENIED = "42501";
let teamA: string;
let teamB: string;
let founderA: { id: string };
let founderB: { id: string };
let dbA: SupabaseClient;
let dbB: SupabaseClient;

const recording = (teamId: string, by: string, extra: Record<string, unknown> = {}) => ({
  team_id: teamId,
  created_by: by,
  mime_type: "audio/webm",
  duration_seconds: 60,
  consent_at: new Date().toISOString(),
  ...extra,
});

async function recordingIn(teamId: string, by: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await admin.from("recordings").insert(recording(teamId, by, extra)).select("id").single();
  if (r.error) throw new Error(r.error.message);
  return r.data.id as string;
}

const audio = () => new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });

beforeEach(async () => {
  await resetDb();
  const teams = await admin.from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
  if (teams.error) throw new Error(teams.error.message);
  teamA = teams.data.find((t) => t.name === "Team A")!.id;
  teamB = teams.data.find((t) => t.name === "Team B")!.id;
  founderA = await createTestUser("founder", { teamId: teamA });
  founderB = await createTestUser("founder", { teamId: teamB });
  dbA = await asUser(founderA.id);
  dbB = await asUser(founderB.id);
});

describe("recordings", { timeout: 60_000 }, () => {
  it("a founder inserts and reads their team's recording", async () => {
    const ins = await dbA.from("recordings").insert(recording(teamA, founderA.id, { title: "Coffee with Priya" })).select("id").single();
    expect(ins.error).toBeNull();
    const rows = await dbA.from("recordings").select("title, status");
    expect(rows.data).toEqual([{ title: "Coffee with Priya", status: "uploading" }]);
    const upd = await dbA.from("recordings").update({ title: "Priya" }).eq("id", ins.data!.id).select("id");
    expect(upd.data).toHaveLength(1);
    const del = await dbA.from("recordings").delete().eq("id", ins.data!.id).select("id");
    expect(del.data).toHaveLength(1);
  });

  it("a founder cannot save a recording as someone else", async () => {
    const r = await dbA.from("recordings").insert(recording(teamA, founderB.id));
    expect(r.error?.code).toBe(PERMISSION_DENIED);
  });

  it.each(["staff", "keshif", "reviewer"] as const)("%s reads no recordings, even with a transcript", async (role) => {
    await recordingIn(teamA, founderA.id, { transcript: "SECRET-TRANSCRIPT", status: "ready" });
    const u = await createTestUser(role);
    const rows = await (await asUser(u.id)).from("recordings").select("*");
    expect(rows.data ?? []).toEqual([]);
  });

  it("a founder of team B reads, changes and deletes none of team A's", async () => {
    const id = await recordingIn(teamA, founderA.id, { transcript: "A's words", status: "ready" });
    expect((await dbB.from("recordings").select("*")).data).toEqual([]);
    expect((await dbB.from("recordings").update({ title: "x" }).eq("id", id).select("id")).data).toEqual([]);
    expect((await dbB.from("recordings").delete().eq("id", id).select("id")).data).toEqual([]);
    expect((await dbB.from("recordings").insert(recording(teamA, founderB.id))).error?.code).toBe(PERMISSION_DENIED);
    expect((await admin.from("recordings").select("title").eq("id", id).single()).data).toEqual({ title: null });
  });

  it("a founder's connector token reads their own recordings; a staff connector token reads none", async () => {
    await recordingIn(teamA, founderA.id);
    expect((await asToken(await oauthTokenFor(founderA.id)).from("recordings").select("team_id")).data).toEqual([{ team_id: teamA }]);
    const s = await createTestUser("staff");
    expect((await asToken(await oauthTokenFor(s.id)).from("recordings").select("*")).data ?? []).toEqual([]);
  });

  it("refuses a link to another team's interview", async () => {
    const other = await admin.from("interviews").insert({ team_id: teamB, held_on: "2026-02-01", person: "P", notes: "n" }).select("id").single();
    const id = await recordingIn(teamA, founderA.id);
    const r = await dbA.from("recordings").update({ interview_id: other.data!.id }).eq("id", id);
    expect(r.error?.code).toBe(PERMISSION_DENIED);
  });

  it("checks type, length and text sizes", async () => {
    for (const bad of [{ mime_type: "audio/ogg" }, { duration_seconds: 0 }, { duration_seconds: 3601 }, { title: "t".repeat(201) }, { status: "done" }, { error_code: "oops" }]) {
      const r = await dbA.from("recordings").insert(recording(teamA, founderA.id, bad));
      expect(r.error?.code, JSON.stringify(bad)).toBe("23514");
    }
  });

  it("no client can read team_secrets", async () => {
    const ins = await admin.from("team_secrets").insert({ team_id: teamA, source: "deepgram", ciphertext: "x", key_id: "k1" });
    expect(ins.error).toBeNull();
    const r = await dbA.from("team_secrets").select("*");
    expect(r.error?.code).toBe(PERMISSION_DENIED);
    expect((await dbA.from("team_secrets").insert({ team_id: teamA, source: "deepgram", ciphertext: "y", key_id: "k" })).error?.code).toBe(PERMISSION_DENIED);
  });

  it("team_has_transcribe_key is true only for the team's own founders, once a key is stored", async () => {
    expect((await dbA.rpc("team_has_transcribe_key", { p_team: teamA })).data).toBe(false);
    await admin.from("team_secrets").insert({ team_id: teamA, source: "deepgram", ciphertext: "x", key_id: "k1" });
    expect((await dbA.rpc("team_has_transcribe_key", { p_team: teamA })).data).toBe(true);
    expect((await dbB.rpc("team_has_transcribe_key", { p_team: teamA })).data).toBe(false);
    const s = await createTestUser("staff");
    expect((await (await asUser(s.id)).rpc("team_has_transcribe_key", { p_team: teamA })).data).toBe(false);
  });

  it("a founder uploads audio only into their own team's folder, and only audio", async () => {
    const own = await dbA.storage.from("recordings").upload(`${teamA}/a.webm`, audio(), { contentType: "audio/webm" });
    expect(own.error).toBeNull();
    const other = await dbA.storage.from("recordings").upload(`${teamB}/x.webm`, audio(), { contentType: "audio/webm" });
    expect(other.error).not.toBeNull();
    const junk = await dbA.storage.from("recordings").upload(`${teamA}/x.txt`, new Blob(["hi"]), { contentType: "text/plain" });
    expect(junk.error).not.toBeNull();
    const notUuid = await dbA.storage.from("recordings").upload(`not-a-team/x.webm`, audio(), { contentType: "audio/webm" });
    expect(notUuid.error).not.toBeNull();
  });

  it("nobody else can read or delete a team's audio", async () => {
    await dbA.storage.from("recordings").upload(`${teamA}/a.webm`, audio(), { contentType: "audio/webm" });
    expect((await dbA.storage.from("recordings").createSignedUrl(`${teamA}/a.webm`, 60)).error).toBeNull();
    const s = await createTestUser("staff");
    for (const db of [dbB, await asUser(s.id)]) {
      expect((await db.storage.from("recordings").createSignedUrl(`${teamA}/a.webm`, 60)).error).not.toBeNull();
      await db.storage.from("recordings").remove([`${teamA}/a.webm`]);
    }
    expect((await dbA.storage.from("recordings").download(`${teamA}/a.webm`)).error).toBeNull();
    expect((await dbA.storage.from("recordings").remove([`${teamA}/a.webm`])).data).toHaveLength(1);
  });

  it("gate snapshots carry no recordings (the snapshot is loadTeamData's output)", async () => {
    await recordingIn(teamA, founderA.id, { transcript: "SECRET-TRANSCRIPT", status: "ready" });
    const data = await loadTeamData(admin, teamA);
    expect(Object.keys(data)).not.toContain("recordings");
    expect(JSON.stringify(data)).not.toContain("SECRET-TRANSCRIPT");
  });
});
