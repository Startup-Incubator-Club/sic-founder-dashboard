import { after } from "next/server";
import { z } from "zod";
import { isProductionEnvironment } from "@/lib/intake/github/client";
import { githubFromEnv, githubMode } from "@/lib/intake/github/fromEnv";
import { parseDeliveryId, verifyGithubSignature } from "@/lib/intake/github/verify";
import {
  GITHUB_RECOUNT_DEBOUNCE_MS,
  installationStateAtGithub,
  linkedInstallation,
  removeInstallation,
  suspendInstallation,
  syncTeamCounts,
  unsuspendInstallation,
  updateRepoIds,
  weeksToCover,
} from "@/lib/intake/github/sync";
import { adminClient } from "@/lib/supabase/admin";

/**
 * GitHub App webhook receiver (one URL for the App).
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): GitHub calls it with no user session. It verifies X-Hub-Signature-256 over the raw
 * body with GITHUB_APP_WEBHOOK_SECRET BEFORE parsing anything, records X-GitHub-Delivery for
 * replay protection, and acts only on installations it already knows (linked through the install
 * callback). The team always comes from our installation row, never from the payload.
 *
 * GitHub allows 10 s for a reply and does not retry failures by itself (a manual "Redeliver"
 * reuses the delivery id), so recounting runs in after() and the sweep three times a day
 * reconciles anything missed. When handling fails after the delivery id was recorded, the
 * record is deleted before answering 500, so a redelivery is processed, not taken for a replay.
 *
 * GitHub signs the body only, not X-GitHub-Delivery, so a captured body could be replayed under
 * a new id. Recounts read the API, so that changes nothing for them. installation deleted,
 * suspend and unsuspend are acted on only when GitHub's own answer (GET /app/installations/{id},
 * App JWT) agrees: 404 or suspended_at for deleted/suspend, active for unsuspend.
 *
 * Handled: installation deleted (removed, and the team disconnected when it was the last one),
 * suspend (paused, consent kept) and unsuspend (resumed if still ours), installation_repositories
 * added/removed (repo ids), pull_request closed+merged, issues closed, deployment_status success
 * in production (recount the affected weeks, debounced). Every other event answers 200 and does
 * nothing. Never logs the body or headers.
 *
 * Answers: 404 when GITHUB_APP_MODE is off; 401 on any signature problem or when the secret is
 * unset; 400 without a delivery id; 413 for an oversized body; 200 otherwise.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_BODY_BYTES = 2 * 1024 * 1024;

const Id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const Payload = z.looseObject({
  action: z.string().max(100).optional(),
  installation: z.looseObject({ id: Id }).optional(),
  pull_request: z.looseObject({ merged: z.boolean().nullish(), merged_at: z.string().max(40).nullish() }).optional(),
  issue: z.looseObject({ closed_at: z.string().max(40).nullish() }).optional(),
  deployment_status: z.looseObject({ state: z.string().max(40).optional(), created_at: z.string().max(40).nullish() }).optional(),
  deployment: z.looseObject({ environment: z.string().max(200).optional(), production_environment: z.boolean().optional() }).optional(),
  repositories_added: z.array(z.looseObject({ id: Id })).max(1000).optional(),
  repositories_removed: z.array(z.looseObject({ id: Id })).max(1000).optional(),
});

const ok = (extra: Record<string, unknown> = {}) => Response.json({ ok: true, ...extra });

/** Which counted event this is, and when it happened; null for everything we ignore. */
function countedEvent(event: string, p: z.infer<typeof Payload>): { at: string | null } | null {
  if (event === "pull_request" && p.action === "closed" && p.pull_request?.merged === true) {
    return { at: p.pull_request.merged_at ?? null };
  }
  if (event === "issues" && p.action === "closed") return { at: p.issue?.closed_at ?? null };
  if (
    event === "deployment_status" &&
    p.deployment_status?.state === "success" &&
    isProductionEnvironment(p.deployment?.environment ?? "", p.deployment?.production_environment)
  ) {
    return { at: p.deployment_status.created_at ?? null };
  }
  return null;
}

