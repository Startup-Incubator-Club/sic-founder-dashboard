import { describe, expect, it } from "vitest";
import { demoLlm } from "@/lib/agents/llm";
import { INTAKE_MAX_CHAT_CHARS, INTAKE_MAX_ITEM_CHARS } from "@/lib/agents/limits";
import { itemCharLimit, runExtraction, sourceHash } from "@/lib/intake/pipeline";
import { ITEM_DATE, NOW, recordingLlm } from "../agents/fakeIntakeLlm";

const NOTE = `Interview with Sam, founder of a 3-person bakery.
Sam: "Our flour orders are a mess every Friday."
Sam has tried spreadsheets twice and gave up.`;

const GOOD_INTERVIEW = {
  kind: "interview",
  fields: { held_on: null, person: "Sam, bakery founder", notes: "Flour orders are a mess; spreadsheets failed twice.", assumption: null },
  quotes: ["Our flour orders are a mess every Friday."],
};

const budget = { sort: 30, extract: 6 };
const run = (llm: Parameters<typeof runExtraction>[0]["llm"], over: Partial<Parameters<typeof runExtraction>[0]> = {}) =>
  runExtraction({ llm, origin: "granola", text: NOTE, itemDate: ITEM_DATE, now: NOW, budget, ...over });

describe("runExtraction", () => {
  it("granola: sort, then extract the sorted kinds, then keep drafts that pass the checks", async () => {
    const llm = recordingLlm([{ relevance: "relevant", kinds: ["interview"] }, { drafts: [GOOD_INTERVIEW] }]);
    const r = await run(llm);
    expect(r.status).toBe("ok");
    expect(r.sortCalls).toBe(1);
    expect(r.extractCalls).toBe(1);
    expect(llm.seen.map((c) => c.model)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    expect(llm.seen[1].user).toMatch(/^Kinds to look for: interview\n/);
    expect(r.drafts).toHaveLength(1);
    expect(r.drafts[0]).toMatchObject({ kind: "interview", ordinal: 0, flags: ["held_on_from_item_date"] });
    expect(r.dropped).toEqual([]);
    expect(r.hash).toBe(sourceHash(NOTE));
  });

  it("a sort result of irrelevant stores no draft and makes no extract call", async () => {
    const llm = recordingLlm([{ relevance: "irrelevant", kinds: [] }]);
    const r = await run(llm, { origin: "email" });
    expect(r).toMatchObject({ status: "irrelevant", drafts: [], sortCalls: 1, extractCalls: 0 });
    expect(llm.calls).toBe(1);
  });

  it("chat and paste skip sort and may draft any kind", async () => {
    for (const origin of ["chat", "paste"] as const) {
      const llm = recordingLlm([{ drafts: [GOOD_INTERVIEW] }]);
      const r = await run(llm, { origin });
      expect(r).toMatchObject({ status: "ok", sortCalls: 0, extractCalls: 1 });
      expect(llm.seen[0].model).toBe("claude-sonnet-5-5");
      expect(llm.seen[0].user).toMatch(/^Kinds to look for: interview, experiment, metric, spend\n/);
      expect(llm.seen[0].user).toContain(`<source_text origin="${origin}">`);
    }
  });

  it("an item over INTAKE_MAX_ITEM_CHARS makes no model call and reports too_long", async () => {
    const llm = recordingLlm([]);
    const r = await run(llm, { origin: "paste", text: "x".repeat(INTAKE_MAX_ITEM_CHARS + 1) });
    expect(r).toMatchObject({ status: "too_long", sortCalls: 0, extractCalls: 0, drafts: [] });
    expect(llm.calls).toBe(0);
    expect(itemCharLimit("paste")).toBe(40_000);
  });

  it("a chat message over INTAKE_MAX_CHAT_CHARS makes no model call", async () => {
    const llm = recordingLlm([]);
    const r = await run(llm, { origin: "chat", text: "y".repeat(INTAKE_MAX_CHAT_CHARS + 1) });
    expect(r.status).toBe("too_long");
    expect(llm.calls).toBe(0);
  });

  it("empty text makes no model call", async () => {
    const llm = recordingLlm([]);
    expect((await run(llm, { origin: "chat", text: "  \n " })).status).toBe("empty");
    expect(llm.calls).toBe(0);
  });

  it("no extract budget left: status capped and no model call at all", async () => {
    for (const b of [{ sort: 30, extract: 0 }, { sort: 0, extract: 6 }, { sort: -1, extract: -1 }]) {
      const llm = recordingLlm([]);
      const r = await run(llm, { budget: b });
      expect(r).toMatchObject({ status: "capped", sortCalls: 0, extractCalls: 0, drafts: [] });
      expect(llm.calls).toBe(0);
    }
  });

  it("chat with no sort budget still runs: it never sorts", async () => {
    const llm = recordingLlm([{ drafts: [] }]);
    const r = await run(llm, { origin: "chat", budget: { sort: 0, extract: 1 } });
    expect(r.status).toBe("ok");
  });

  it("a schema failure or LlmError creates no draft and does not throw", async () => {
    const scripts = [
      [{ throw: "timeout" as const }],
      [{ relevance: "relevant", kinds: ["interview"] }, { throw: "api" as const }],
      [{ relevance: "relevant", kinds: ["interview"] }, "not json"],
      [{ relevance: "relevant", kinds: ["interview"] }, { drafts: [{ ...GOOD_INTERVIEW, team_id: "t" }] }],
      [{ relevance: "relevant", kinds: ["interview"] }, { throw: "refusal" as const }],
    ];
    const results = [];
    for (const s of scripts) results.push(await run(recordingLlm(s)));
    expect(results.map((r) => [r.status, r.error, r.dropped[0]?.reason, r.drafts.length])).toEqual([
      ["error", "timeout", "sort_failed", 0],
      ["error", "api", "extract_failed", 0],
      ["error", "parse", "extract_failed", 0],
      ["error", "parse", "extract_failed", 0],
      ["error", "refusal", "extract_failed", 0],
    ]);
  });

  it("a non-LlmError from the client is caught too", async () => {
    const r = await run(recordingLlm([]));
    expect(r).toMatchObject({ status: "error", error: "unknown", sortCalls: 1, drafts: [] });
  });

  it("mixed reply: keeps the good drafts, drops the bad ones with reasons, ordinals are reply positions", async () => {
    const llm = recordingLlm([
      { relevance: "relevant", kinds: ["interview", "metric"] },
      {
        drafts: [
          { ...GOOD_INTERVIEW, quotes: ["Sam loves our product and will pay $500"] },
          GOOD_INTERVIEW,
          { kind: "metric", fields: { metric: "orders", stage: "use", value: 900, period_start: null }, quotes: ["Our flour orders are a mess"] },
          { kind: "spend", fields: { amount_cents: 300, what: "x", outcome_bought: null }, quotes: ["3-person bakery"] },
          { kind: "metric", fields: { metric: "team size", stage: "use", value: 3, period_start: "2026-12-01" }, quotes: ["a 3-person bakery"] },
        ],
      },
    ]);
    const r = await run(llm);
    expect(r.drafts.map((d) => [d.kind, d.ordinal])).toEqual([["interview", 1], ["metric", 4]]);
    expect(r.dropped.map((d) => [d.reason, d.ordinal])).toEqual([
      ["quote_not_found", 0],
      ["value_not_in_source", 2],
      ["kind_not_asked", 3],
    ]);
  });

  it("sourceHash ignores whitespace and line-ending differences but not words", () => {
    expect(sourceHash("a  b\r\nc ")).toBe(sourceHash("a b c"));
    expect(sourceHash("a b c")).not.toBe(sourceHash("a b d"));
    expect(sourceHash("x")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("works end to end with the demo client: the canned draft's quote passes the real check", async () => {
    for (const origin of ["granola", "chat", "paste", "email"] as const) {
      const r = await runExtraction({ llm: demoLlm(), origin, text: NOTE, itemDate: ITEM_DATE, now: NOW, budget });
      expect(r.status).toBe("ok");
      expect(r.drafts).toHaveLength(1);
      expect(r.dropped).toEqual([]);
      expect(r.drafts[0].kind).toBe("interview");
    }
    const receipt = "Receipt from Namecheap\nTotal charged: $12.50\nThanks for your order.";
    const r = await runExtraction({ llm: demoLlm(), origin: "email", text: receipt, itemDate: ITEM_DATE, now: NOW, budget });
    expect(r.drafts).toEqual([
      expect.objectContaining({ kind: "spend", fields: expect.objectContaining({ amount_cents: 1250 }), quotes: ["Total charged: $12.50"] }),
    ]);
  });

  it("the demo client skips section headings like \"Founder's own notes:\" when it picks a quote", async () => {
    const note = "Founder's own notes:\nDana re-enters every shift schedule by hand.\n\nTranscript:\nFounder: How do you schedule today?";
    const r = await runExtraction({ llm: demoLlm(), origin: "granola", text: note, itemDate: ITEM_DATE, now: NOW, budget });
    expect(r.drafts).toHaveLength(1);
    expect(r.drafts[0].quotes).toEqual(["Dana re-enters every shift schedule by hand."]);
    // A long line ending in a colon is still prose, not a heading.
    const prose = "She told us the hardest part of every single week is this:\nshort";
    const p = await runExtraction({ llm: demoLlm(), origin: "chat", text: prose, itemDate: ITEM_DATE, now: NOW, budget });
    expect(p.drafts[0]?.quotes).toEqual(["She told us the hardest part of every single week is this:"]);
  });
});
