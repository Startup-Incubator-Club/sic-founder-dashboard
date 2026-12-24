import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

// The inbox "use server" endpoints, called the way a browser (or an attacker) would: the session
// comes from getCtx(), everything else is untrusted input. Against the real local DB.

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import {
  confirmDraftAction,
  confirmSelectedAction,
  discardSelectedAction,
} from "@/app/(founder)/(gated)/inbox/actions";
import { after } from "next/server";
import { getCtx } from "@/lib/supabase/server";

const admin = adminClient();
const BANNED = /\b(ready|passed|cleared)\b/i;
let teamId: string;
let otherTeamId: string;
let founder: string;
let otherFounder: string;
let n = 0;

const signIn = async (id: string): Promise<Ctx> => {
  const ctx = await ctxFromClient(await asUser(id));
  vi.mocked(getCtx).mockResolvedValue(ctx);
  return ctx;
};

async function draft(team: string, kind: string, proposed: Record<string, unknown>, source = "chat") {
  n += 1;
  const { data, error } = await admin
    .from("intake_drafts")
    .insert({ team_id: team, kind, source, source_item_id: `item-${n}`, proposed, quotes: ["three hours a week"] })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

const status = async (id: string) =>
  (await admin.from("intake_drafts").select("status, outcome").eq("id", id).single()).data;

const INTERVIEW = { held_on: "2026-03-02", person: "Dana, ops lead", notes: "Spends 3 hours a week on invoices." };
const METRIC = { metric: "signups", stage: "acquisition", value: 55, period_start: "2026-03-02" };

beforeEach(async () => {
  await resetDb();
  vi.mocked(getCtx).mockReset();
  vi.mocked(after).mockReset();
  const t1 = await admin.from("teams").insert({ name: "Alpha" }).select("id").single();
  const t2 = await admin.from("teams").insert({ name: "Beta" }).select("id").single();
  if (t1.error || t2.error) throw new Error("team insert failed");
  teamId = t1.data.id;
  otherTeamId = t2.data.id;
  founder = (await createTestUser("founder", { teamId })).id;
  otherFounder = (await createTestUser("founder", { teamId: otherTeamId })).id;
  const now = new Date().toISOString();
  await admin.from("profiles").update({ consented_at: now }).in("id", [founder, otherFounder]);
});

afterEach(() => vi.restoreAllMocks());

describe("confirm one", () => {
  it("confirms with the founder's edits, labels it imported, and queues the advisors", async () => {
    const id = await draft(teamId, "interview", INTERVIEW);
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "interview", fields: { ...INTERVIEW, person: "Dana Lee, ops lead", quotes: "", assumption: "" } });
    expect(r.ok).toBe(true);
    expect(r.message).toContain("Imported from chat, confirmed by you.");
    expect(r.message).not.toMatch(BANNED);
    const { data: row } = await admin.from("interviews").select("*").eq("draft_id", id).single();
    expect(row).toMatchObject({ team_id: teamId, person: "Dana Lee, ops lead", import_source: "chat", import_edited: true });
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("shows typed-form field errors and saves nothing", async () => {
    const id = await draft(teamId, "interview", INTERVIEW);
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "interview", fields: { ...INTERVIEW, notes: "   " } });
    expect(r.ok).toBe(false);
    expect(r.fieldErrors?.notes).toBeTruthy();
    expect((await status(id))?.status).toBe("pending");
    expect(after).not.toHaveBeenCalled();
  });

  it("spend in dollars becomes cents", async () => {
    const id = await draft(teamId, "spend", { amount_cents: 2500, what: "Ads" });
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "spend", fields: { amount: "$31.50", what: "Ads", outcome_bought: "" } });
    expect(r.ok).toBe(true);
    const { data } = await admin.from("spend_entries").select("amount_cents").eq("draft_id", id).single();
    expect(data?.amount_cents).toBe(3150);
  });
});

describe("forged and bad input", () => {
  it("another team's draft id answers not found and changes nothing", async () => {
    const theirs = await draft(otherTeamId, "interview", INTERVIEW);
    await signIn(founder);
    const r = await confirmDraftAction({ id: theirs, kind: "interview" });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/gone or is not yours/);
    const d = await discardSelectedAction({ ids: [theirs] });
    expect(d.items[0].ok).toBe(false);
    expect((await status(theirs))?.status).toBe("pending");
    const { count } = await admin.from("interviews").select("*", { count: "exact", head: true });
    expect(count).toBe(0);
  });

  it("a non-uuid id, an unknown kind, or extra keys (team_id, user_id) are refused by Zod", async () => {
    const id = await draft(teamId, "interview", INTERVIEW);
    await signIn(founder);
    expect((await confirmDraftAction({ id: "1 or 1=1", kind: "interview" })).ok).toBe(false);
    expect((await confirmDraftAction({ id, kind: "decision" })).ok).toBe(false);
    expect((await confirmDraftAction({ id, kind: "interview", team_id: otherTeamId })).ok).toBe(false);
    expect((await confirmDraftAction({ id, kind: "interview", fields: { team_id: otherTeamId } })).ok).toBe(false);
    expect((await discardSelectedAction({ ids: [id], user_id: otherFounder })).ok).toBe(false);
    expect((await status(id))?.status).toBe("pending");
  });

  it("fields for another kind are refused", async () => {
    const id = await draft(teamId, "interview", INTERVIEW);
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "spend", fields: { amount: "5", what: "x", outcome_bought: "" } });
    expect(r.ok).toBe(false);
    expect((await status(id))?.status).toBe("pending");
  });

  it("more than 50 at once is refused", async () => {
    await signIn(founder);
    const ids = Array.from({ length: 51 }, () => crypto.randomUUID());
    expect((await discardSelectedAction({ ids })).ok).toBe(false);
    expect((await confirmSelectedAction({ items: ids.map((id) => ({ id, kind: "interview" })) })).ok).toBe(false);
  });

  it("consent is re-checked in the action", async () => {
    const id = await draft(teamId, "interview", INTERVIEW);
    await admin.from("profiles").update({ consented_at: null }).eq("id", founder);
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "interview" });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/consent/);
    expect((await status(id))?.status).toBe("pending");
  });

  it("staff are redirected, and signed-out callers go to /login", async () => {
    const staff = (await createTestUser("staff")).id;
    await signIn(staff);
    await expect(confirmDraftAction({})).rejects.toThrow("REDIRECT:/staff");
    vi.mocked(getCtx).mockResolvedValue(null);
    await expect(discardSelectedAction({ ids: [] })).rejects.toThrow("REDIRECT:/login");
  });
});

