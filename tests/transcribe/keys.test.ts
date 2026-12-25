import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { loadTeamKey, removeTeamKey, saveTeamKey, teamHasKey } from "@/lib/transcribe/keys";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
const KEY = "dg_" + "a1b2c3d4".repeat(5);
let teamA: string;
let teamB: string;
let ctxA: Ctx;
let ctxB: Ctx;

beforeEach(async () => {
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  await resetDb();
  const teams = await admin.from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
  teamA = teams.data!.find((t) => t.name === "Team A")!.id;
  teamB = teams.data!.find((t) => t.name === "Team B")!.id;
  ctxA = await ctxFromClient(await asUser((await createTestUser("founder", { teamId: teamA })).id));
  ctxB = await ctxFromClient(await asUser((await createTestUser("founder", { teamId: teamB })).id));
});
afterEach(() => vi.unstubAllEnvs());

describe("team Deepgram key", { timeout: 60_000 }, () => {
  it("save, then teamHasKey is true and loadTeamKey round-trips the plaintext", async () => {
    expect(await teamHasKey(ctxA, teamA)).toBe(false);
    await saveTeamKey(ctxA, teamA, `  ${KEY}  `);
    expect(await teamHasKey(ctxA, teamA)).toBe(true);
    expect(await loadTeamKey(teamA)).toBe(KEY);
    const row = (await admin.from("team_secrets").select("ciphertext, key_id, updated_by").eq("team_id", teamA).single()).data!;
    expect(row.ciphertext).not.toContain(KEY);
    expect(row.updated_by).toBe(ctxA.userId);
  });

  it("saving again replaces the key", async () => {
    await saveTeamKey(ctxA, teamA, KEY);
    await saveTeamKey(ctxA, teamA, KEY.replace("dg_", "xx_"));
    expect(await loadTeamKey(teamA)).toBe(KEY.replace("dg_", "xx_"));
  });

  it("a key stored for one team does not decrypt as another team's", async () => {
    await saveTeamKey(ctxA, teamA, KEY);
    const row = (await admin.from("team_secrets").select("*").eq("team_id", teamA).single()).data!;
    await admin.from("team_secrets").insert({ ...row, team_id: teamB });
    await expect(loadTeamKey(teamB)).rejects.toThrow(/could not be decrypted/);
  });

  it("a founder of another team gets an error, and nothing is saved", async () => {
    await expect(saveTeamKey(ctxB, teamA, KEY)).rejects.toThrow();
    await expect(removeTeamKey(ctxB, teamA)).rejects.toThrow();
    expect(await loadTeamKey(teamA)).toBeNull();
  });

  it("staff get an error", async () => {
    const staff = await ctxFromClient(await asUser((await createTestUser("staff")).id));
    await expect(saveTeamKey(staff, teamA, KEY)).rejects.toThrow();
    expect(await loadTeamKey(teamA)).toBeNull();
  });

  it("refuses a key that is too short or too long, without echoing it", async () => {
    const short = "short-key";
    await expect(saveTeamKey(ctxA, teamA, short)).rejects.toThrow(/20 to 200 characters/);
    await saveTeamKey(ctxA, teamA, "x".repeat(201)).catch((e: Error) => expect(e.message).not.toContain("x".repeat(30)));
    expect(await loadTeamKey(teamA)).toBeNull();
  });

  it("remove, then teamHasKey is false", async () => {
    await saveTeamKey(ctxA, teamA, KEY);
    await removeTeamKey(ctxA, teamA);
    expect(await teamHasKey(ctxA, teamA)).toBe(false);
    expect(await loadTeamKey(teamA)).toBeNull();
  });
});
