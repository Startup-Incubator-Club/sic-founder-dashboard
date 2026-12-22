import type { z } from "zod";
import { LlmError, type LlmClient } from "@/lib/agents/llm";

export type ThrowMarker = { throw: "timeout" | "api" | "refusal" | "unknown" };
export type ScriptEntry = ThrowMarker | string | Record<string, unknown>;

export type FakeLlm = LlmClient & { calls: number };

/** Each `complete` call consumes the next script entry. No network. */
export function fakeLlm(script: ScriptEntry[]): FakeLlm {
  let next = 0;
  const client: FakeLlm = {
    calls: 0,
    async complete<T>(args: { schema: z.ZodType<T> }): Promise<T> {
      client.calls += 1;
      if (next >= script.length) throw new Error("fakeLlm: script exhausted");
      const entry = script[next++];
      if (typeof entry === "string") {
        let json: unknown;
        try {
          json = JSON.parse(entry);
        } catch {
          throw new LlmError("parse", "Model output was not valid JSON.");
        }
        return parseOrThrow(args.schema, json);
      }
      if ("throw" in entry && typeof entry.throw === "string") {
        throw new LlmError(entry.throw as ThrowMarker["throw"], `fakeLlm ${entry.throw}`);
      }
      return parseOrThrow(args.schema, entry);
    },
  };
  return client;
}

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new LlmError("parse", "Model output did not match the schema.");
  return r.data;
}
