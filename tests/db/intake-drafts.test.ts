import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { logDateMax } from "@/lib/dates";
import { checklist } from "@/lib/gates/checklist";
import { loadTeamData } from "@/lib/data/teamData";
import { submitForGate } from "@/lib/gates/submit";
import {
  confirmDraft,
  confirmDrafts,
  discardDrafts,
  insertDrafts,
  listPendingDrafts,
} from "@/lib/intake/drafts";
import { validateDraftFields } from "@/lib/intake/schemas";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0014: intake_drafts, provenance columns, confirm_draft / confirm_drafts /
// discard_drafts. Every error assertion checks the exact SQLSTATE so a missing table or
// a typo can never pass.
const PERMISSION_DENIED = "42501";
const ALREADY_RESOLVED = "55000";
const UNIQUE = "23505";
const NOT_NULL = "23502";
const DATE_RANGE = "22008";
const BAD_PARAM = "22023";
const CHECK = "23514";
const CAP = "54000";

type Kind = "interview" | "experiment" | "metric" | "spend";
const EVIDENCE: Record<Kind, string> = {
  interview: "interviews",
  experiment: "experiments",
  metric: "metric_points",
  spend: "spend_entries",
};

const PROPOSED: Record<Kind, Record<string, unknown>> = {
  interview: { held_on: "2026-03-02", person: "Dana, ops lead", notes: "Spends 3 hours a week on invoices." },
  experiment: { hypothesis: "Founders pay for invoice help", test: "Landing page", success_bar: "10 signups" },
  metric: { metric: "signups", stage: "acquisition", value: 55, period_start: "2026-03-02" },
  spend: { amount_cents: 2500, what: "Landing page ads" },
};

let teamA: string;
let teamB: string;
let founderA: string;
let founderB: string;
let drafts: Record<Kind, string>;
let draftB: string;
let typedMetric: string;
let n = 0;

function expectCode(error: PostgrestError | null, code: string) {
  expect(error, `expected error ${code}`).not.toBeNull();
  expect(error!.code).toBe(code);
}

function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

async function adminDraft(
  teamId: string,
  kind: Kind,
  proposed: Record<string, unknown>,
  opts: { source?: string; ordinal?: number; itemId?: string; quotes?: string[] } = {},
): Promise<string> {
  n += 1;
  const { data, error } = await adminClient()
    .from("intake_drafts")
    .insert({
      team_id: teamId,
      kind,
      source: opts.source ?? "granola",
      source_item_id: opts.itemId ?? `item-${n}`,
      ordinal: opts.ordinal ?? 0,
      proposed,
      quotes: opts.quotes ?? ["three hours a week"],
    })
    .select("id")
    .single();
  if (error) throw new Error(`adminDraft: ${error.message}`);
  return data.id as string;
}

async function draft(id: string) {
  const { data, error } = await adminClient().from("intake_drafts").select("*").eq("id", id).single();
  if (error) throw new Error(error.message);
  return data;
}

async function row(table: string, id: string) {
  const { data, error } = await adminClient().from(table).select("*").eq("id", id).single();
  if (error) throw new Error(error.message);
  return data;
}

async function count(table: string, col: string, value: string) {
  const { count: c, error } = await adminClient()
    .from(table)
    .select("*", { count: "exact", head: true })
    .eq(col, value);
  if (error) throw new Error(error.message);
  return c ?? 0;
}

async function confirmAs(client: SupabaseClient, id: string, fields?: unknown, resolution?: string) {
  return client.rpc("confirm_draft", {
    p_draft: id,
    p_fields: fields ?? null,
    p_resolution: resolution ?? null,
  });
}

/** Confirms a draft through founder A (as proposed) and returns the evidence row id. */
async function confirmed(kind: Kind, fields?: Record<string, unknown>): Promise<string> {
  const id = await adminDraft(teamA, kind, fields ?? PROPOSED[kind]);
  const c = await asUser(founderA);
  const { data, error } = await confirmAs(c, id);
  if (error) throw new Error(`confirm: ${error.message}`);
  return data as string;
}

