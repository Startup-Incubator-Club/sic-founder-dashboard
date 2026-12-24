import type { LlmClient } from "@/lib/agents/llm";
import { fakeLlm, type ScriptEntry } from "./fakeLlm";

/** Every argument an intake call passed to `complete`, minus the schema. */
export type RecordedCall = {
  model: string;
  system: string;
  user: string;
  timeoutMs: number;
  maxTokens?: number;
  fallback?: false;
};

export type RecordingLlm = LlmClient & { calls: number; seen: RecordedCall[] };

/** fakeLlm with a record of what each call sent. No network. */
export function recordingLlm(script: ScriptEntry[]): RecordingLlm {
  const inner = fakeLlm(script);
  const client: RecordingLlm = {
    calls: 0,
    seen: [],
    async complete(args) {
      client.calls += 1;
      const { model, system, user, timeoutMs, maxTokens, fallback } = args;
      client.seen.push({ model, system, user, timeoutMs, maxTokens, fallback });
      return inner.complete(args);
    },
  };
  return client;
}

/** A clock fixed at 2026-12-20 noon Pacific, so the log window is 2026-01-01 to 2026-12-21. */
export const NOW = new Date("2026-12-20T20:00:00Z");
export const ITEM_DATE = "2026-12-18";
