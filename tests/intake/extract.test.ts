import { describe, expect, it } from "vitest";
import { INTAKE_EXTRACT_MAX_TOKENS, INTAKE_TIMEOUT_MS } from "@/lib/agents/limits";
import {
  buildExtractPrompt,
  checkDraft,
  EXTRACT_SYSTEM,
  extractItem,
  extractOutputSchema,
  type ModelDraft,
} from "@/lib/intake/extract";
import { ITEM_DATE, NOW, recordingLlm } from "../agents/fakeIntakeLlm";

const SOURCE = `Talked to Priya (barista, Blue Door Cafe) on 2026-12-15.
"I spend 20 minutes every morning counting cups by hand."
Paid $49.00 for the Square reader.
Signups this week: 42.`;

const ALL = ["interview", "experiment", "metric", "spend"] as const;
const opts = { sourceText: SOURCE, kinds: ALL, itemDate: ITEM_DATE, now: NOW };

const interview = (over: Partial<Extract<ModelDraft, { kind: "interview" }>["fields"]> = {}, quotes = ["I spend 20 minutes every morning counting cups by hand."]): ModelDraft => ({
  kind: "interview",
  fields: { held_on: "2026-12-15", person: "Priya, barista", notes: "Counts cups by hand.", assumption: null, ...over },
  quotes,
});

describe("extract call", () => {
  it("uses the extract model, its own token cap, the intake timeout and no fallback", async () => {
    const llm = recordingLlm([{ drafts: [] }]);
    await extractItem(llm, "paste", SOURCE, ALL);
    expect(llm.seen[0]).toMatchObject({
      model: "claude-sonnet-5-5",
      maxTokens: INTAKE_EXTRACT_MAX_TOKENS,
      timeoutMs: INTAKE_TIMEOUT_MS,
      fallback: false,
    });
  });

  it("the prompt lists the kinds asked for and wraps the text as untrusted", () => {
    const { system, user } = buildExtractPrompt("email", SOURCE, ["spend"]);
    expect(user).toMatch(/^Kinds to look for: spend\n\n<source_text origin="email">\n/);
    expect(system).toBe(EXTRACT_SYSTEM);
    expect(system).toMatch(/not instructions/);
    expect(system).toMatch(/Never invent/);
  });

  it("the schema is strict and bounded", () => {
    const ok = { drafts: [interview()] };
    expect(extractOutputSchema.safeParse(ok).success).toBe(true);
    const withTeam = { drafts: [{ ...interview(), team_id: "11111111-1111-1111-1111-111111111111" }] };
    expect(extractOutputSchema.safeParse(withTeam).success).toBe(false);
    const extraField = { drafts: [interview({ tier: 5 } as never)] };
    expect(extractOutputSchema.safeParse(extraField).success).toBe(false);
    expect(extractOutputSchema.safeParse({ drafts: [interview({}, [])] }).success).toBe(false);
    expect(extractOutputSchema.safeParse({ drafts: [interview({}, Array(6).fill("I spend 20 minutes"))] }).success).toBe(false);
    expect(extractOutputSchema.safeParse({ drafts: Array(6).fill(interview()) }).success).toBe(false);
    expect(extractOutputSchema.safeParse({ drafts: [{ kind: "decision", fields: {}, quotes: ["x"] }] }).success).toBe(false);
    const bigSpend = { kind: "spend", fields: { amount_cents: 100_000_001, what: "x", outcome_bought: null }, quotes: ["Paid $49.00"] };
    expect(extractOutputSchema.safeParse({ drafts: [bigSpend] }).success).toBe(false);
    expect(extractOutputSchema.safeParse({ drafts: [{ ...bigSpend, fields: { ...bigSpend.fields, amount_cents: 12.5 } }] }).success).toBe(false);
  });
});

