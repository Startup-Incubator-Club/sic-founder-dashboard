/**
 * Per-source on/off switch (design doc, "Env vars"). Each source takes `off`, `fake` or `real`.
 * Unset, or any value other than exactly `real` or `fake`, is `off`. On Vercel, `fake` throws,
 * following `llmFromEnv` and `sendEmail`: a deployed site must never run on canned data.
 * Real model calls still also need LLM_MODE=real.
 */

export const SOURCE_MODE_VARS = ["GRANOLA_MODE", "GITHUB_APP_MODE", "INBOUND_EMAIL_MODE", "INTAKE_CHAT_MODE"] as const;

export type SourceModeVar = (typeof SOURCE_MODE_VARS)[number];
export type SourceMode = "off" | "fake" | "real";

export function sourceMode(name: SourceModeVar, env: NodeJS.ProcessEnv = process.env): SourceMode {
  const value = env[name];
  if (value === "real") return "real";
  if (value === "fake") {
    // VERCEL, not NODE_ENV: local `next start` is production too.
    if (env.VERCEL) throw new Error(`${name}=fake is not allowed on deployed sites: set it to real or leave it unset`);
    return "fake";
  }
  return "off";
}

/** True when the source is `fake` or `real`. Still throws for `fake` on Vercel. */
export function sourceEnabled(name: SourceModeVar, env: NodeJS.ProcessEnv = process.env): boolean {
  return sourceMode(name, env) !== "off";
}
