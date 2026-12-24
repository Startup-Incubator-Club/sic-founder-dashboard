import { anthropicClient, demoLlm, type LlmClient } from "@/lib/agents/llm";

/**
 * The switch for the chat box and paste-in (P1): INTAKE_CHAT_MODE = off | fake | real.
 *
 *   off  (default; unset or anything else): the chat box and the paste-in page are hidden,
 *        and submitChat / submitPaste refuse.
 *   fake: the canned demo LLM client (no network, no cost). Local only: on a Vercel
 *        deployment it throws, like llmFromEnv(), so canned drafts never reach founders.
 *   real: the real Anthropic client. Also needs LLM_MODE=real, so one switch can never
 *        turn on spending by itself (AGENTS.md rule 10).
 *
 * src/lib/intake/mode.ts (P3+) generalises this per source; chat keeps its own switch.
 */
export type ChatMode = "off" | "fake" | "real";

export function chatMode(): ChatMode {
  const v = process.env.INTAKE_CHAT_MODE;
  if (v === "real") {
    if (process.env.LLM_MODE !== "real") {
      throw new Error("INTAKE_CHAT_MODE=real also needs LLM_MODE=real");
    }
    return "real";
  }
  if (v === "fake") {
    if (process.env.VERCEL) throw new Error("INTAKE_CHAT_MODE=fake is not allowed on deployed sites");
    return "fake";
  }
  return "off";
}

/** For pages: a misconfigured switch hides the chat box (and is logged) instead of taking the page down. */
export function chatModeOrOff(): ChatMode {
  try {
    return chatMode();
  } catch (e) {
    console.error("chat intake disabled:", e instanceof Error ? e.message : e);
    return "off";
  }
}

/** The LLM client for a mode that is on. */
export function chatLlm(mode: Exclude<ChatMode, "off">): LlmClient {
  return mode === "real" ? anthropicClient() : demoLlm();
}
