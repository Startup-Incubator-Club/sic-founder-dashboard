import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
// The home page keeps the cohort medians in Next's cache, which only exists in a running server.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import HomePage from "@/app/(founder)/(gated)/page";
import ConnectionsPage from "@/app/(founder)/(gated)/connections/page";
import { disconnectGithubAction, reconsentGithubAction, startGithubInstallAction } from "@/app/(founder)/(gated)/connections/github-actions";
import { GITHUB_MESSAGES, githubNotice } from "@/app/(founder)/(gated)/connections/github-messages";
import FounderDetailPage from "@/app/staff/founder/[teamId]/page";
import { GithubWeekly } from "@/components/github/GithubWeekly";
import { AccessLogList } from "@/components/staff/AccessLogList";
import { accessWhat } from "@/lib/data/accessLog";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { githubWeeksForStaff, lastWeeks } from "@/lib/data/github";
import { GITHUB_CONSENT_TEXT, GITHUB_CONSENT_VERSION, GITHUB_STAFF_NOTICE } from "@/lib/intake/github/consent";
import { FakeGithub, setFakeGithub } from "@/lib/intake/github/fromEnv";
import { syncTeamCounts } from "@/lib/intake/github/sync";
import { getCtx, serverClient } from "@/lib/supabase/server";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";
import { makeTeam, type TeamSetup } from "../intake/teamFixtures";
import { connectGithubTo, installation, stubGithubEnv } from "../intake/githubFixtures";

const admin = adminClient();
const html = (el: unknown) => renderToStaticMarkup(el as ReactElement);
const BANNED = /\b(ready|passed|cleared)\b/i;
let team: TeamSetup;
let fake: FakeGithub;

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const ctxFor = async (id: string): Promise<Ctx> => ctxFromClient(await asUser(id));
const auditWhat = async (teamId: string) =>
  ((await admin.from("audit_log").select("what").eq("team_id", teamId)).data ?? []).map((r) => r.what as string);
const connectAndCount = async () => {
  expect(await connectGithubTo(team, fake, 41)).toBe("connected");
  await syncTeamCounts(team.teamId, { github: fake.deps() });
};
/** Just the GitHub part of a rendered page. */
const githubPart = (page: string) => {
  const start = page.indexOf("GitHub this week");
  return start < 0 ? "" : page.slice(start, page.indexOf("</section>", start));
};

beforeEach(async () => {
  stubGithubEnv();
  vi.stubEnv("GRANOLA_MODE", "");
  vi.stubEnv("INTAKE_CHAT_MODE", "");
  await resetDb();
  team = await makeTeam("GitHub Team");
  fake = new FakeGithub([installation(41, "team-a")]);
  setFakeGithub(fake);
  vi.mocked(getCtx).mockResolvedValue(team.ctx);
  vi.mocked(serverClient).mockResolvedValue(team.ctx.db as never);
});

