import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { MODELS } from "./models";
import { CITE_TABLES, type CardBody, type SprintPrep } from "./schemas";

export type LlmErrorKind = "timeout" | "api" | "refusal" | "parse" | "unknown";

export class LlmError extends Error {
  kind: LlmErrorKind;
  constructor(kind: LlmErrorKind, message: string) {
    super(message);
    this.name = "LlmError";
    this.kind = kind;
  }
}

export interface LlmClient {
  /** True only for the canned demo client. Stored as model 'demo' so fake verdicts are never mistaken for real ones. */
  readonly demo?: boolean;
  complete<T>(args: {
    model: string;
    system: string;
    user: string;
    schema: z.ZodType<T>;
    timeoutMs: number;
    /** Judgment calls (the shadow review) ask for more thought; omit for the model's default. */
    effort?: "high";
  }): Promise<T>;
}

/** The Messages request for one call. Haiku has no server-side fallback, so drafting sends none. */
export function buildRequest<T>(args: {
  model: string;
  system: string;
  user: string;
  schema: z.ZodType<T>;
  effort?: "high";
}) {
  const withFallback = args.model !== MODELS.drafting;
  return {
    model: args.model,
    max_tokens: 16000,
    system: args.system,
    messages: [{ role: "user" as const, content: args.user }],
    output_config: {
      format: betaZodOutputFormat(args.schema),
      ...(args.effort ? { effort: args.effort } : {}),
    },
    ...(withFallback
      ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
      : {}),
  };
}

/** Real client. The SDK client is built inside `complete`, so a missing key is an LlmError at call time. */
export function anthropicClient(): LlmClient {
  return {
    async complete<T>({
      model,
      system,
      user,
      schema,
      timeoutMs,
      effort,
    }: {
      model: string;
      system: string;
      user: string;
      schema: z.ZodType<T>;
      timeoutMs: number;
      effort?: "high";
    }): Promise<T> {
      try {
        const client = new Anthropic();
        const res = await client.beta.messages.parse(
          buildRequest({ model, system, user, schema, effort }),
          { timeout: timeoutMs, maxRetries: 0 },
        );
        if (res.stop_reason === "refusal") throw new LlmError("refusal", "The model refused.");
        if (res.parsed_output == null) throw new LlmError("parse", "No parsed output.");
        return res.parsed_output as T;
      } catch (e) {
        if (e instanceof LlmError) throw e;
        const message = e instanceof Error ? e.message : String(e);
        if (e instanceof Anthropic.APIConnectionTimeoutError) throw new LlmError("timeout", message);
        if (e instanceof Anthropic.APIError) throw new LlmError("api", message);
        throw new LlmError("unknown", message);
      }
    },
  };
}

type Producer = (user: string) => unknown;

const TAG = new RegExp(`\\[(${CITE_TABLES.join("|")}):([0-9a-f-]{36})\\]`, "g");

/** Canned advisor cards citing real row tags found in the prompt; a data-gap card when there are none. */
const advisorProducer: Producer = (user) => {
  const cites: CardBody["cites"] = [];
  const seen = new Set<string>();
  for (const m of user.matchAll(TAG)) {
    if (seen.has(m[0])) continue;
    seen.add(m[0]);
    cites.push({ table: m[1] as CardBody["cites"][number]["table"], id: m[2] });
  }
  if (cites.length === 0) {
    return {
      cards: [
        {
          claim: "(demo) Not enough data to give advice yet.",
          reasoning: "There are no interviews, experiments, metrics or decisions logged for this team.",
          confidence: "low",
          cites: [],
        },
      ],
    };
  }
  const cards: CardBody[] = [
    {
      claim: "(demo) Your logged evidence points at one assumption worth testing next.",
      reasoning: "These rows are the most recent evidence you logged. Check whether they agree with each other.",
      confidence: "medium",
      cites: cites.slice(0, 2),
    },
  ];
  if (cites.length > 2) {
    cards.push({
      claim: "(demo) Some of your recent entries may not be comparable.",
      reasoning: "These entries differ in how they were recorded. Consider logging them the same way.",
      confidence: "low",
      cites: cites.slice(2, 4),
    });
  }
  return { cards };
};

/** Canned shadow verdict: pass when the prompt's computed facts say the checklist is complete. */
const shadowProducer: Producer = (user) => ({
  verdict: user.includes("Checklist complete: yes") ? "pass" : "sprint_again",
  reasons: "Canned demo output, not a real review: the verdict only follows the checklist facts.",
});

/** Canned sprint-circle draft citing the row tags found in the prompt; "Not enough data" when there are none. */
const sprintPrepProducer: Producer = (user) => {
  const cites: SprintPrep["cites"] = [];
  const seen = new Set<string>();
  for (const m of user.matchAll(TAG)) {
    if (seen.has(m[0])) continue;
    seen.add(m[0]);
    cites.push({ table: m[1] as SprintPrep["cites"][number]["table"], id: m[2] });
  }
  if (cites.length === 0) {
    const none = "(demo) Not enough data yet: log an interview or an experiment first.";
    return { thought: none, ran: none, learned: none, decided: none, cites: [] };
  }
  return {
    thought: "(demo) I thought the problem I heard about is real and comes up often. (Canned demo draft.)",
    ran: "I ran the experiments I logged to test it. (Canned demo draft.)",
    learned: "What I learned is in the results I wrote down. Check them against my success bars. (Canned demo draft.)",
    decided: "My next step follows from those results; I will write it down as a decision. (Canned demo draft.)",
    cites: cites.slice(0, 6),
  };
};

// Ordered: the first producer whose output passes the caller's schema wins. The advisor,
// shadow and sprint-prep outputs have disjoint required keys (cards / verdict / thought), so
// no two of them ever satisfy the same schema.
const PRODUCERS: Producer[] = [advisorProducer, shadowProducer, sprintPrepProducer];

/** Canned client for local dev and tests: no network, no key, no cost. */
export function demoLlm(): LlmClient {
  return {
    demo: true,
    async complete<T>(args: { user: string; schema: z.ZodType<T> }): Promise<T> {
      for (const produce of PRODUCERS) {
        const parsed = args.schema.safeParse(produce(args.user));
        if (parsed.success) return parsed.data;
      }
      throw new LlmError("parse", "demoLlm has no canned answer for this schema.");
    },
  };
}

/**
 * The real client only when LLM_MODE=real; locally anything else is the demo client (no accidental spend).
 * On a Vercel deployment the demo client is never allowed: fake advice would reach founders and a fake
 * shadow verdict would be stored for good. Callers run in after(), the cron or the prep action, which
 * all catch and log, so this fails loudly there instead of silently serving demo output.
 */
export function llmFromEnv(): LlmClient {
  if (process.env.LLM_MODE === "real") return anthropicClient();
  if (process.env.VERCEL) throw new Error("LLM is not configured: set LLM_MODE=real on deployed sites");
  return demoLlm();
}
