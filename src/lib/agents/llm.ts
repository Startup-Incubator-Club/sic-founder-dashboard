import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { CITE_TABLES, type CardBody } from "./schemas";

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
  complete<T>(args: {
    model: string;
    system: string;
    user: string;
    schema: z.ZodType<T>;
    timeoutMs: number;
  }): Promise<T>;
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
    }: {
      model: string;
      system: string;
      user: string;
      schema: z.ZodType<T>;
      timeoutMs: number;
    }): Promise<T> {
      try {
        const client = new Anthropic();
        const res = await client.beta.messages.parse(
          {
            model,
            max_tokens: 16000,
            system,
            messages: [{ role: "user", content: user }],
            output_config: { format: betaZodOutputFormat(schema) },
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          },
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
          claim: "Not enough data to give advice yet.",
          reasoning: "There are no interviews, experiments, metrics or decisions logged for this team.",
          confidence: "low",
          cites: [],
        },
      ],
    };
  }
  const cards: CardBody[] = [
    {
      claim: "Your logged evidence points at one assumption worth testing next.",
      reasoning: "These rows are the most recent evidence you logged. Check whether they agree with each other.",
      confidence: "medium",
      cites: cites.slice(0, 2),
    },
  ];
  if (cites.length > 2) {
    cards.push({
      claim: "Some of your recent entries may not be comparable.",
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

// Ordered: the first producer whose output passes the caller's schema wins. The advisor and
// shadow outputs have disjoint required keys (cards vs verdict), so they never both match.
const PRODUCERS: Producer[] = [advisorProducer, shadowProducer];

/** Canned client for local dev and tests: no network, no key, no cost. */
export function demoLlm(): LlmClient {
  return {
    async complete<T>(args: { user: string; schema: z.ZodType<T> }): Promise<T> {
      for (const produce of PRODUCERS) {
        const parsed = args.schema.safeParse(produce(args.user));
        if (parsed.success) return parsed.data;
      }
      throw new LlmError("parse", "demoLlm has no canned answer for this schema.");
    },
  };
}

/** The real client only when LLM_MODE=real; anything else is the demo client (no accidental spend). */
export function llmFromEnv(): LlmClient {
  return process.env.LLM_MODE === "real" ? anthropicClient() : demoLlm();
}