export async function POST(req: Request): Promise<Response> {
  if (githubMode() === "off" || githubMode() === "bad") return new Response(null, { status: 404 });
  const secret = process.env.GITHUB_APP_WEBHOOK_SECRET?.trim();
  if (!secret) {
    console.error("github webhook: GITHUB_APP_WEBHOOK_SECRET is not set");
    return new Response(null, { status: 401 });
  }

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return new Response(null, { status: 413 });

  if (!verifyGithubSignature(raw, req.headers.get("x-hub-signature-256"), secret)) {
    return new Response(null, { status: 401 });
  }
  const delivery = parseDeliveryId(req.headers.get("x-github-delivery"));
  if (!delivery) return new Response(null, { status: 400 });
  const event = (req.headers.get("x-github-event") ?? "").trim().toLowerCase();
  if (!/^[a-z_]{1,50}$/.test(event)) return ok({ ignored: true });

  let payload: z.infer<typeof Payload>;
  try {
    payload = Payload.parse(JSON.parse(raw));
  } catch {
    return ok({ ignored: true });
  }
  const installationId = payload.installation?.id;
  if (!installationId) return ok({ ignored: true });

  const db = adminClient();
  let linked;
  try {
    linked = await linkedInstallation(installationId, db);
  } catch {
    return new Response(null, { status: 500 });
  }
  // Installations we never linked (someone installed the App without the hub's flow), or whose
  // team is no longer connected: nothing to do. A paused (suspended) one only hears unsuspend
  // and deleted.
  const lifecycle = event === "installation" && ["deleted", "suspend", "unsuspend"].includes(payload.action ?? "");
  if (!linked || (linked.removed && !lifecycle)) return ok({ ignored: true });
  const known = linked;

  // Replay protection: the first delivery of an id wins. One URL for the whole App and globally
  // unique delivery ids, so connection_id is null (0015's unique key treats nulls as equal). That
  // also keeps the id across a disconnect and reconnect: nothing deletes it but the 7-day prune.
  const seen = await db.from("intake_webhook_events").insert({ source: "github", event_id: delivery, connection_id: null });
  if (seen.error) {
    if (seen.error.code === "23505") return ok({ duplicate: true });
    return new Response(null, { status: 500 });
  }
  /** Handling failed: forget the delivery id so GitHub's "Redeliver" (same id) is processed. */
  const fail = async (): Promise<Response> => {
    const undo = await db.from("intake_webhook_events").delete().eq("source", "github").is("connection_id", null).eq("event_id", delivery);
    if (undo.error) console.error("github webhook: could not release the delivery id:", undo.error.code);
    return new Response(null, { status: 500 });
  };

  try {
    if (lifecycle) {
      const state = await installationStateAtGithub(githubFromEnv(), installationId);
      const action = payload.action;
      if (state === "gone" && (action === "deleted" || action === "suspend")) {
        await removeInstallation(installationId, { db });
        return ok();
      }
      if (state === "suspended" && (action === "deleted" || action === "suspend")) {
        await suspendInstallation(installationId, { db });
        return ok();
      }
      if (state === "active" && action === "unsuspend") {
        const teamId = await unsuspendInstallation(installationId, { db });
        if (teamId) after(() => recount(teamId, null, false));
        return ok();
      }
      console.error(`github webhook: installation ${action} not confirmed by GitHub (${state}); ignored`);
      return ok({ ignored: true });
    }
    if (event === "installation_repositories" && (payload.action === "added" || payload.action === "removed")) {
      const teamId = await updateRepoIds(
        installationId,
        {
          added: (payload.repositories_added ?? []).map((r) => r.id),
          removed: (payload.repositories_removed ?? []).map((r) => r.id),
        },
        { db },
      );
      if (teamId) after(() => recount(teamId, null, false));
      return ok();
    }
  } catch {
    return fail();
  }

  const counted = countedEvent(event, payload);
  if (!counted) return ok({ ignored: true });
  after(() => recount(known.teamId, counted.at, true));
  return ok();
}

async function recount(teamId: string, at: string | null, debounce: boolean): Promise<void> {
  try {
    await syncTeamCounts(teamId, {
      weeks: at ? weeksToCover(at, new Date()) : undefined,
      debounceMs: debounce ? GITHUB_RECOUNT_DEBOUNCE_MS : undefined,
    });
  } catch (e) {
    console.error("github webhook: recount failed; the sweep will retry:", e instanceof Error ? e.name : "unknown");
  }
}