afterEach(() => {
  setFakeGithub(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GitHub consent text", () => {
  it("is versioned, code-blind, names who sees the numbers, and says how to leave", () => {
    expect(GITHUB_CONSENT_VERSION).toBe("github-v2");
    expect(GITHUB_CONSENT_TEXT).toContain(GITHUB_STAFF_NOTICE);
    const all = GITHUB_CONSENT_TEXT.join(" ");
    expect(all).toMatch(/never read your code, diffs, file contents or commit messages/);
    expect(all).toMatch(/SIC staff and the Keshif partner will see your weekly GitHub numbers/);
    expect(all).toMatch(/merged pull requests, production deployments, active days, issues closed/);
    expect(all).toMatch(/disconnect at any time/);
    expect(all).toMatch(/No AI reads anything from GitHub/);
    // v2: says what passes through memory and that the account name is stored.
    expect(all).toMatch(/title and description: they pass through the server's memory/);
    expect(all).toMatch(/discard them without storing them/);
    expect(all).toMatch(/the name of the GitHub account or organization you install on/);
    expect(all).not.toMatch(/We read the dates of/);
    expect(all).not.toMatch(BANNED);
    for (const m of Object.values(GITHUB_MESSAGES)) expect(m).not.toMatch(BANNED);
  });
});

describe("/connections: GitHub", { timeout: 60_000 }, () => {
  it("not connected: the consent list, the checkbox and the Connect GitHub button", async () => {
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("<h2>GitHub</h2>");
    expect(page).toContain("Connect GitHub");
    expect(page).toContain(`<input type="checkbox" required="" name="consent" value="github-v2"/>`);
    expect(page).toContain("SIC staff and the Keshif partner will see your weekly GitHub numbers");
  });

  it("GITHUB_APP_MODE off: no connect form", async () => {
    vi.stubEnv("GITHUB_APP_MODE", "");
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("GitHub connections are not switched on");
    expect(page).not.toContain("Connect GitHub");
  });

  it("the install action needs the consent tick, then goes to the install URL with a signed state", async () => {
    expect(await startGithubInstallAction({}, form({}))).toEqual({ ok: false, message: GITHUB_MESSAGES.consent_required });
    await expect(startGithubInstallAction({}, form({ consent: GITHUB_CONSENT_VERSION }))).rejects.toThrow(
      /REDIRECT:\/api\/github\/callback\?code=fake_code&installation_id=1000001&setup_action=install&state=/,
    );
    // Nothing stored before GitHub sends the founder back.
    expect((await admin.from("intake_connections").select("id")).data).toEqual([]);
  });

  it("connected: account, repo count, the sharing reminder and disconnect; never ids or tokens", async () => {
    await connectAndCount();
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("Connected");
    expect(page).toContain("team-a (1 repository)");
    expect(page).toContain("SIC staff and the Keshif partner see your weekly numbers");
    expect(page).toContain("Disconnect GitHub");
    expect(page).toContain("GitHub sync log");
    expect(page).not.toContain(">41<");
    expect(page).not.toMatch(/ghu_|ghs_/);
  });

  it("shows the callback's status message, and nothing for an unknown code", async () => {
    const page = html(await ConnectionsPage({ searchParams: Promise.resolve({ github: "bad_state" }) }));
    expect(page).toContain(GITHUB_MESSAGES.bad_state);
    expect(githubNotice("<script>")).toBeNull();
    expect(githubNotice("toString")).toBeNull();
    expect(githubNotice(["connected"])).toBeNull();
    expect(githubNotice("connected")).toEqual({ ok: true, message: GITHUB_MESSAGES.connected });
  });

  it("a connection agreed under an older text: asked again, nothing read until the founder agrees", async () => {
    await connectAndCount();
    await admin.from("intake_connections").update({ consent_version: "github-v1" }).eq("team_id", team.teamId).eq("source", "github");
    let page = html(await ConnectionsPage({}));
    expect(page).toContain("We changed what we tell you about GitHub");
    expect(page).toContain("Agree and keep counting");
    expect(page).toContain(`value="github-v2"`);
    expect((await syncTeamCounts(team.teamId, { github: fake.deps() })).stoppedBy).toBe("consent_outdated");

    expect(await reconsentGithubAction({}, form({}))).toEqual({ ok: false, message: GITHUB_MESSAGES.consent_required });
    expect(await reconsentGithubAction({}, form({ consent: "github-v1" }))).toEqual({ ok: false, message: GITHUB_MESSAGES.consent_required });
    expect((await reconsentGithubAction({}, form({ consent: GITHUB_CONSENT_VERSION }))).ok).toBe(true);
    const conn = await admin.from("intake_connections").select("consent_version, consented_by").eq("team_id", team.teamId).single();
    expect(conn.data).toEqual({ consent_version: "github-v2", consented_by: team.founderId });
    page = html(await ConnectionsPage({}));
    expect(page).not.toContain("We changed what we tell you about GitHub");
    expect((await syncTeamCounts(team.teamId, { github: fake.deps() })).stoppedBy).toBeNull();
  });

  it("agreeing again needs a live connection", async () => {
    expect(await reconsentGithubAction({}, form({ consent: GITHUB_CONSENT_VERSION }))).toEqual({
      ok: false,
      message: GITHUB_MESSAGES.not_connected,
    });
  });

  it("disconnect needs the tick, then uninstalls and deletes the numbers", async () => {
    await connectAndCount();
    expect(await disconnectGithubAction({}, form({}))).toEqual({ ok: false, message: "Tick the box to confirm." });
    const r = await disconnectGithubAction({}, form({ confirm: "yes" }));
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/uninstalled from GitHub/);
    expect((await admin.from("github_weekly_counts").select("team_id")).data).toEqual([]);
    expect(html(await ConnectionsPage({}))).toContain("Connect GitHub");
  });
});

describe("GitHub this week: founder home", { timeout: 60_000 }, () => {
  it("shows the four numbers and the last four weeks while connected", async () => {
    await connectAndCount();
    const page = html(await HomePage());
    const part = githubPart(page);
    expect(part).toContain("Merged pull requests");
    expect(part).toContain("Production deployments");
    expect(part).toContain("Active days");
    expect(part).toContain("Issues closed");
    expect(part).toContain("Last 4 weeks");
    expect(part).not.toMatch(/commit/i);
    expect(part).not.toMatch(BANNED);
  });

  it("is absent when GitHub is not connected", async () => {
    const page = html(await HomePage());
    expect(page).not.toContain("GitHub this week");
  });
});

describe("GitHub this week: staff founder page", { timeout: 60_000 }, () => {
  it("shown to staff and keshif when shared, audited as github_counts, listed at /access in plain words", async () => {
    await connectAndCount();
    for (const role of ["staff", "keshif"] as const) {
      await admin.from("audit_log").delete().eq("team_id", team.teamId);
      const viewer = await createTestUser(role);
      vi.mocked(getCtx).mockResolvedValue(await ctxFor(viewer.id));
      const page = html(await FounderDetailPage({ params: Promise.resolve({ teamId: team.teamId }) }));
      expect(page).toContain("GitHub this week");
      expect(githubPart(page)).not.toMatch(BANNED);
      expect(await auditWhat(team.teamId)).toContain("github_counts");
    }
    expect(accessWhat("github_counts")).toBe("Saw the team's GitHub weekly numbers");
    // On /access the label sits mid-sentence: only its first letter is lowered, so GitHub keeps its capitals.
    const at = "2026-12-20T20:00:00Z";
    const list = html(
      <AccessLogList
        entries={[
          { at, what: "github_counts", readerName: "Sam", readerRole: "staff" },
          { at, what: "team_data", readerName: "Sam", readerRole: "staff" },
        ]}
      />,
    );
    expect(list).toContain("saw the team&#x27;s GitHub weekly numbers");
    expect(list).not.toContain("github weekly");
    expect(list).toContain("opened the team data");
  });

  it("not shown, and not audited, when the founder does not share", async () => {
    await connectAndCount();
    await admin.from("intake_connections").update({ settings: {} }).eq("team_id", team.teamId).eq("source", "github");
    const staff = await createTestUser("staff");
    const ctx = await ctxFor(staff.id);
    vi.mocked(getCtx).mockResolvedValue(ctx);
    const page = html(await FounderDetailPage({ params: Promise.resolve({ teamId: team.teamId }) }));
    expect(page).not.toContain("GitHub this week");
    expect(await auditWhat(team.teamId)).not.toContain("github_counts");
    expect(await githubWeeksForStaff(ctx, team.teamId)).toBeNull();
  });

  it("never shown to reviewers", async () => {
    await connectAndCount();
    const reviewer = await createTestUser("reviewer");
    const ctx = await ctxFor(reviewer.id);
    vi.mocked(getCtx).mockResolvedValue(ctx);
    const page = html(await FounderDetailPage({ params: Promise.resolve({ teamId: team.teamId }) }));
    expect(page).not.toContain("GitHub this week");
    expect(await githubWeeksForStaff(ctx, team.teamId)).toBeNull();
    expect(await auditWhat(team.teamId)).not.toContain("github_counts");
  });
});

describe("GithubWeekly", () => {
  it("fills missing weeks with zeros, newest first", () => {
    const weeks = lastWeeks(
      [{ weekStart: "2026-12-07", mergedPrs: 2, productionDeployments: 1, activeDays: 3, issuesClosed: 0 }],
      new Date("2026-12-16T20:00:00Z"),
    );
    expect(weeks.map((w) => w.weekStart)).toEqual(["2026-12-14", "2026-12-07", "2026-11-30", "2026-11-23"]);
    expect(weeks[1].mergedPrs).toBe(2);
    expect(weeks[0].mergedPrs).toBe(0);
    const out = html(<GithubWeekly weeks={weeks} audience="staff" />);
    expect(out).toContain("Dec 7");
    expect(out).toContain("never reads their code");
  });
});
