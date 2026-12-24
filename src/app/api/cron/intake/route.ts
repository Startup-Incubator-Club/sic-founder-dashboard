import { timingSafeEqual } from "node:crypto";
import { githubMode } from "@/lib/intake/github/fromEnv";
import { sweepAllGithub } from "@/lib/intake/github/sync";
import { sweepAllGranola } from "@/lib/intake/granola/sync";
import { sourceMode } from "@/lib/intake/mode";
import { adminClient } from "@/lib/supabase/admin";

/**
 * The intake sweep (design doc "Sync and scheduling"): Vercel Schedules call it at 07:00, 13:00 and
 * 19:00 America/Los_Angeles (`intake-sweep` in vercel.json). Needs `Authorization: Bearer
 * ${CRON_SECRET}`, checked like /api/cron/daily; 401 when the secret is unset.
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): no user session, covers every team. Re-lists each connected team's Granola folder
 * (missed webhook events are never replayed by Granola), and prunes old webhook delivery ids.
 * Each team is swept on its own: one team's failure does not stop the others. GitHub (P4)
 * recomputes each connected team's last 8 weeks of counts (GitHub does not retry webhooks).
 * Sources are isolated: one source failing or misconfigured does not stop the other. Email joins
 * in P5.
 */

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** Stop starting new work this long before maxDuration, so the cursor updates always land. */
const TIME_BUDGET_MS = 240_000;
/** Delivery ids older than this are pruned. Granola retries for 4 days. */
const EVENT_RETENTION_MS = 7 * 86_400_000;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const deadline = Date.now() + TIME_BUDGET_MS;

  const prune = await adminClient()
    .from("intake_webhook_events")
    .delete()
    .lt("received_at", new Date(Date.now() - EVENT_RETENTION_MS).toISOString());
  if (prune.error) console.error("intake cron: could not prune webhook ids:", prune.error.code);
  // P5: Gmail forwarding confirmations are kept 7 days at most (migration 0017).
  const pruneConf = await adminClient()
    .from("inbound_confirmations")
    .delete()
    .lt("received_at", new Date(Date.now() - EVENT_RETENTION_MS).toISOString());
  if (pruneConf.error) console.error("intake cron: could not prune email confirmations:", pruneConf.error.code);

  const granola = await granolaSweep(deadline);
  const github = await githubSweep(deadline);
  const body: Record<string, unknown> = { granola: granola.body };
  // GitHub appears only when switched on, so the answer with every source off stays { granola: "off" }.
  if (github) body.github = github.body;
  const failed = granola.status !== 200 || (github !== null && github.status !== 200);
  return Response.json(body, { status: failed ? 500 : 200 });
}

type Part = { status: number; body: unknown };

async function granolaSweep(deadline: number): Promise<Part> {
  let mode;
  try {
    mode = sourceMode("GRANOLA_MODE");
  } catch {
    console.error("intake cron: GRANOLA_MODE=fake is not allowed on deployed sites");
    return { status: 500, body: { error: "Granola is misconfigured" } };
  }
  if (mode === "off") return { status: 200, body: "off" };

  try {
    const r = await sweepAllGranola({ deadline });
    // Counts only: never note ids, titles or content.
    return {
      status: 200,
      body: {
        teams: r.teams,
        failed: r.failed,
        swept: r.results.length,
        drafts: r.results.reduce((n, x) => n + x.drafts, 0),
        stopped: r.results.filter((x) => x.stoppedBy && x.stoppedBy !== "not_connected").length,
      },
    };
  } catch (e) {
    console.error("intake cron: sweep failed:", e instanceof Error ? e.message : "unknown");
    return { status: 500, body: { error: "Sweep failed" } };
  }
}

async function githubSweep(deadline: number): Promise<Part | null> {
  const mode = githubMode();
  if (mode === "off") return null;
  if (mode === "bad") {
    console.error("intake cron: GITHUB_APP_MODE=fake is not allowed on deployed sites");
    return { status: 500, body: { error: "GitHub is misconfigured" } };
  }
  try {
    const r = await sweepAllGithub({ deadline });
    // Counts only: never repo names or ids.
    return { status: 200, body: { teams: r.teams, failed: r.failed, swept: r.results.length } };
  } catch (e) {
    console.error("intake cron: GitHub sweep failed:", e instanceof Error ? e.name : "unknown");
    return { status: 500, body: { error: "GitHub sweep failed" } };
  }
}
