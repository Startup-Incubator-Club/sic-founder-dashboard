import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { buildRequest, demoLlm } from "@/lib/agents/llm";
import { MODELS } from "@/lib/agents/models";
import { advisorOutputSchema, shadowOutputSchema, sprintPrepSchema } from "@/lib/agents/schemas";
import { buildExtractPrompt, extractOutputSchema } from "@/lib/intake/extract";
import { buildSortPrompt, sortOutputSchema } from "@/lib/intake/sort";

const strip = (r: ReturnType<typeof buildRequest>) => JSON.parse(JSON.stringify(r));
const base = { system: "s", user: "u", schema: advisorOutputSchema };

describe("buildRequest", () => {
  it("advisor, shadow and drafting requests are exactly what they were before maxTokens and fallback existed", () => {
    const format = strip(buildRequest({ ...base, model: MODELS.advisor })).output_config.format;
    expect(strip(buildRequest({ ...base, model: MODELS.advisor }))).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 16000,
      system: "s",
      messages: [{ role: "user", content: "u" }],
      output_config: { format },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    expect(strip(buildRequest({ ...base, model: MODELS.shadow, effort: "high" }))).toEqual({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      system: "s",
      messages: [{ role: "user", content: "u" }],
      output_config: { format, effort: "high" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    expect(strip(buildRequest({ ...base, model: MODELS.drafting }))).toEqual({
      model: "claude-haiku-5-5",
      max_tokens: 16000,
      system: "s",
      messages: [{ role: "user", content: "u" }],
      output_config: { format },
    });
  });

  it("maxTokens sets max_tokens for that call only", () => {
    expect(buildRequest({ ...base, model: MODELS.intakeSort, maxTokens: 200 }).max_tokens).toBe(200);
    expect(buildRequest({ ...base, model: MODELS.advisor }).max_tokens).toBe(16000);
  });

  it("fallback false sends no betas or fallbacks, even for the Sonnet model", () => {
    const r = buildRequest({ ...base, model: MODELS.intakeExtract, fallback: false });
    expect("betas" in r).toBe(false);
    expect("fallbacks" in r).toBe(false);
  });

  it("never sends tools: an intake call cannot use any", () => {
    for (const r of [
      buildRequest({ ...buildSortPrompt("email", "x"), model: MODELS.intakeSort, schema: sortOutputSchema, maxTokens: 200, fallback: false }),
      buildRequest({ ...buildExtractPrompt("chat", "x", ["interview"]), model: MODELS.intakeExtract, schema: extractOutputSchema, maxTokens: 2000, fallback: false }),
    ]) {
      expect(Object.keys(r).sort()).toEqual(["max_tokens", "messages", "model", "output_config", "system"]);
    }
  });

  it("the intake schemas convert to a JSON schema output format", () => {
    for (const schema of [sortOutputSchema, extractOutputSchema]) {
      const f = betaZodOutputFormat(schema);
      expect(f.type).toBe("json_schema");
      expect(f.schema).toMatchObject({ type: "object" });
    }
  });

  it("intake models are the existing model names, pending James (Q11)", () => {
    expect(MODELS.intakeSort).toBe(MODELS.drafting);
    expect(MODELS.intakeExtract).toBe(MODELS.advisor);
  });
});

describe("demoLlm producers", () => {
  const complete = <T,>(schema: z.ZodType<T>, user: string): Promise<T> =>
    demoLlm().complete({ model: "m", system: "s", user, schema, timeoutMs: 1 });

  it("answers the sort schema and the extract schema", async () => {
    const sort = await complete(sortOutputSchema, buildSortPrompt("email", "Call notes with Lee about invoicing").user);
    expect(sort).toEqual({ relevance: "relevant", kinds: ["interview"] });
    const spendSort = await complete(sortOutputSchema, buildSortPrompt("email", "Receipt total $9.99").user);
    expect(spendSort.kinds).toEqual(["spend"]);
    const empty = await complete(sortOutputSchema, buildSortPrompt("email", " ").user);
    expect(empty).toEqual({ relevance: "irrelevant", kinds: [] });

    const ex = await complete(extractOutputSchema, buildExtractPrompt("paste", "Call notes with Lee about invoicing", ["interview"]).user);
    expect(ex.drafts).toHaveLength(1);
    expect(ex.drafts[0].kind).toBe("interview");
    expect(ex.drafts[0].quotes).toEqual(["Call notes with Lee about invoicing"]);
    const metric = await complete(extractOutputSchema, buildExtractPrompt("paste", "Signups this week: 42", ["metric"]).user);
    expect(metric.drafts[0]).toMatchObject({ kind: "metric", fields: { value: 42 } });
    const none = await complete(extractOutputSchema, buildExtractPrompt("paste", "no numbers here at all", ["spend"]).user);
    expect(none).toEqual({ drafts: [] });
  });

  it("existing advisor, shadow and sprint-prep schemas still resolve to their own producers", async () => {
    const tag = "[interviews:11111111-1111-4111-8111-111111111111]";
    const cards = await complete(advisorOutputSchema, `<team_data>\n${tag} held 2026-12-01\n</team_data>`);
    expect(cards.cards[0].cites).toEqual([{ table: "interviews", id: "11111111-1111-4111-8111-111111111111" }]);
    const verdict = await complete(shadowOutputSchema, "Checklist complete: yes");
    expect(verdict.verdict).toBe("pass");
    const prep = await complete(sprintPrepSchema, `${tag}`);
    expect(prep.thought).toMatch(/^\(demo\)/);
  });

  it("intake producers never satisfy the older schemas, and the older producers never satisfy intake schemas", async () => {
    const intakeUser = buildExtractPrompt("chat", "Call notes with Lee about invoicing", ["interview"]).user;
    // An intake prompt asked with an advisor schema gets an advisor answer, not a draft.
    const cards = await complete(advisorOutputSchema, intakeUser);
    expect(Object.keys(cards)).toEqual(["cards"]);
    // An advisor-style prompt asked with the extract schema gets drafts (none: no source block), never cards.
    const drafts = await complete(extractOutputSchema, "<team_data>\n</team_data>");
    expect(drafts).toEqual({ drafts: [] });
    expect(sortOutputSchema.safeParse({ cards: [] }).success).toBe(false);
    expect(extractOutputSchema.safeParse({ verdict: "pass", reasons: "r" }).success).toBe(false);
    expect(extractOutputSchema.safeParse({ relevance: "relevant", kinds: [] }).success).toBe(false);
    expect(sortOutputSchema.safeParse({ drafts: [] }).success).toBe(false);
  });
});
