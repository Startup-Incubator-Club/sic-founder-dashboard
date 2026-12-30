import { timingSafeEqual } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { githubMode } from "@/lib/intake/github/fromEnv";
import { sweepAllGithub } from "@/lib/intake/github/sync";
import { adminClient } from "@/lib/supabase/admin";

/**
 * The GitHub sweep: Vercel Schedules call it at 07:00, 13:00 and 19:00 America/Los_Angeles
 * (`intake-sweep` in vercel.json). Needs `Authorization: Bearer ${CRON_SECRET}`, checked like
 * /api/cron/daily; 401 when the secret is unset.
 *
 * adminClient() path (AGENTS.md rule 1): no user session, covers every team. Prunes old webhook
 * delivery ids, and with GITHUB_APP_MODE on recomputes each connected team's last 8 weeks of
 * counts (GitHub does not retry webhooks). One team's failure does not stop the others.
 */

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** Stop starting new work this long before maxDuration, so the cursor updates always land. */
const TIME_BUDGET_MS = 240_000;
/** Delivery ids older than this are pruned. */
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
  const github = await githubSweep(deadline);
  // GitHub appears only when switched on, so the answer with it off is {}.
  const body: Record<string, unknown> = github ? { github: github.body } : {};
  const failed = github !== null && github.status !== 200;
  return Response.json(body, { status: failed ? 500 : 200 });
}

type Part = { status: number; body: unknown };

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
    Sentry.captureException(e, { tags: { cron: "intake-sweep" } });
    return { status: 500, body: { error: "GitHub sweep failed" } };
  }
}