describe("metric collisions", () => {
  async function typed(value: number) {
    const { error } = await admin
      .from("metric_points")
      .insert({ team_id: teamId, metric: "signups", stage: "acquisition", value, period_start: "2026-03-02", source: "typed" });
    if (error) throw new Error(error.message);
  }

  it("keep_existing (the default the UI sends) keeps the typed value and sets the draft aside", async () => {
    await typed(50);
    const id = await draft(teamId, "metric", METRIC);
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "metric", resolution: "keep_existing" });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/Kept your logged value/);
    expect(after).not.toHaveBeenCalled();
    const { data } = await admin.from("metric_points").select("value, source").eq("team_id", teamId);
    expect(data).toEqual([{ value: 50, source: "typed" }]);
    expect(await status(id)).toEqual({ status: "discarded", outcome: "kept_existing" });
  });

  it("no resolution never overwrites: it reports the collision", async () => {
    await typed(50);
    const id = await draft(teamId, "metric", METRIC);
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "metric" });
    expect(r.ok).toBe(false);
    expect(r.collision).toBe(true);
    expect((await admin.from("metric_points").select("value").eq("team_id", teamId)).data).toEqual([{ value: 50 }]);
  });

  it("a collision found at confirm time comes back with the logged value, to show side by side at once", async () => {
    // The draft had no collision when the inbox loaded; the founder typed 50 meanwhile.
    const id = await draft(teamId, "metric", METRIC);
    await typed(50);
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "metric" });
    expect(r).toMatchObject({ ok: false, collision: true, existing: { value: "50", label: "typed" } });

    // Same in bulk, and when the founder edits the period into a collision.
    const other = await draft(teamId, "metric", { ...METRIC, period_start: "2026-03-09" });
    const bulk = await confirmSelectedAction({
      items: [{ id: other, kind: "metric", fields: { metric: "signups", stage: "acquisition", value: "55", period_start: "2026-03-02" } }],
    });
    expect(bulk.items[0]).toMatchObject({ ok: false, collision: true, existing: { value: "50", label: "typed" } });
    expect((await status(other))?.status).toBe("pending");
  });

  it("replace is explicit and records provenance", async () => {
    await typed(50);
    const id = await draft(teamId, "metric", METRIC);
    await signIn(founder);
    const r = await confirmDraftAction({ id, kind: "metric", resolution: "replace" });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/Replaced/);
    const { data } = await admin.from("metric_points").select("value, import_source").eq("team_id", teamId).single();
    expect(data).toEqual({ value: 55, import_source: "chat" });
  });
});

describe("bulk", () => {
  it("confirm selected reports each draft on its own", async () => {
    const good = await draft(teamId, "interview", INTERVIEW);
    const bad = await draft(teamId, "interview", { ...INTERVIEW, notes: null });
    const theirs = await draft(otherTeamId, "interview", INTERVIEW);
    await signIn(founder);
    const r = await confirmSelectedAction({
      items: [
        { id: good, kind: "interview" },
        { id: bad, kind: "interview" },
        { id: theirs, kind: "interview" },
      ],
    });
    expect(r.ok).toBe(false);
    expect(r.items.map((i) => [i.id, i.ok])).toEqual([
      [good, true],
      [bad, false],
      [theirs, false],
    ]);
    expect(r.items[0].message).toContain("Imported from chat, confirmed by you.");
    expect(r.items[1].fieldErrors?.notes).toBeTruthy();
    expect(r.message).toMatch(/1 of 3 handled/);
    expect(after).toHaveBeenCalledTimes(1);
    expect((await status(theirs))?.status).toBe("pending");
  });

  it("a malformed item fails on its own; the rest of the batch goes through", async () => {
    const good = await draft(teamId, "interview", INTERVIEW);
    await signIn(founder);
    const r = await confirmSelectedAction({ items: [{ id: "not-a-uuid", kind: "interview" }, { id: good, kind: "interview" }, 42] });
    expect(r.items.map((i) => [i.id, i.ok])).toEqual([
      ["not-a-uuid", false],
      [good, true],
      ["item-2", false],
    ]);
    expect((await status(good))?.status).toBe("confirmed");
  });

  it("discard selected discards only the caller's pending drafts", async () => {
    const a = await draft(teamId, "interview", INTERVIEW);
    const b = await draft(teamId, "spend", { amount_cents: 100, what: "x" });
    const theirs = await draft(otherTeamId, "interview", INTERVIEW);
    await signIn(founder);
    const r = await discardSelectedAction({ ids: [a, b, theirs] });
    expect(r.message).toBe("Discarded 2 of 3.");
    expect(r.items.map((i) => i.ok)).toEqual([true, true, false]);
    expect((await status(a))?.status).toBe("discarded");
    expect((await status(theirs))?.status).toBe("pending");
  });
});