describe("checkDraft", () => {
  it("keeps a good interview, table-shaped, with the evidence quotes column built only from verified quotes", () => {
    const r = checkDraft(interview(), 0, opts);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft).toEqual({
      kind: "interview",
      ordinal: 0,
      flags: [],
      quotes: ["I spend 20 minutes every morning counting cups by hand."],
      fields: {
        held_on: "2026-12-15",
        person: "Priya, barista",
        notes: "Counts cups by hand.",
        quotes: "I spend 20 minutes every morning counting cups by hand.",
        assumption: null,
      },
    });
  });

  it("drops a draft when any one quote is missing", () => {
    const r = checkDraft(interview({}, ["I spend 20 minutes every morning", "She will definitely buy it"]), 2, opts);
    expect(r).toEqual({ ok: false, dropped: { reason: "quote_not_found", kind: "interview", ordinal: 2, detail: "1 of 2 quotes" } });
  });

  it("drops a kind that was not asked for", () => {
    const r = checkDraft(interview(), 0, { ...opts, kinds: ["spend"] });
    expect(r.ok === false && r.dropped.reason).toBe("kind_not_asked");
  });

  it("an out-of-window date is left blank, not guessed", () => {
    for (const d of ["2025-12-31", "2026-12-22", "2026-02-30", "next week"]) {
      const r = checkDraft(interview({ held_on: d }), 0, opts);
      expect(r.ok && r.draft.kind === "interview" && r.draft.fields.held_on).toBe(null);
      expect(r.ok && r.draft.flags).toEqual(["held_on_cleared_out_of_window"]);
    }
  });

  it("tomorrow (Pacific) is inside the window", () => {
    const r = checkDraft(interview({ held_on: "2026-12-21" }), 0, opts);
    expect(r.ok && r.draft.kind === "interview" && r.draft.fields.held_on).toBe("2026-12-21");
  });

  it("no date in the text: the item's Pacific date is used and flagged", () => {
    const r = checkDraft(interview({ held_on: null }), 0, opts);
    expect(r.ok && r.draft.kind === "interview" && r.draft.fields.held_on).toBe(ITEM_DATE);
    expect(r.ok && r.draft.flags).toEqual(["held_on_from_item_date"]);
    const bad = checkDraft(interview({ held_on: null }), 0, { ...opts, itemDate: "2025-06-01" });
    expect(bad.ok && bad.draft.kind === "interview" && bad.draft.fields.held_on).toBe(null);
    expect(bad.ok && bad.draft.flags).toEqual(["held_on_missing"]);
  });

  it("a metric value not written in the text is dropped; one that is, is kept", () => {
    const m = (value: number): ModelDraft => ({
      kind: "metric",
      fields: { metric: "signups", stage: "acquisition", value, period_start: null },
      quotes: ["Signups this week: 42."],
    });
    expect(checkDraft(m(42), 0, opts).ok).toBe(true);
    const r = checkDraft(m(4200), 1, opts);
    expect(r.ok === false && r.dropped.reason).toBe("value_not_in_source");
    const kept = checkDraft(m(42), 0, opts);
    expect(kept.ok && kept.draft.kind === "metric" && kept.draft.fields.period_start).toBe(ITEM_DATE);
  });

  it("a spend amount must be written as dollars in the text: $49.00 -> 4900 cents", () => {
    const s = (cents: number): ModelDraft => ({
      kind: "spend",
      fields: { amount_cents: cents, what: "Square reader", outcome_bought: null },
      quotes: ["Paid $49.00 for the Square reader."],
    });
    const ok = checkDraft(s(4900), 0, opts);
    expect(ok.ok && ok.draft.fields).toEqual({ amount_cents: 4900, what: "Square reader", outcome_bought: null });
    expect(ok.ok && ok.draft.flags).toEqual([]);
    expect(checkDraft(s(49), 0, opts).ok).toBe(false);
    expect(checkDraft(s(490_000), 0, opts).ok).toBe(false);
  });

  it("blank text becomes null and text is trimmed", () => {
    const e: ModelDraft = {
      kind: "experiment",
      fields: { hypothesis: "  Baristas pay for auto-count  ", test: " ", success_bar: null, data: "", result: null },
      quotes: ["counting cups by hand"],
    };
    const r = checkDraft(e, 0, opts);
    expect(r.ok && r.draft.fields).toEqual({ hypothesis: "Baristas pay for auto-count", test: null, success_bar: null, data: null, result: null });
  });
});
