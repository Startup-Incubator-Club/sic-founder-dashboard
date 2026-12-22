import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCohort } from "../../scripts/seed";
import { adminClient } from "../db/helpers";
import { ADVISOR_TIMEOUT_MS, DAILY_RUN_CAP_PER_TEAM, NEW_DATA_DEBOUNCE_MS } from "@/lib/agents/limits";
import { anthropicClient, buildRequest, demoLlm, llmFromEnv } from "@/lib/agents/llm";
import { MODELS } from "@/lib/agents/models";
import { buildAdvisorUserPrompt } from "@/lib/agents/prompt";
import { canRun, runAdvisors, validateCites, type Advisor } from "@/lib/agents/runner";
import { ADVISOR_NAMES, advisorOutputSchema, type AdvisorName, type Card } from "@/lib/agents/schemas";
import { loadTeamData } from "@/lib/data/teamData";
import { fakeLlm, type ScriptEntry } from "./fakeLlm";

let teams: Record<string, string>;

beforeEach(async () => {
  ({ teams } = await seedCohort());
});

/** A test advisor that asks the LLM once and tags the cards with its name. */
function testAdvisor(name: AdvisorName): Advisor {
  return {
    name,
    async run(data, llm) {
      const out = await llm.complete({
        model: MODELS.advisor,
        system: "test",
        user: buildAdvisorUserPrompt(data),
        schema: advisorOutputSchema,
        timeoutMs: ADVISOR_TIMEOUT_MS,
      });
      return out.cards.map((c) => ({ ...c, agent: name }));
    },
  };
}

const FOUR = ADVISOR_NAMES.map(testAdvisor);

async function firstId(table: string, teamId: string): Promise<string> {
  const { data, error } = await adminClient().from(table).select("id").eq("team_id", teamId).limit(1);
  if (error || !data?.[0]) throw new Error(`no ${table} row for team: ${error?.message}`);
  return data[0].id as string;
}

function cardCiting(table: "interviews" | "experiments", id: string) {
  return {
    cards: [{ claim: "Interviews agree on one pain.", reasoning: "See the cited row.", confidence: "medium", cites: [{ table, id }] }],
  };
}

async function cardCount(teamId: string): Promise<number> {
  const { count } = await adminClient()
    .from("advisor_cards")
    .select("*", { count: "exact", head: true })
    .eq("team_id", teamId);
  return count ?? 0;
}

async function runRows(teamId: string) {
  const { data } = await adminClient().from("agent_runs").select("*").eq("team_id", teamId);
  return data ?? [];
}

describe("llmFromEnv", () => {
  it("llmFromEnv returns the demo client when LLM_MODE is fake or no key is set", async () => {
    const saved = { ...process.env };
    try {
      delete process.env.LLM_MODE;
      delete process.env.ANTHROPIC_API_KEY;
      const unset = llmFromEnv();
      process.env.LLM_MODE = "fake";
      const fake = llmFromEnv();
      // Both behave as the canned client: no key, no network, a valid answer.
      for (const c of [unset, fake]) {
        const out = await c.complete({
          model: MODELS.advisor,
          system: "s",
          user: "<team_data>\n\n</team_data>",
          schema: advisorOutputSchema,
          timeoutMs: 1000,
        });
        expect(out.cards[0].claim).toMatch(/^\(demo\) Not enough data/i);
      }
      process.env.LLM_MODE = "real";
      expect(llmFromEnv().complete).not.toBe(demoLlm().complete);
      expect(typeof anthropicClient().complete).toBe("function");
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });
});

describe("llmFromEnv on a deployed site", () => {
  it("throws when VERCEL is set and LLM_MODE is not real", () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("LLM_MODE", "");
    expect(() => llmFromEnv()).toThrow("LLM is not configured: set LLM_MODE=real on deployed sites");
    vi.stubEnv("LLM_MODE", "fake");
    expect(() => llmFromEnv()).toThrow(/LLM_MODE=real/);
    vi.unstubAllEnvs();
  });

  it("returns the real client on Vercel with LLM_MODE=real, and the demo client locally", () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("LLM_MODE", "real");
    expect(llmFromEnv().demo).toBeUndefined();
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("LLM_MODE", "");
    expect(llmFromEnv().demo).toBe(true);
    vi.unstubAllEnvs();
  });

  it("demo advisor cards are labelled (demo) and still pass the cite check", async () => {
    const data = await loadTeamData(adminClient(), teams.strong);
    const out = await demoLlm().complete({
      model: MODELS.advisor,
      system: "s",
      user: buildAdvisorUserPrompt(data),
      schema: advisorOutputSchema,
      timeoutMs: 1000,
    });
    for (const c of out.cards) expect(c.claim.startsWith("(demo) ")).toBe(true);
  });
});

