import { timingSafeEqual } from "node:crypto";
import { llmFromEnv } from "@/lib/agents/llm";
import { runAdvisors } from "@/lib/agents/runner";
import { runShadow } from "@/lib/agents/shadow";
import { sendDigest, type DigestResult } from "@/lib/signals/digest";
import { syncAllTeams, type SyncResult } from "@/lib/signals/sync";
import { adminClient } from "@/lib/supabase/admin";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Submissions (tier 2 to 4) with no shadow verdict and no decision: shadows that failed at submit time. */
async function pendingShadowIds(): Promise<string[]> {
  const db = adminClient();
  const [subs, verdicts, decisions] = await Promise.all([
    db.from("gate_submissions").select("id").lte("tier", 4),
    db.from("shadow_verdicts").select("submission_id"),
    db.from("gate_decisions").select("submission_id"),
  ]);
  const err = subs.error ?? verdicts.error ?? decisions.error;
  if (err) throw new Error(`Could not read submissions: ${err.message}`);
  const done = new Set([...(verdicts.data ?? []), ...(decisions.data ?? [])].map((r) => r.submission_id as string));
  return (subs.data ?? []).map((s) => s.id as string).filter((id) => !done.has(id));
}

/** Vercel Schedules call this once a day. Needs `Authorization: Bearer ${CRON_SECRET}`. */
export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const db = adminClient();
  const { data: teams, error } = await db.from("teams").select("id");
  if (error) {
    console.error("cron: could not list teams:", error.message);
    return Response.json({ error: "Could not list teams" }, { status: 500 });
  }

  // Meeting signals and the staff digest are arithmetic, not AI: they run before the LLM
  // check, each on its own, so neither depends on LLM_MODE or on the other's success.
  let signals: SyncResult | { error: string };
  try {
    signals = await syncAllTeams();
  } catch (e) {
    console.error("cron: signals sync failed:", message(e));
    signals = { error: "signals sync failed" };
  }
  let digest: DigestResult | { error: string };
  try {
    digest = await sendDigest();
  } catch (e) {
    console.error("cron: digest failed:", message(e));
    digest = { error: "digest failed" };
  }

  let llm;
  try {
    llm = llmFromEnv();
  } catch (e) {
    console.error("cron:", message(e));
    return Response.json({ error: "LLM is not configured", signals, digest }, { status: 500 });
  }
  const advisorRuns = await Promise.allSettled((teams ?? []).map((t) => runAdvisors(t.id as string, "daily", llm)));
  let failed = 0;
  for (const r of advisorRuns) {
    if (r.status === "rejected") {
      failed += 1;
      console.error("cron: advisor run failed:", message(r.reason));
    }
  }

  let shadowIds: string[] = [];
  try {
    shadowIds = await pendingShadowIds();
  } catch (e) {
    console.error("cron:", message(e));
  }
  const shadowRuns = await Promise.allSettled(shadowIds.map((id) => runShadow(id, llm)));
  for (const r of shadowRuns) {
    if (r.status === "rejected") console.error("cron: shadow run failed:", message(r.reason));
  }

  return Response.json({ teams: (teams ?? []).length, failed, shadows: shadowIds.length, signals, digest });
}
