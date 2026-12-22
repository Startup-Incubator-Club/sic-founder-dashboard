import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { loadTeamData } from "@/lib/data/teamData";
import { checklist } from "@/lib/gates/checklist";
import { setLlcFormed, setShowcaseNotes } from "@/app/(founder)/(gated)/gate/attest";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
let teamId: string;
let otherTeamId: string;
let founderId: string;

beforeEach(async () => {
  await resetDb();
  const t1 = await admin.from("teams").insert({ name: "Alpha" }).select("id").single();
  const t2 = await admin.from("teams").insert({ name: "Beta" }).select("id").single();
  if (t1.error || t2.error) throw new Error("team insert failed");
  teamId = t1.data.id;
  otherTeamId = t2.data.id;
  founderId = (await createTestUser("founder", { teamId })).id;
});

const ctxFor = async (id: string) => ctxFromClient(await asUser(id));

describe("founder self-attestation (LLC, showcase notes)", () => {
  it("a founder can set llc_formed on their own team", async () => {
    await setLlcFormed(await ctxFor(founderId), teamId, true);
    const { data } = await admin.from("teams").select("llc_formed").eq("id", teamId).single();
    expect(data?.llc_formed).toBe(true);
  });

  it("a founder can set showcase_notes on their own team", async () => {
    await setShowcaseNotes(await ctxFor(founderId), teamId, "  We will demo the pilot.  ");
    const { data } = await admin.from("teams").select("showcase_notes").eq("id", teamId).single();
    expect(data?.showcase_notes).toBe("We will demo the pilot.");
  });

  it("a founder cannot set either on another team", async () => {
    const ctx = await ctxFor(founderId);
    await expect(setLlcFormed(ctx, otherTeamId, true)).rejects.toThrow(/Team not found/);
    await expect(setShowcaseNotes(ctx, otherTeamId, "hi")).rejects.toThrow(/Team not found/);
    const { data } = await admin.from("teams").select("llc_formed, showcase_notes").eq("id", otherTeamId).single();
    expect(data).toEqual({ llc_formed: false, showcase_notes: null });
  });

  it("the Tier 2 checklist item flips when llc_formed is set", async () => {
    const before = checklist(2, await loadTeamData(admin, teamId));
    expect(before.items.find((i) => i.key === "llc")?.met).toBe(false);
    await setLlcFormed(await ctxFor(founderId), teamId, true);
    const after = checklist(2, await loadTeamData(admin, teamId));
    expect(after.items.find((i) => i.key === "llc")?.met).toBe(true);
  });

  it("the Tier 5 checklist item flips when showcase notes are set", async () => {
    await setShowcaseNotes(await ctxFor(founderId), teamId, "Plan");
    const after = checklist(5, await loadTeamData(admin, teamId));
    expect(after.items.find((i) => i.key === "showcase_notes")?.met).toBe(true);
  });
});