describe("demoLlm", () => {
  it("demoLlm cards pass validateCites for every seeded team", async () => {
    for (const teamId of Object.values(teams)) {
      const data = await loadTeamData(adminClient(), teamId);
      const out = await demoLlm().complete({
        model: MODELS.advisor,
        system: "s",
        user: buildAdvisorUserPrompt(data),
        schema: advisorOutputSchema,
        timeoutMs: 1000,
      });
      expect(out.cards.length).toBeGreaterThan(0);
      for (const body of out.cards) {
        const card: Card = { ...body, agent: "data_quality" };
        expect(await validateCites(teamId, card), `${teamId}: ${card.claim}`).toBe(true);
      }
    }
  });
});

describe("runAdvisors", () => {
  it("runAdvisors stamps one batch_id on all cards of a run", async () => {
    const id = await firstId("interviews", teams.strong);
    const llm = fakeLlm(FOUR.map(() => cardCiting("interviews", id)));
    await runAdvisors(teams.strong, "new_data", llm, FOUR);
    const { data: cards } = await adminClient().from("advisor_cards").select("batch_id").eq("team_id", teams.strong);
    const runs = await runRows(teams.strong);
    expect(cards).toHaveLength(4);
    expect(new Set(cards!.map((c) => c.batch_id)).size).toBe(1);
    expect(cards![0].batch_id).toBe(runs[0].batch_id);
  });

  it("runner stops with skipped cap after 8 runs in 24h", async () => {
    const teamId = teams.strong;
    const advisor = [testAdvisor("data_quality")];
    const id = await firstId("interviews", teamId);
    const script: ScriptEntry[] = Array.from({ length: DAILY_RUN_CAP_PER_TEAM }, () => cardCiting("interviews", id));
    const llm = fakeLlm(script);
    for (let i = 0; i < DAILY_RUN_CAP_PER_TEAM; i++) {
      expect(await canRun(teamId, new Date())).toBe(true);
      const r = await runAdvisors(teamId, "daily", llm, advisor);
      expect(r.skipped).toBeNull();
    }
    expect(await canRun(teamId, new Date())).toBe(false);
    const callsBefore = llm.calls;
    const r = await runAdvisors(teamId, "new_data", llm, advisor);
    expect(r).toEqual({ created: 0, discarded: 0, skipped: "cap" });
    expect(llm.calls).toBe(callsBefore);
    // Another team is unaffected, and the window rolls forward.
    expect(await canRun(teams.thin, new Date())).toBe(true);
    expect(await canRun(teamId, new Date(Date.now() + 25 * 3_600_000))).toBe(true);
  });

  it("a new_data trigger is skipped while a batch for the team started in the last 10 minutes", async () => {
    const id = await firstId("interviews", teams.strong);
    const llm = fakeLlm([cardCiting("interviews", id), cardCiting("interviews", id)]);
    const advisor = [testAdvisor("data_quality")];
    expect((await runAdvisors(teams.strong, "new_data", llm, advisor)).skipped).toBeNull();
    const calls = llm.calls;
    expect(await runAdvisors(teams.strong, "new_data", llm, advisor)).toEqual({ created: 0, discarded: 0, skipped: "debounce" });
    expect(llm.calls).toBe(calls);
    // Another team is not debounced by this one.
    const other = await firstId("interviews", teams.thin);
    expect((await runAdvisors(teams.thin, "new_data", fakeLlm([cardCiting("interviews", other)]), advisor)).skipped).toBeNull();
    // Once the newest batch is older than the window, new_data runs again.
    const old = new Date(Date.now() - NEW_DATA_DEBOUNCE_MS - 60_000).toISOString();
    await adminClient().from("agent_runs").update({ started_at: old }).eq("team_id", teams.strong);
    expect((await runAdvisors(teams.strong, "new_data", llm, advisor)).skipped).toBeNull();
  });

  it("the daily trigger is exempt from the 8 per day cap and from the debounce", async () => {
    const teamId = teams.strong;
    const id = await firstId("interviews", teamId);
    const advisor = [testAdvisor("data_quality")];
    const llm = fakeLlm(Array.from({ length: DAILY_RUN_CAP_PER_TEAM + 2 }, () => cardCiting("interviews", id)));
    for (let i = 0; i < DAILY_RUN_CAP_PER_TEAM; i++) await runAdvisors(teamId, "daily", llm, advisor);
    expect(await canRun(teamId, new Date())).toBe(false);
    const r = await runAdvisors(teamId, "daily", llm, advisor);
    expect(r.skipped).toBeNull();
    expect(r.created).toBe(1);
  });

  it("a card citing another team's row is discarded", async () => {
    const other = await firstId("interviews", teams.thin);
    const llm = fakeLlm([cardCiting("interviews", other)]);
    const r = await runAdvisors(teams.strong, "new_data", llm, [testAdvisor("data_quality")]);
    expect(r).toEqual({ created: 0, discarded: 1, skipped: null });
    expect(await cardCount(teams.strong)).toBe(0);
  });

  it("a card citing a nonexistent id is discarded", async () => {
    const llm = fakeLlm([cardCiting("experiments", randomUUID()), cardCiting("experiments", "not-a-uuid")]);
    const advisors = [testAdvisor("data_quality"), testAdvisor("experiment_coach")];
    const r = await runAdvisors(teams.strong, "new_data", llm, advisors);
    expect(r).toEqual({ created: 0, discarded: 2, skipped: null });
    expect(await cardCount(teams.strong)).toBe(0);
  });

  it("LlmError from one advisor does not block the other three", async () => {
    const id = await firstId("interviews", teams.strong);
    const ok = cardCiting("interviews", id);
    const llm = fakeLlm([{ throw: "api" }, ok, ok, ok]);
    const r = await runAdvisors(teams.strong, "new_data", llm, FOUR);
    expect(r).toEqual({ created: 3, discarded: 0, skipped: null });
    const runs = await runRows(teams.strong);
    expect(runs).toHaveLength(4);
    expect(new Set(runs.map((x) => x.batch_id)).size).toBe(1);
    expect(runs.filter((x) => x.status === "error")).toHaveLength(1);
    expect(runs.filter((x) => x.status === "ok")).toHaveLength(3);
  });

  it("malformed JSON from the model creates no card and does not throw", async () => {
    const llm = fakeLlm(['{"cards": [{"claim": ']);
    const r = await runAdvisors(teams.strong, "new_data", llm, [testAdvisor("data_quality")]);
    expect(r).toEqual({ created: 0, discarded: 0, skipped: null });
    expect(await cardCount(teams.strong)).toBe(0);
    const [run] = await runRows(teams.strong);
    expect(run.status).toBe("error");
    expect(run.error).toMatch(/parse/);
  });

  it("a timeout is logged in agent_runs with status error and is not retried within the same trigger", async () => {
    const id = await firstId("interviews", teams.strong);
    const llm = fakeLlm([{ throw: "timeout" }, cardCiting("interviews", id)]);
    const r = await runAdvisors(teams.strong, "daily", llm, [testAdvisor("gate_readiness")]);
    expect(r.created).toBe(0);
    expect(llm.calls).toBe(1);
    const [run] = await runRows(teams.strong);
    expect(run).toMatchObject({ agent: "gate_readiness", trigger: "daily", status: "error", cards_created: 0 });
    expect(run.error).toMatch(/timeout/);
  });

  it("a batch with zero advisors writes no rows", async () => {
    expect(await runAdvisors(teams.strong, "daily", fakeLlm([]), [])).toEqual({ created: 0, discarded: 0, skipped: null });
    expect(await runRows(teams.strong)).toHaveLength(0);
  });
});