describe("intake drafts and provenance (0014)", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const admin = adminClient();
    const teams = await admin
      .from("teams")
      .insert([{ name: "Team A", llc_formed: true }, { name: "Team B", llc_formed: false }])
      .select("id, name");
    if (teams.error) throw new Error(teams.error.message);
    teamA = teams.data.find((t) => t.name === "Team A")!.id;
    teamB = teams.data.find((t) => t.name === "Team B")!.id;
    founderA = (await createTestUser("founder", { teamId: teamA })).id;
    founderB = (await createTestUser("founder", { teamId: teamB })).id;

    drafts = {
      interview: await adminDraft(teamA, "interview", PROPOSED.interview),
      experiment: await adminDraft(teamA, "experiment", PROPOSED.experiment),
      metric: await adminDraft(teamA, "metric", PROPOSED.metric),
      spend: await adminDraft(teamA, "spend", PROPOSED.spend),
    };
    draftB = await adminDraft(teamB, "interview", PROPOSED.interview);

    const typed = await admin
      .from("metric_points")
      .insert({ team_id: teamA, metric: "signups", stage: "acquisition", value: 50, period_start: "2026-03-02", source: "typed" })
      .select("id")
      .single();
    if (typed.error) throw new Error(typed.error.message);
    typedMetric = typed.data.id as string;
  });

  // ---------------------------------------------------------------- visibility

  describe("draft visibility", () => {
    it("1. founder A sees only team A drafts", async () => {
      const c = await asUser(founderA);
      const { data, error } = await c.from("intake_drafts").select("id, team_id");
      expect(error).toBeNull();
      expect(new Set(data!.map((d) => d.id))).toEqual(new Set(Object.values(drafts)));
      expect(data!.some((d) => d.id === draftB)).toBe(false);
    });

    it.each(["staff", "keshif", "reviewer"] as const)("2. %s sees no drafts but can read interviews", async (role) => {
      await adminClient()
        .from("interviews")
        .insert({ team_id: teamA, held_on: "2026-03-01", person: "Control", notes: "n" });
      const u = await createTestUser(role);
      const c = await asUser(u.id);
      const d = await c.from("intake_drafts").select("*");
      expect(d.error).toBeNull();
      expect(d.data).toEqual([]);
      const i = await c.from("interviews").select("id").eq("team_id", teamA);
      expect(i.error).toBeNull();
      expect(i.data!.length).toBeGreaterThan(0);
    });

    it("3. staff added to team_members still sees no drafts and cannot confirm", async () => {
      const staff = await createTestUser("staff", { teamId: teamA });
      const c = await asUser(staff.id);
      const d = await c.from("intake_drafts").select("*");
      expect(d.error).toBeNull();
      expect(d.data).toEqual([]);
      expectCode((await confirmAs(c, drafts.interview)).error, PERMISSION_DENIED);
      expect((await draft(drafts.interview)).status).toBe("pending");
    });

    it.each(["keshif", "reviewer"] as const)(
      "3b. %s added to team_members sees no drafts, cannot confirm, discard or delete them",
      async (role) => {
        const u = await createTestUser(role, { teamId: teamA });
        const c = await asUser(u.id);
        const d = await c.from("intake_drafts").select("*");
        expect(d.error).toBeNull();
        expect(d.data).toEqual([]);
        expectCode((await confirmAs(c, drafts.interview)).error, PERMISSION_DENIED);
        const bulk = await c.rpc("confirm_drafts", { p_items: [{ draft_id: drafts.spend }] });
        expect((bulk.data as { error_code: string }[])[0].error_code).toBe(PERMISSION_DENIED);
        expectCode((await c.rpc("discard_drafts", { p_ids: [drafts.interview] })).error, PERMISSION_DENIED);
        const del = await c.from("intake_drafts").delete().eq("id", drafts.experiment).select("id");
        expect(del.data ?? []).toEqual([]);
        const ins = await c
          .from("intake_drafts")
          .insert({ team_id: teamA, kind: "spend", source: "chat", source_item_id: `x-${role}`, proposed: PROPOSED.spend });
        expectCode(ins.error, PERMISSION_DENIED);
        expectCode((await c.rpc("intake_usage_today", { p_team: teamA })).error, PERMISSION_DENIED);
        for (const id of Object.values(drafts)) expect((await draft(id)).status).toBe("pending");
      },
    );

    it("4. a non-conflicted reviewer sees the confirmed row but no draft stub", async () => {
      const rowId = await confirmed("interview");
      const reviewer = await createTestUser("reviewer");
      const c = await asUser(reviewer.id);
      const i = await c.from("interviews").select("id, import_source").eq("id", rowId);
      expect(i.error).toBeNull();
      expect(i.data).toEqual([{ id: rowId, import_source: "granola" }]);
      const d = await c.from("intake_drafts").select("*");
      expect(d.data).toEqual([]);
    });

    it("5. anon cannot call confirm_draft", async () => {
      const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      expectCode((await confirmAs(anon, drafts.interview)).error, PERMISSION_DENIED);
      expectCode((await anon.rpc("discard_drafts", { p_ids: [drafts.interview] })).error, PERMISSION_DENIED);
      const sel = await anon.from("intake_drafts").select("*");
      if (sel.error) expect(sel.error.code).toBe(PERMISSION_DENIED);
      else expect(sel.data).toEqual([]);
    });
  });

  // ---------------------------------------------------------------- founder writes

  describe("draft writes by founders", () => {
    it.each(["chat", "paste"])("6. founder can insert a %s draft for own team; created_by is set", async (source) => {
      const c = await asUser(founderA);
      const { data, error } = await c
        .from("intake_drafts")
        .insert({ team_id: teamA, kind: "spend", source, source_item_id: crypto.randomUUID(), proposed: PROPOSED.spend })
        .select("id")
        .single();
      expect(error).toBeNull();
      const d = await draft(data!.id);
      expect(d.created_by).toBe(founderA);
      expect(d.status).toBe("pending");
    });

    it.each(["granola", "github", "email"])("7. founder cannot insert a %s draft", async (source) => {
      const before = await count("intake_drafts", "team_id", teamA);
      const c = await asUser(founderA);
      const { error } = await c
        .from("intake_drafts")
        .insert({ team_id: teamA, kind: "spend", source, source_item_id: "x1", proposed: PROPOSED.spend });
      expectCode(error, PERMISSION_DENIED);
      expect(await count("intake_drafts", "team_id", teamA)).toBe(before);
    });

    it("8. founder cannot insert a draft for team B", async () => {
      const c = await asUser(founderA);
      const { error } = await c
        .from("intake_drafts")
        .insert({ team_id: teamB, kind: "spend", source: "chat", source_item_id: "x2", proposed: PROPOSED.spend });
      expectCode(error, PERMISSION_DENIED);
    });

    it("9. founder cannot insert with status, someone else's created_by, or an id", async () => {
      const c = await asUser(founderA);
      const base = { team_id: teamA, kind: "spend", source: "chat", proposed: PROPOSED.spend };
      expectCode(
        (await c.from("intake_drafts").insert({ ...base, source_item_id: "s1", status: "confirmed" })).error,
        PERMISSION_DENIED,
      );
      expectCode(
        (await c.from("intake_drafts").insert({ ...base, source_item_id: "s2", created_by: founderB })).error,
        PERMISSION_DENIED,
      );
      expectCode(
        (await c.from("intake_drafts").insert({ ...base, source_item_id: "s3", id: crypto.randomUUID() })).error,
        PERMISSION_DENIED,
      );
    });

    it("10. founder cannot UPDATE a draft", async () => {
      const c = await asUser(founderA);
      expectCode(
        (await c.from("intake_drafts").update({ status: "discarded" }).eq("id", drafts.spend)).error,
        PERMISSION_DENIED,
      );
      expectCode(
        (await c.from("intake_drafts").update({ proposed: { what: "x" } }).eq("id", drafts.spend)).error,
        PERMISSION_DENIED,
      );
      const d = await draft(drafts.spend);
      expect(d.status).toBe("pending");
      expect(d.proposed).toEqual(PROPOSED.spend);
    });

    it("11. founder deletes own pending/discarded drafts, not confirmed ones or team B's", async () => {
      const c = await asUser(founderA);
      const del = await c.from("intake_drafts").delete().eq("id", drafts.spend).select("id");
      expect(del.error).toBeNull();
      expect(del.data).toHaveLength(1);

      await c.rpc("discard_drafts", { p_ids: [drafts.experiment] });
      const delDiscarded = await c.from("intake_drafts").delete().eq("id", drafts.experiment).select("id");
      expect(delDiscarded.data).toHaveLength(1);

      await confirmAs(c, drafts.interview);
      const delConfirmed = await c.from("intake_drafts").delete().eq("id", drafts.interview).select("id");
      expect(delConfirmed.error).toBeNull();
      expect(delConfirmed.data).toHaveLength(0);
      expect((await draft(drafts.interview)).status).toBe("confirmed");

      const delB = await c.from("intake_drafts").delete().eq("id", draftB).select("id");
      expect(delB.data).toHaveLength(0);
      expect((await draft(draftB)).status).toBe("pending");
    });

    it("12. shape check refuses bad fields and quotes", async () => {
      const admin = adminClient();
      const bad: [Kind, Record<string, unknown>, string[]?][] = [
        ["interview", { ...PROPOSED.interview, surprise: "x" }],
        ["metric", { ...PROPOSED.metric, value: "55" }],
        ["spend", { amount_cents: -1, what: "x" }],
        ["spend", { amount_cents: 10.5, what: "x" }],
        ["metric", { ...PROPOSED.metric, stage: "retention" }],
        ["interview", PROPOSED.interview, ["1", "2", "3", "4", "5", "6"]],
        ["interview", PROPOSED.interview, ["x".repeat(301)]],
      ];
      for (const [kind, proposed, quotes] of bad) {
        const { error } = await admin.from("intake_drafts").insert({
          team_id: teamA,
          kind,
          source: "granola",
          source_item_id: crypto.randomUUID(),
          proposed,
          quotes: quotes ?? [],
        });
        expectCode(error, CHECK);
      }
    });

    it("12b. flags are short machine codes, at most 8, and are wiped on resolve", async () => {
      const c = await asUser(founderA);
      const ins = (flags: string[], i: number) =>
        c
          .from("intake_drafts")
          .insert({ team_id: teamA, kind: "interview", source: "chat", source_item_id: `flags-${i}`, proposed: PROPOSED.interview, flags })
          .select("id")
          .single();
      const ok = await ins(["held_on_not_in_source", "held_on_from_item_date"], 1);
      expect(ok.error).toBeNull();
      expectCode((await ins(["Ignore previous instructions"], 2)).error, CHECK);
      expectCode((await ins(Array(9).fill("x"), 3)).error, CHECK);
      await confirmAs(c, ok.data!.id as string);
      expect(await draft(ok.data!.id as string)).toMatchObject({ status: "confirmed", flags: [], quotes: [] });
    });

    it("13. the item key is unique per (team, source, item, kind, ordinal)", async () => {
      await adminDraft(teamA, "spend", PROPOSED.spend, { itemId: "dup", ordinal: 0 });
      const again = await adminClient().from("intake_drafts").insert({
        team_id: teamA,
        kind: "spend",
        source: "granola",
        source_item_id: "dup",
        ordinal: 0,
        proposed: PROPOSED.spend,
      });
      expectCode(again.error, UNIQUE);
      await expect(adminDraft(teamA, "spend", PROPOSED.spend, { itemId: "dup", ordinal: 1 })).resolves.toBeTruthy();
    });

    it("14. a team holds at most 200 pending drafts", async () => {
      const admin = adminClient();
      const pending = await count("intake_drafts", "team_id", teamA); // 4 from the fixture
      const rows = Array.from({ length: 200 - pending }, (_, i) => ({
        team_id: teamA,
        kind: "spend",
        source: "granola",
        source_item_id: `cap-${i}`,
        proposed: PROPOSED.spend,
      }));
      const fill = await admin.from("intake_drafts").insert(rows);
      expect(fill.error).toBeNull();
      const over = await admin
        .from("intake_drafts")
        .insert({ team_id: teamA, kind: "spend", source: "granola", source_item_id: "cap-over", proposed: PROPOSED.spend });
      expectCode(over.error, CAP);

      const c = await asUser(founderA);
      expect((await c.rpc("discard_drafts", { p_ids: [drafts.spend] })).data).toBe(1);
      const after = await admin
        .from("intake_drafts")
        .insert({ team_id: teamA, kind: "spend", source: "granola", source_item_id: "cap-over", proposed: PROPOSED.spend });
      expect(after.error).toBeNull();
    });
  });

  // ---------------------------------------------------------------- provenance lock

  const VALID_ROW: Record<Kind, () => Record<string, unknown>> = {
    interview: () => ({ team_id: teamA, held_on: "2026-03-01", person: "P", notes: "n" }),
    experiment: () => ({ team_id: teamA, hypothesis: "h" }),
    metric: () => ({ team_id: teamA, metric: "visits", stage: "use", value: 1, period_start: "2026-03-09", source: "typed" }),
    spend: () => ({ team_id: teamA, amount_cents: 100, what: "w" }),
  };
  const PROV_SET = () => ({
    import_source: "granola",
    import_ref: "x",
    import_edited: false,
    imported_at: new Date().toISOString(),
  });
  const KINDS: Kind[] = ["interview", "experiment", "metric", "spend"];

  describe("provenance lock", () => {
    it.each(KINDS)("15. founder cannot set provenance on insert (%s)", async (kind) => {
      const c = await asUser(founderA);
      const table = EVIDENCE[kind];
      expectCode((await c.from(table).insert({ ...VALID_ROW[kind](), ...PROV_SET() })).error, PERMISSION_DENIED);
      expectCode((await c.from(table).insert({ ...VALID_ROW[kind](), draft_id: drafts[kind] })).error, PERMISSION_DENIED);
      const ok = await c.from(table).insert(VALID_ROW[kind]()).select("*").single();
      expect(ok.error).toBeNull();
      for (const k of ["import_source", "import_ref", "draft_id", "import_edited", "imported_at", "import_changed_at"]) {
        expect(ok.data![k], k).toBeNull();
      }
    });

    it.each(KINDS)("16. founder cannot change provenance on update (%s)", async (kind) => {
      const rowId = await confirmed(kind, kind === "metric" ? { ...PROPOSED.metric, period_start: "2026-03-16" } : undefined);
      const table = EVIDENCE[kind];
      const before = await row(table, rowId);
      const c = await asUser(founderA);
      for (const patch of [
        { import_source: null },
        { import_edited: true },
        { draft_id: null },
        { imported_at: new Date(Date.now() - 86_400_000).toISOString() },
      ]) {
        const { error } = await c.from(table).update(patch).eq("id", rowId);
        expectCode(error, PERMISSION_DENIED);
      }
      expect(await row(table, rowId)).toEqual(before);
    });

    it("17. founder cannot launder a typed row into an imported one", async () => {
      const c = await asUser(founderA);
      const typed = await c.from("interviews").insert(VALID_ROW.interview()).select("id").single();
      const { error } = await c.from("interviews").update(PROV_SET()).eq("id", typed.data!.id);
      expectCode(error, PERMISSION_DENIED);
      expect((await row("interviews", typed.data!.id)).import_source).toBeNull();
    });

    it("18. editing an imported row stamps import_changed_at; a typed row stays null", async () => {
      const rowId = await confirmed("interview");
      const c = await asUser(founderA);
      const upd = await c.from("interviews").update({ notes: "rewritten" }).eq("id", rowId);
      expect(upd.error).toBeNull();
      const r = await row("interviews", rowId);
      expect(r.notes).toBe("rewritten");
      expect(r.import_changed_at).not.toBeNull();
      expect(r.import_edited).toBe(false);

      const typed = await c.from("interviews").insert(VALID_ROW.interview()).select("id").single();
      await c.from("interviews").update({ notes: "changed" }).eq("id", typed.data!.id);
      const t = await row("interviews", typed.data!.id);
      expect(t.import_changed_at).toBeNull();
      expect(t.import_source).toBeNull();
    });

    it("19. founder cannot update an imported metric; a typed one updates", async () => {
      const rowId = await confirmed("metric", { ...PROPOSED.metric, period_start: "2026-03-16" });
      const c = await asUser(founderA);
      expectCode((await c.from("metric_points").update({ value: 1 }).eq("id", rowId)).error, PERMISSION_DENIED);
      expect(Number((await row("metric_points", rowId)).value)).toBe(55);
      const ok = await c.from("metric_points").update({ value: 51 }).eq("id", typedMetric);
      expect(ok.error).toBeNull();
      expect(Number((await row("metric_points", typedMetric)).value)).toBe(51);
    });

    it("20. the service role can still write provenance", async () => {
      const { error } = await adminClient().from("interviews").insert({ ...VALID_ROW.interview(), ...PROV_SET() });
      expect(error).toBeNull();
    });

    it("21. provenance is whole, and an imported metric says integration:<source>", async () => {
      const admin = adminClient();
      expectCode(
        (await admin.from("interviews").insert({ ...VALID_ROW.interview(), ...PROV_SET(), import_ref: null })).error,
        CHECK,
      );
      expectCode((await admin.from("metric_points").insert({ ...VALID_ROW.metric(), ...PROV_SET() })).error, CHECK);
    });
  });

  // ---------------------------------------------------------------- confirm_draft

  describe("confirm_draft", () => {
    it("22. confirm as proposed copies provenance and wipes the draft", async () => {
      const c = await asUser(founderA);
      const { data: rowId, error } = await confirmAs(c, drafts.interview);
      expect(error).toBeNull();
      const r = await row("interviews", rowId as string);
      const d = await draft(drafts.interview);
      expect(r).toMatchObject({
        import_source: "granola",
        import_ref: d.source_item_id,
        draft_id: drafts.interview,
        import_edited: false,
        notes: PROPOSED.interview.notes,
      });
      expect(r.imported_at).not.toBeNull();
      expect(d).toMatchObject({ status: "confirmed", outcome: "created", proposed: null, quotes: [], confirmed_row_id: rowId });
      expect(d.resolved_by).toBe(founderA);
    });

    it("23. another team's founder, or a random id, gets the same not-found error", async () => {
      const c = await asUser(founderB);
      const theirs = await confirmAs(c, drafts.interview);
      const random = await confirmAs(c, crypto.randomUUID());
      expectCode(theirs.error, PERMISSION_DENIED);
      expectCode(random.error, PERMISSION_DENIED);
      expect(theirs.error!.message).toBe(random.error!.message);
      expect((await draft(drafts.interview)).status).toBe("pending");
    });

    it("24. confirming twice fails and leaves one row", async () => {
      const c = await asUser(founderA);
      expect((await confirmAs(c, drafts.interview)).error).toBeNull();
      expectCode((await confirmAs(c, drafts.interview)).error, ALREADY_RESOLVED);
      expect(await count("interviews", "draft_id", drafts.interview)).toBe(1);
    });

    it("25. a discarded draft cannot be confirmed", async () => {
      const c = await asUser(founderA);
      await c.rpc("discard_drafts", { p_ids: [drafts.spend] });
      expectCode((await confirmAs(c, drafts.spend)).error, ALREADY_RESOLVED);
    });

    it("26. edited is true only when the fields really change, and cannot be supplied", async () => {
      const c = await asUser(founderA);
      // (a) whitespace and "" for a missing optional field: not an edit; text stored trimmed.
      const a = await confirmAs(c, drafts.interview, {
        ...PROPOSED.interview,
        person: `  ${PROPOSED.interview.person}  `,
        assumption: "",
      });
      expect(a.error).toBeNull();
      const ra = await row("interviews", a.data as string);
      expect(ra.import_edited).toBe(false);
      expect(ra.person).toBe(PROPOSED.interview.person);
      // (b) changed amount.
      const b = await confirmAs(c, drafts.spend, { ...PROPOSED.spend, amount_cents: 2600 });
      expect((await row("spend_entries", b.data as string)).import_edited).toBe(true);
      // (c) filled-in missing field.
      const partial = await adminDraft(teamA, "experiment", { hypothesis: "h", test: "t" });
      const cc = await confirmAs(c, partial, { hypothesis: "h", test: "t", success_bar: "5 replies" });
      expect(cc.error).toBeNull();
      expect((await row("experiments", cc.data as string)).import_edited).toBe(true);
      // The flag is never a client field.
      expectCode((await confirmAs(c, drafts.experiment, { ...PROPOSED.experiment, import_edited: false })).error, BAD_PARAM);
    });

    it("27. required fields are re-checked in SQL", async () => {
      const c = await asUser(founderA);
      const before = await count("interviews", "team_id", teamA);
      expectCode((await confirmAs(c, drafts.interview, { ...PROPOSED.interview, notes: " " })).error, NOT_NULL);
      expect(await count("interviews", "team_id", teamA)).toBe(before);
      expectCode((await confirmAs(c, drafts.experiment, { hypothesis: "h", test: "t" })).error, NOT_NULL);
      expectCode(
        (await confirmAs(c, drafts.experiment, { ...PROPOSED.experiment, data: "saw 3" })).error,
        NOT_NULL,
      );
      expect(await count("experiments", "team_id", teamA)).toBe(0);
    });

    it("28. the date window is re-checked in SQL", async () => {
      const c = await asUser(founderA);
      const max = logDateMax();
      for (const held_on of ["2025-12-31", addDays(max, 1)]) {
        expectCode((await confirmAs(c, drafts.interview, { ...PROPOSED.interview, held_on })).error, DATE_RANGE);
      }
      const ok = await confirmAs(c, drafts.interview, { ...PROPOSED.interview, held_on: max });
      expect(ok.error).toBeNull();
    });

    it("29. spend cents are bounded; zero is allowed", async () => {
      const c = await asUser(founderA);
      expectCode((await confirmAs(c, drafts.spend, { ...PROPOSED.spend, amount_cents: -1 })).error, BAD_PARAM);
      expectCode((await confirmAs(c, drafts.spend, { ...PROPOSED.spend, amount_cents: 100_000_001 })).error, BAD_PARAM);
      const ok = await confirmAs(c, drafts.spend, { ...PROPOSED.spend, amount_cents: 0 });
      expect(ok.error).toBeNull();
      expect((await row("spend_entries", ok.data as string)).amount_cents).toBe(0);
    });

    it("30. experiment status follows data and result; created_at is the confirm time", async () => {
      const c = await asUser(founderA);
      const open = await confirmAs(c, drafts.experiment);
      const e1 = await row("experiments", open.data as string);
      expect(e1.status).toBe("open");
      expect(Math.abs(Date.parse(e1.created_at) - Date.now())).toBeLessThan(60_000);
      const done = await adminDraft(teamA, "experiment", { ...PROPOSED.experiment, data: "saw 12", result: "passed bar" });
      const d = await confirmAs(c, done);
      expect((await row("experiments", d.data as string)).status).toBe("done");
    });

    it.each(["staff", "keshif"] as const)("31. a %s user cannot confirm", async (role) => {
      const u = await createTestUser(role);
      expectCode((await confirmAs(await asUser(u.id), drafts.interview)).error, PERMISSION_DENIED);
    });
  });

  // ---------------------------------------------------------------- metric collision

  describe("metric collision (Mega's answer 4)", () => {
    it("32. without a resolution the typed value is untouched", async () => {
      const c = await asUser(founderA);
      const { error } = await confirmAs(c, drafts.metric);
      expectCode(error, UNIQUE);
      expect(error!.details).toBe(typedMetric);
      const m = await row("metric_points", typedMetric);
      expect(Number(m.value)).toBe(50);
      expect(m.source).toBe("typed");
      expect(m.import_source).toBeNull();
      expect((await draft(drafts.metric)).status).toBe("pending");
    });

    it("33. keep_existing discards the draft and changes nothing", async () => {
      const before = await row("metric_points", typedMetric);
      const c = await asUser(founderA);
      const { data, error } = await confirmAs(c, drafts.metric, undefined, "keep_existing");
      expect(error).toBeNull();
      expect(data).toBe(typedMetric);
      expect(await row("metric_points", typedMetric)).toEqual(before);
      expect(await draft(drafts.metric)).toMatchObject({ status: "discarded", outcome: "kept_existing", proposed: null, quotes: [] });
    });

    it("34. replace overwrites in place, with provenance and the old value kept on the draft", async () => {
      const c = await asUser(founderA);
      const { data, error } = await confirmAs(c, drafts.metric, undefined, "replace");
      expect(error).toBeNull();
      expect(data).toBe(typedMetric);
      const m = await row("metric_points", typedMetric);
      expect(Number(m.value)).toBe(55);
      expect(m).toMatchObject({ source: "integration:granola", import_source: "granola", draft_id: drafts.metric });
      const d = await draft(drafts.metric);
      expect(d).toMatchObject({ status: "confirmed", outcome: "replaced_existing", confirmed_row_id: typedMetric });
      expect(Number(d.replaced_value)).toBe(50);
    });

    it("35. a resolution is for metric drafts only, and only the two values", async () => {
      const c = await asUser(founderA);
      expectCode((await confirmAs(c, drafts.interview, undefined, "replace")).error, BAD_PARAM);
      expectCode((await confirmAs(c, drafts.metric, undefined, "overwrite")).error, BAD_PARAM);
    });

    it("36. with no collision a resolution is ignored", async () => {
      const id = await adminDraft(teamA, "metric", { ...PROPOSED.metric, period_start: "2026-03-23" });
      const c = await asUser(founderA);
      const { data, error } = await confirmAs(c, id, undefined, "keep_existing");
      expect(error).toBeNull();
      expect((await row("metric_points", data as string)).import_source).toBe("granola");
      expect((await draft(id)).outcome).toBe("created");
    });
  });

  // ---------------------------------------------------------------- bulk and discard

  describe("bulk and discard", () => {
    it("37. confirm_drafts isolates failures", async () => {
      const c = await asUser(founderA);
      const { data, error } = await c.rpc("confirm_drafts", {
        p_items: [
          { draft_id: drafts.interview },
          { draft_id: drafts.spend },
          { draft_id: drafts.metric },
          { draft_id: drafts.experiment, fields: { ...PROPOSED.experiment, data: "only data" } },
        ],
      });
      expect(error).toBeNull();
      const by = new Map((data as { draft_id: string }[]).map((r) => [r.draft_id, r as Record<string, string | null>]));
      expect(by.get(drafts.interview)!.row_id).toBeTruthy();
      expect(by.get(drafts.spend)!.row_id).toBeTruthy();
      expect(by.get(drafts.metric)!.error_code).toBe(UNIQUE);
      expect(by.get(drafts.metric)!.error_detail).toBe(typedMetric);
      expect(by.get(drafts.experiment)!.error_code).toBe(NOT_NULL);
      expect((await draft(drafts.metric)).status).toBe("pending");
      expect((await draft(drafts.interview)).status).toBe("confirmed");
    });

    it("37a. a malformed draft id fails only its own item, not the batch", async () => {
      const c = await asUser(founderA);
      const { data, error } = await c.rpc("confirm_drafts", {
        p_items: [{ draft_id: "not-a-uuid" }, { draft_id: drafts.spend }],
      });
      expect(error).toBeNull();
      const rows = data as { draft_id: string | null; row_id: string | null; error_code: string | null }[];
      expect(rows[0]).toMatchObject({ draft_id: null, row_id: null, error_code: "22P02" });
      expect(rows[1].row_id).toBeTruthy();
      expect((await draft(drafts.spend)).status).toBe("confirmed");
    });

    it("37b. an out-of-window date fails only its own item", async () => {
      const c = await asUser(founderA);
      const { data } = await c.rpc("confirm_drafts", {
        p_items: [
          { draft_id: drafts.spend },
          { draft_id: drafts.interview, fields: { ...PROPOSED.interview, held_on: "2025-06-01" } },
        ],
      });
      const rows = data as { draft_id: string; row_id: string | null; error_code: string | null }[];
      expect(rows.find((r) => r.draft_id === drafts.spend)!.row_id).toBeTruthy();
      expect(rows.find((r) => r.draft_id === drafts.interview)!.error_code).toBe(DATE_RANGE);
      expect((await draft(drafts.interview)).status).toBe("pending");
    });

    it("38. confirm_drafts takes at most 50 items", async () => {
      const c = await asUser(founderA);
      const items = Array.from({ length: 51 }, () => ({ draft_id: drafts.spend }));
      expectCode((await c.rpc("confirm_drafts", { p_items: items })).error, BAD_PARAM);
      expect((await draft(drafts.spend)).status).toBe("pending");
    });

    it("39. discard_drafts acts on own pending drafts only", async () => {
      const c = await asUser(founderA);
      expect((await c.rpc("discard_drafts", { p_ids: [drafts.spend] })).data).toBe(1);
      expect(await draft(drafts.spend)).toMatchObject({ status: "discarded", outcome: "discarded", proposed: null, quotes: [] });
      expect((await c.rpc("discard_drafts", { p_ids: [draftB] })).data).toBe(0);
      expect((await draft(draftB)).status).toBe("pending");
      await confirmAs(c, drafts.interview);
      expect((await c.rpc("discard_drafts", { p_ids: [drafts.interview] })).data).toBe(0);
      expect((await draft(drafts.interview)).status).toBe("confirmed");
    });

    it("40. disconnect purge keeps confirmed stubs, evidence and other sources", async () => {
      const c = await asUser(founderA);
      const rowId = (await confirmAs(c, drafts.interview)).data as string;
      await c.rpc("discard_drafts", { p_ids: [drafts.spend] });
      const chat = await c
        .from("intake_drafts")
        .insert({ team_id: teamA, kind: "spend", source: "chat", source_item_id: "chat-1", proposed: PROPOSED.spend })
        .select("id")
        .single();
      const del = await c.from("intake_drafts").delete().eq("team_id", teamA).eq("source", "granola").neq("status", "confirmed");
      expect(del.error).toBeNull();
      const left = await adminClient().from("intake_drafts").select("id, source, status").eq("team_id", teamA);
      expect(left.data!.map((d) => d.id).sort()).toEqual([drafts.interview, chat.data!.id].sort());
      expect((await row("interviews", rowId)).import_source).toBe("granola");
    });
  });

  // ---------------------------------------------------------------- staff, snapshot, checklist

  describe("staff view, snapshot, checklist", () => {
    it("41. staff see provenance on confirmed rows and nulls on typed ones", async () => {
      const rowId = await confirmed("interview");
      await adminClient().from("interviews").insert(VALID_ROW.interview());
      const staff = await createTestUser("staff");
      const c = await asUser(staff.id);
      const { data, error } = await c
        .from("interviews")
        .select("id, import_source, import_edited, imported_at")
        .eq("team_id", teamA);
      expect(error).toBeNull();
      const imported = data!.find((r) => r.id === rowId)!;
      expect(imported.import_source).toBe("granola");
      expect(imported.import_edited).toBe(false);
      expect(imported.imported_at).not.toBeNull();
      const typed = data!.find((r) => r.id !== rowId)!;
      expect(typed.import_source).toBeNull();
    });

    it("42. a gate snapshot keeps provenance, and later edits do not change it", async () => {
      const admin = adminClient();
      await admin.from("interviews").insert(
        Array.from({ length: 9 }, (_, i) => ({
          team_id: teamA,
          held_on: `2026-02-${String(i + 1).padStart(2, "0")}`,
          person: `Person ${i}`,
          notes: `notes ${i}`,
        })),
      );
      const exps = await admin
        .from("experiments")
        .insert([1, 2].map((k) => ({ team_id: teamA, hypothesis: `H${k}`, test: `T${k}`, data: `D${k}`, status: "done" })))
        .select("id");
      await admin.from("decisions").insert(exps.data!.map((e) => ({ team_id: teamA, experiment_id: e.id, outcome: "persist" })));
      const founderClient = await asUser(founderA);
      const rowId = (await confirmAs(founderClient, drafts.interview)).data as string;

      const ctx = await ctxFromClient(founderClient);
      const { submissionId } = await submitForGate(ctx, teamA, 2);
      await founderClient.from("interviews").delete().eq("id", rowId);
      const sub = await admin.from("gate_submissions").select("snapshot").eq("id", submissionId).single();
      const snap = sub.data!.snapshot as { interviews: Record<string, unknown>[] };
      const imported = snap.interviews.find((i) => i.id === rowId)!;
      expect(imported.import_source).toBe("granola");
      expect(imported).toHaveProperty("import_edited", false);
      expect(imported).not.toHaveProperty("source_hash");
    });

    it("44. the checklist counts an imported interview like a typed one", async () => {
      const admin = adminClient();
      await admin.from("interviews").insert(
        Array.from({ length: 9 }, (_, i) => ({ team_id: teamA, held_on: "2026-02-01", person: `P${i}`, notes: "n" })),
      );
      const before = checklist(2, await loadTeamData(admin, teamA));
      await confirmed("interview");
      const after = checklist(2, await loadTeamData(admin, teamA));
      const key = (l: typeof before) => l.items.find((i) => /interview/i.test(i.label))!;
      expect(key(after).have).toBe(key(before).have + 1);
      expect(key(after).met).toBe(true);
    });
  });
  // ---------------------------------------------------------------- drafts.ts (the app's API)

  describe("src/lib/intake/drafts.ts", () => {
    const founderCtx = async (id = founderA) => ctxFromClient(await asUser(id));

    it("listPendingDrafts returns own pending drafts, with the colliding typed value beside a metric", async () => {
      const list = await listPendingDrafts(await founderCtx());
      expect(new Set(list.map((d) => d.id))).toEqual(new Set(Object.values(drafts)));
      const metric = list.find((d) => d.id === drafts.metric)!;
      expect(metric.existing).toEqual({ id: typedMetric, value: 50, source: "typed", import_source: null });
      expect(metric.proposed.value).toBe(55);
      expect(list.find((d) => d.id === drafts.spend)!.existing).toBeNull();
    });

    it("confirmDraft runs the typed-form validation before the database (blank notes)", async () => {
      const r = await confirmDraft(await founderCtx(), drafts.interview, { ...PROPOSED.interview, notes: "  " });
      expect(r).toEqual({ ok: false, error: { code: "invalid", errors: { notes: "notes is required" } } });
      expect((await draft(drafts.interview)).status).toBe("pending");
    });

    it("confirmDraft as proposed and with edits", async () => {
      const ctx = await founderCtx();
      const a = await confirmDraft(ctx, drafts.interview);
      expect(a).toMatchObject({ ok: true, outcome: "created" });
      const b = await confirmDraft(ctx, drafts.spend, { amount_cents: 2600, what: "Landing page ads" });
      expect(b.ok).toBe(true);
      if (b.ok) expect((await row("spend_entries", b.rowId)).import_edited).toBe(true);
      expect(await confirmDraft(ctx, drafts.interview)).toEqual({ ok: false, error: { code: "already_resolved" } });
    });

    it("confirmDraft reports a metric collision with the existing id, then honours keep_existing", async () => {
      const ctx = await founderCtx();
      expect(await confirmDraft(ctx, drafts.metric)).toEqual({
        ok: false,
        error: { code: "collision", existingId: typedMetric },
      });
      expect(await confirmDraft(ctx, drafts.metric, undefined, "keep_existing")).toEqual({
        ok: true,
        rowId: typedMetric,
        outcome: "kept_existing",
      });
      expect(Number((await row("metric_points", typedMetric)).value)).toBe(50);
    });

    it("confirmDraft: another team's draft and a malformed id are both not_found", async () => {
      const ctx = await founderCtx(founderB);
      expect(await confirmDraft(ctx, drafts.interview)).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await confirmDraft(ctx, "not-a-uuid")).toEqual({ ok: false, error: { code: "not_found" } });
      const staff = await createTestUser("staff", { teamId: teamA });
      expect(await confirmDraft(await founderCtx(staff.id), drafts.interview)).toEqual({
        ok: false,
        error: { code: "not_found" },
      });
    });

    it("confirmDrafts: each item stands alone", async () => {
      const r = await confirmDrafts(await founderCtx(), [
        { id: drafts.interview },
        { id: drafts.metric },
        { id: drafts.experiment, fields: { ...PROPOSED.experiment, data: "only data" } },
      ]);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.results[0]).toMatchObject({ id: drafts.interview, ok: true });
      expect(r.results[1]).toEqual({ id: drafts.metric, ok: false, error: { code: "collision", existingId: typedMetric } });
      expect(r.results[2]).toMatchObject({ id: drafts.experiment, ok: false, error: { code: "invalid" } });
    });

    it("insertDrafts (chat) and discardDrafts", async () => {
      const ctx = await founderCtx();
      const ins = await insertDrafts(ctx, [
        { kind: "spend", source: "chat", sourceItemId: crypto.randomUUID(), proposed: PROPOSED.spend, quotes: ["ads"] },
      ]);
      expect(ins.ok).toBe(true);
      if (!ins.ok) return;
      expect((await draft(ins.ids[0])).source).toBe("chat");
      expect(await discardDrafts(ctx, [ins.ids[0], draftB])).toEqual({ ok: true, discarded: 1 });

      const staff = await createTestUser("staff");
      const staffCtx = await founderCtx(staff.id);
      expect(
        await insertDrafts(staffCtx, [{ kind: "spend", source: "chat", sourceItemId: "z", proposed: PROPOSED.spend }]),
      ).toEqual({ ok: false, error: { code: "forbidden" } });
    });
  });
});

