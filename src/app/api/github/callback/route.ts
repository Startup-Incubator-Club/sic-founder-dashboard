import { after } from "next/server";
import { completeGithubInstall } from "@/lib/intake/github/connect";
import { githubMode } from "@/lib/intake/github/fromEnv";
import { syncTeamCounts } from "@/lib/intake/github/sync";
import { getCtx } from "@/lib/supabase/server";

/**
 * GitHub App install callback ("Callback URL" with "Request user authorization (OAuth) during
 * installation" on). GitHub sends the founder here with `code`, `installation_id`,
 * `setup_action` and our signed `state`.
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off), through completeGithubInstall in src/lib/intake/github/connect.ts: the session must
 * be the founder the state was made for, a founder of the state's team (read through RLS), and
 * GitHub must list the installation for the user who just authorized. `installation_id` from the
 * query is untrusted until then. No token is stored. The first sync runs after the redirect.
 *
 * Always answers with a redirect to /connections carrying a short status code (never a token,
 * a GitHub message or an id), except 404 when GITHUB_APP_MODE is off.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function back(req: Request, code: string): Response {
  return Response.redirect(new URL(`/connections?github=${code}`, req.url), 303);
}

export async function GET(req: Request): Promise<Response> {
  if (githubMode() === "off") return new Response(null, { status: 404 });
  const ctx = await getCtx();
  if (!ctx) return Response.redirect(new URL("/login", req.url), 303);
  if (ctx.role !== "founder") return Response.redirect(new URL("/staff", req.url), 303);

  const p = new URL(req.url).searchParams;
  let result;
  try {
    result = await completeGithubInstall(ctx, {
      code: p.get("code"),
      installation_id: p.get("installation_id"),
      setup_action: p.get("setup_action"),
      state: p.get("state"),
    });
  } catch (e) {
    console.error("github callback: failed:", e instanceof Error ? e.name : "unknown");
    return back(req, "failed");
  }
  if (result.code === "connected" && result.teamId) {
    const teamId = result.teamId;
    after(async () => {
      try {
        await syncTeamCounts(teamId);
      } catch (e) {
        console.error("github callback: first sync failed; the sweep will retry:", e instanceof Error ? e.name : "unknown");
      }
    });
  }
  return back(req, result.code);
}
