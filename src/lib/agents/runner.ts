import { randomUUID } from "node:crypto";
import { loadTeamData } from "@/lib/data/teamData";
import type { TeamData } from "@/lib/data/types";
import { adminClient } from "@/lib/supabase/admin";
import { ADVISORS } from "./advisors";
import { DAILY_RUN_CAP_PER_TEAM, NEW_DATA_DEBOUNCE_MS } from "./limits";
import { LlmError, type LlmClient } from "./llm";
import { MODELS } from "./models";
import type { AdvisorName, Card } from "./schemas";

export type Advisor = {
  name: AdvisorName;
  run(data: TeamData, llm: LlmClient): Promise<Card[]>;
};

export type RunTrigger = "new_data" | "daily";

const DAY_MS = 86_400_000;
const DATA_GAP = /^(\(demo\) )?not enough data/i;
const TABLES = ["interviews", "experiments", "metric_points", "decisions"] as const;

/** Every cite must exist with this team's id. Zero cites is valid only for a low-confidence data-gap card. */
export async function validateCites(teamId: string, card: Card): Promise<boolean> {
  if (card.cites.length === 0) {
    return card.confidence === "low" && DATA_GAP.test(card.claim.trim());
  }
  const db = adminClient();
  for (const cite of card.cites) {
    if (!(TABLES as readonly string[]).includes(cite.table)) return false;
    const { data, error } = await db
      .from(cite.table)
      .select("id")
      .eq("id", cite.id)
      .eq("team_id", teamId)
      .maybeSingle();
    // A malformed uuid makes Postgres error; that is just "does not exist" here.
    if (error || !data) return false;
  }
  return true;
}

/**
 * True while the team has fewer than the cap of batches in the 24h before `now`.
 * The cap is soft under concurrency: two simultaneous triggers can both pass. Accepted for v1.
 */
export async function canRun(teamId: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const { data, error } = await adminClient()
    .from("agent_runs")
    .select("batch_id")
    .eq("team_id", teamId)
    .gte("started_at", since)
    .lte("started_at", now.toISOString());
  if (error) throw new Error(`Could not read agent runs: ${error.message}`);
  return new Set((data ?? []).map((r) => r.batch_id as string)).size < DAILY_RUN_CAP_PER_TEAM;
}

/** True when a batch for this team started within the debounce window before `now`. */
export async function recentlyRan(teamId: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - NEW_DATA_DEBOUNCE_MS).toISOString();
  const { data, error } = await adminClient()
    .from("agent_runs")
    .select("batch_id")
    .eq("team_id", teamId)
    .gte("started_at", since)
    .limit(1);
  if (error) throw new Error(`Could not read agent runs: ${error.message}`);
  return (data ?? []).length > 0;
}

type Outcome = { created: number; discarded: number; error: string | null };

async function runOne(
  teamId: string,
  batchId: string,
  advisor: Advisor,
  data: TeamData,
  llm: LlmClient,
): Promise<Outcome> {
  try {
    const cards = await advisor.run(data, llm);
    const valid: Card[] = [];
    let discarded = 0;
    for (const card of cards) {
      if (await validateCites(teamId, card)) valid.push(card);
      else discarded += 1;
    }
    if (valid.length > 0) {
      const { error } = await adminClient()
        .from("advisor_cards")
        .insert(
          valid.map((c) => ({
            team_id: teamId,
            batch_id: batchId,
            agent: advisor.name,
            claim: c.claim,
            reasoning: c.reasoning,
            confidence: c.confidence,
            cites: c.cites,
          })),
        );
      if (error) throw new Error(`Could not save cards: ${error.message}`);
    }
    return { created: valid.length, discarded, error: null };
  } catch (e) {
    const error = e instanceof LlmError ? `${e.kind}: ${e.message}` : e instanceof Error ? e.message : String(e);
    return { created: 0, discarded: 0, error };
  }
}

/**
 * One call = one batch. Advisors run independently (one failing never blocks another) and
 * nothing is retried within a trigger. Never throws for advisor or LLM failures.
 */
export async function runAdvisors(
  teamId: string,
  trigger: RunTrigger,
  llm: LlmClient,
  advisors: Advisor[] = ADVISORS,
): Promise<{ created: number; discarded: number; skipped: "cap" | "debounce" | null }> {
  if (advisors.length === 0) return { created: 0, discarded: 0, skipped: null };
  // The daily sweep is bounded by its schedule (once a day), so it is exempt from the cap and the debounce.
  if (trigger === "new_data") {
    const now = new Date();
    if (!(await canRun(teamId, now))) return { created: 0, discarded: 0, skipped: "cap" };
    if (await recentlyRan(teamId, now)) return { created: 0, discarded: 0, skipped: "debounce" };
  }

  const data = await loadTeamData(adminClient(), teamId);
  const batchId = randomUUID();
  const results = await Promise.all(
    advisors.map(async (advisor) => {
      const startedAt = new Date().toISOString();
      const out = await runOne(teamId, batchId, advisor, data, llm);
      return { advisor, startedAt, out };
    }),
  );

  const { error } = await adminClient()
    .from("agent_runs")
    .insert(
      results.map(({ advisor, startedAt, out }) => ({
        team_id: teamId,
        batch_id: batchId,
        agent: advisor.name,
        trigger,
        model: llm.demo ? "demo" : MODELS.advisor,
        status: out.error ? "error" : "ok",
        error: out.error,
        cards_created: out.created,
        cards_discarded: out.discarded,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
      })),
    );
  if (error) throw new Error(`Could not log agent runs: ${error.message}`);

  return {
    created: results.reduce((n, r) => n + r.out.created, 0),
    discarded: results.reduce((n, r) => n + r.out.discarded, 0),
    skipped: null,
  };
}