describe("validateCites", () => {
  it("accepts zero cites only for a low-confidence data-gap card", async () => {
    const base = { agent: "data_quality" as const, reasoning: "r", cites: [] };
    const t = teams.strong;
    expect(await validateCites(t, { ...base, claim: "not enough data to say", confidence: "low" })).toBe(true);
    expect(await validateCites(t, { ...base, claim: "Not enough data to say", confidence: "medium" })).toBe(false);
    expect(await validateCites(t, { ...base, claim: "Customers love it", confidence: "low" })).toBe(false);
  });
});

describe("buildRequest", () => {
  const base = { system: "s", user: "u", schema: advisorOutputSchema };
  it("sets effort high only when asked, alongside the format", () => {
    const withEffort = buildRequest({ ...base, model: MODELS.shadow, effort: "high" });
    expect(withEffort.output_config.effort).toBe("high");
    expect(withEffort.output_config.format).toBeTruthy();
    expect("effort" in buildRequest({ ...base, model: MODELS.advisor }).output_config).toBe(false);
  });

  it("sends the server-side fallback for Sonnet and Opus but not for the Haiku drafting model", () => {
    for (const model of [MODELS.advisor, MODELS.shadow]) {
      const r = buildRequest({ ...base, model });
      expect(r).toMatchObject({ fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });
    }
    const draft = buildRequest({ ...base, model: MODELS.drafting });
    expect("fallbacks" in draft).toBe(false);
    expect("betas" in draft).toBe(false);
  });
});
