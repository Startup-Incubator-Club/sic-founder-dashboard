import { describe, expect, it } from "vitest";
import {
  INTAKE_EXTRACT_MAX_TOKENS,
  INTAKE_MAX_DRAFTS_PER_ITEM,
  INTAKE_MODEL_QUOTE_MAX_CHARS,
  INTAKE_MODEL_QUOTES_PER_DRAFT,
  INTAKE_TIMEOUT_MS,
} from "@/lib/agents/limits";
import {
  buildExtractPrompt,
  checkDraft,
  EXTRACT_SYSTEM,
  extractItem,
  FIELD_MAX,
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

describe("output size fits the token cap (design doc, Caps)", () => {
  // The longest reply the schema allows, for each kind: every text at its maximum, every quote at
  // its maximum, INTAKE_MAX_DRAFTS_PER_ITEM drafts. At about 4 characters a token it must fit in
  // INTAKE_EXTRACT_MAX_TOKENS, or a legitimate reply would be cut off and the whole item lost.
  const x = (n: number) => "x".repeat(n);
  const quotes = Array.from({ length: INTAKE_MODEL_QUOTES_PER_DRAFT }, () => x(INTAKE_MODEL_QUOTE_MAX_CHARS));
  const longest: Record<string, ModelDraft> = {
    interview: { kind: "interview", fields: { held_on: "2026-12-15", person: x(FIELD_MAX.person), notes: x(FIELD_MAX.notes), assumption: x(FIELD_MAX.assumption) }, quotes },
    experiment: {
      kind: "experiment",
      fields: { hypothesis: x(FIELD_MAX.hypothesis), test: x(FIELD_MAX.test), success_bar: x(FIELD_MAX.success_bar), data: x(FIELD_MAX.data), result: x(FIELD_MAX.result) },
      quotes,
    },
    metric: { kind: "metric", fields: { metric: x(FIELD_MAX.metric), stage: "acquisition", value: -1234567.891, period_start: "2026-12-15" }, quotes },
    spend: { kind: "spend", fields: { amount_cents: 100_000_000, what: x(FIELD_MAX.what), outcome_bought: x(FIELD_MAX.outcome_bought) }, quotes },
  };

  it.each(Object.keys(longest))("%s: %i longest drafts stay under the cap", (kind) => {
    const reply = { drafts: Array(INTAKE_MAX_DRAFTS_PER_ITEM).fill(longest[kind]) };
    expect(extractOutputSchema.safeParse(reply).success).toBe(true);
    expect(JSON.stringify(reply).length / 4).toBeLessThanOrEqual(INTAKE_EXTRACT_MAX_TOKENS);
  });

  it("anything longer fails the schema", () => {
    expect(extractOutputSchema.safeParse({ drafts: [interview({ notes: x(FIELD_MAX.notes + 1) })] }).success).toBe(false);
    expect(extractOutputSchema.safeParse({ drafts: [interview({}, [...quotes, "I spend 20 minutes"])] }).success).toBe(false);
    expect(extractOutputSchema.safeParse({ drafts: [interview({}, [x(INTAKE_MODEL_QUOTE_MAX_CHARS + 1)])] }).success).toBe(false);
  });

  it("the prompt asks for short fields and at most two quotes", () => {
    expect(EXTRACT_SYSTEM).toMatch(/one or two quotes/);
    expect(EXTRACT_SYSTEM).toMatch(/notes under 110 words/);
  });
});

describe("checkDraft: chat and paste-in dates must be written in the text", () => {
  const CHAT = "Met Priya on Jan 5th. She counts cups by hand every morning before opening.";
  const q = ["She counts cups by hand every morning"];
  const chatOpts = { ...opts, sourceText: CHAT, origin: "chat" as const };

  it("a date written in a form a person would use is kept", () => {
    const r = checkDraft(interview({ held_on: "2026-01-05" }, q), 0, chatOpts);
    expect(r.ok && r.draft.kind === "interview" && r.draft.fields.held_on).toBe("2026-01-05");
    expect(r.ok && r.draft.flags).toEqual([]);
  });

  it("a date not in the text is blanked, the item date used, and both flags kept", () => {
    for (const origin of ["chat", "paste"] as const) {
      const r = checkDraft(interview({ held_on: "2026-01-06" }, q), 0, { ...chatOpts, origin });
      expect(r.ok && r.draft.kind === "interview" && r.draft.fields.held_on).toBe(ITEM_DATE);
      expect(r.ok && r.draft.flags).toEqual(["held_on_not_in_source", "held_on_from_item_date"]);
    }
  });

  it("metric period_start is checked the same way", () => {
    const text = "Signups for the week of 12/14: 42.";
    const r = checkDraft(
      { kind: "metric", fields: { metric: "signups", stage: "acquisition", value: 42, period_start: "2026-12-07" }, quotes: ["Signups for the week of 12/14: 42."] },
      0,
      { ...opts, sourceText: text, origin: "paste" },
    );
    expect(r.ok && r.draft.kind === "metric" && r.draft.fields.period_start).toBe(ITEM_DATE);
    expect(r.ok && r.draft.flags).toContain("period_start_not_in_source");
  });

  it("other origins are not date-checked here (their item date is the meeting's or email's own)", () => {
    const r = checkDraft(interview({ held_on: "2026-01-06" }, q), 0, { ...chatOpts, origin: "granola" });
    expect(r.ok && r.draft.kind === "interview" && r.draft.fields.held_on).toBe("2026-01-06");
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
