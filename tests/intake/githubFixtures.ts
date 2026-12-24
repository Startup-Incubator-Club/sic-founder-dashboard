import { vi } from "vitest";
import { completeGithubInstall, githubInstallUrl } from "@/lib/intake/github/connect";
import { GITHUB_CONSENT_VERSION } from "@/lib/intake/github/consent";
import { FakeGithub, type FakeInstallation } from "@/lib/intake/github/fromEnv";
import { adminClient } from "../db/helpers";
import type { TeamSetup } from "./granolaFixtures";

/** Shared setup for the GitHub tests. FakeGithub only: never the network. */

export const WEBHOOK_SECRET = "test-github-webhook-secret-0123456789";
export const STATE_SECRET = "test-github-state-secret-0123456789abcdef";

export function stubGithubEnv(): void {
  vi.stubEnv("GITHUB_APP_MODE", "fake");
  vi.stubEnv("GITHUB_APP_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubEnv("GITHUB_APP_STATE_SECRET", STATE_SECRET);
  vi.stubEnv("VERCEL", "");
}

const day = (now: Date, n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

/** One installation (id) with one repo and some activity relative to `now`. */
export function installation(id: number, login: string, now: Date = new Date(), repoId = id + 1): FakeInstallation {
  const repo = `${login}/app`;
  return {
    id,
    account: { id: id + 500, login },
    repos: [{ id: repoId, fullName: repo, private: true }],
    data: {
      [repo]: {
        pulls: [
          { id: id * 10 + 1, number: 1, mergedAt: day(now, 0) },
          { id: id * 10 + 2, number: 2, mergedAt: day(now, 8) },
        ],
        deployments: [
          { id: id * 10 + 3, createdAt: day(now, 0), environment: "Production", succeededAt: day(now, 0) },
          { id: id * 10 + 4, createdAt: day(now, 0), environment: "preview", succeededAt: day(now, 0) },
        ],
        issues: [{ id: id * 10 + 5, number: 3, closedAt: day(now, 1) }],
      },
    },
  };
}

/** Runs the real install flow for the team's founder against `fake`. Returns the result code. */
export async function connectGithubTo(setup: TeamSetup, fake: FakeGithub, installationId: number): Promise<string> {
  const start = await githubInstallUrl(setup.ctx, { consentVersion: GITHUB_CONSENT_VERSION });
  if (!start.ok) throw new Error(`install url failed: ${start.code}`);
  const state = new URL(start.url, "http://x").searchParams.get("state");
  const r = await completeGithubInstall(
    setup.ctx,
    { code: "fake_code", installation_id: String(installationId), setup_action: "install", state },
    { github: fake.deps() },
  );
  return r.code;
}

export async function countsOf(teamId: string) {
  const { data, error } = await adminClient()
    .from("github_weekly_counts")
    .select("*")
    .eq("team_id", teamId)
    .order("week_start", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function installationsOf(teamId: string) {
  const { data, error } = await adminClient().from("github_installations").select("*").eq("team_id", teamId);
  if (error) throw new Error(error.message);
  return data ?? [];
}