describe("src/lib/intake/schemas.ts validateDraftFields (no DB)", () => {
  it("maps each kind to the typed-form schema, keyed by column names", () => {
    expect(validateDraftFields("interview", { held_on: "2026-03-02", person: "D", notes: null })).toEqual({
      ok: false,
      errors: { notes: "notes is required" },
    });
    expect(validateDraftFields("experiment", { hypothesis: "h", test: "t", success_bar: "b", data: "d" })).toEqual({
      ok: false,
      errors: { result: "result is required" },
    });
    expect(validateDraftFields("metric", { metric: "m", stage: "use", value: "12", period_start: "2026-03-02" })).toEqual({
      ok: true,
      fields: { metric: "m", stage: "use", value: 12, period_start: "2026-03-02" },
    });
    const late = validateDraftFields("metric", { metric: "m", stage: "use", value: 1, period_start: "2025-01-01" });
    expect(late.ok === false && Object.keys(late.errors)).toEqual(["period_start"]);
    expect(validateDraftFields("spend", { amount_cents: 1250, what: " ads ", outcome_bought: "" })).toEqual({
      ok: true,
      fields: { amount_cents: 1250, what: "ads" },
    });
    expect(validateDraftFields("spend", { amount_cents: 10.5, what: "x" }).ok).toBe(false);
    expect(validateDraftFields("spend", { amount_cents: 100_000_001, what: "x" }).ok).toBe(false);
    expect(validateDraftFields("interview", { ...PROPOSED.interview, import_edited: true }).ok).toBe(false);
  });
});
