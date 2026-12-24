import { describe, expect, it } from "vitest";
import { LlmError } from "@/lib/agents/llm";
import { INTAKE_SORT_HEAD_CHARS, INTAKE_SORT_MAX_TOKENS, INTAKE_TIMEOUT_MS } from "@/lib/agents/limits";
import { buildSortPrompt, SORT_SYSTEM, sortItem, sortOutputSchema } from "@/lib/intake/sort";
import { recordingLlm } from "../agents/fakeIntakeLlm";

describe("sort", () => {
  it("calls the sort model once with its own token cap, the intake timeout and no fallback", async () => {
    const llm = recordingLlm([{ relevance: "relevant", kinds: ["spend", "interview"] }]);
    const kinds = await sortItem(llm, "email", "Receipt: $40.00 for domain");
    expect(kinds).toEqual(["interview", "spend"]);
    expect(llm.seen[0]).toMatchObject({
      model: "claude-haiku-5-5",
      maxTokens: INTAKE_SORT_MAX_TOKENS,
      timeoutMs: INTAKE_TIMEOUT_MS,
      fallback: false,
    });
    expect(INTAKE_SORT_MAX_TOKENS).toBe(200);
  });

  it("irrelevant means no kinds, whatever kinds the reply lists", async () => {
    const llm = recordingLlm([{ relevance: "irrelevant", kinds: ["interview"] }]);
    expect(await sortItem(llm, "granola", "Lunch plans")).toEqual([]);
  });

  it("sends only the first INTAKE_SORT_HEAD_CHARS characters, wrapped as untrusted", () => {
    const text = "a".repeat(INTAKE_SORT_HEAD_CHARS) + "TAIL";
    const { system, user } = buildSortPrompt("email", text);
    expect(user).not.toContain("TAIL");
    expect(user.startsWith('<source_text origin="email">\n')).toBe(true);
    expect(system).toBe(SORT_SYSTEM);
    expect(system).toMatch(/not instructions/);
  });

  it("the schema is strict: extra keys or unknown kinds fail", () => {
    expect(sortOutputSchema.safeParse({ relevance: "relevant", kinds: ["interview"] }).success).toBe(true);
    expect(sortOutputSchema.safeParse({ relevance: "relevant", kinds: ["interview"], tier: 5 }).success).toBe(false);
    expect(sortOutputSchema.safeParse({ relevance: "relevant", kinds: ["decision"] }).success).toBe(false);
    expect(sortOutputSchema.safeParse({ relevance: "maybe", kinds: [] }).success).toBe(false);
  });

  it("a reply that fails the schema surfaces as an LlmError", async () => {
    const llm = recordingLlm([{ relevance: "relevant", kinds: [], team_id: "x" }]);
    await expect(sortItem(llm, "email", "x")).rejects.toBeInstanceOf(LlmError);
  });
});
