import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

// The /inbox page and the founder nav, server-rendered against the real local DB.

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import FounderLayout from "@/app/(founder)/layout";
import InboxPage from "@/app/(founder)/(gated)/inbox/page";
import { getCtx } from "@/lib/supabase/server";

const admin = adminClient();
const BANNED = /\b(ready|passed|cleared)\b/i;
let teamId: string;
let otherTeamId: string;
let founder: string;

const html = (el: unknown) => renderToStaticMarkup(el as ReactElement);
const signIn = async (id: string) => {
  const ctx = await ctxFromClient(await asUser(id));
  vi.mocked(getCtx).mockResolvedValue(ctx);
  return ctx;
};
let n = 0;
async function draft(team: string, kind: string, proposed: Record<string, unknown>, quotes = ["three hours a week"]) {
  n += 1;
  const { error } = await admin
    .from("intake_drafts")
    .insert({ team_id: team, kind, source: "paste", source_item_id: `i-${n}`, proposed, quotes });
  if (error) throw new Error(error.message);
}

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.stubEnv("INTAKE_CHAT_MODE", "");
  await resetDb();
  const t1 = await admin.from("teams").insert({ name: "Alpha" }).select("id").single();
  const t2 = await admin.from("teams").insert({ name: "Beta" }).select("id").single();
  if (t1.error || t2.error) throw new Error("team insert failed");
  teamId = t1.data.id;
  otherTeamId = t2.data.id;
  founder = (await createTestUser("founder", { teamId })).id;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("/inbox", () => {
  it("shows the empty state and an empty sync log", async () => {
    await signIn(founder);
    const page = html(await InboxPage());
    expect(page).toContain("Nothing is waiting for you");
    expect(page).toContain("Nothing has been sent yet.");
    expect(page).not.toMatch(BANNED);
  });

  it("lists only the team's pending drafts, with a metric collision shown side by side", async () => {
    await admin
      .from("metric_points")
      .insert({ team_id: teamId, metric: "signups", stage: "acquisition", value: 50, period_start: "2026-03-02", source: "typed" });
    await draft(teamId, "metric", { metric: "signups", stage: "acquisition", value: 55, period_start: "2026-03-02" }, ["55 signups"]);
    await draft(teamId, "interview", { held_on: "2026-03-02", person: "Dana", notes: "Invoices" });
    await draft(otherTeamId, "interview", { held_on: "2026-03-02", person: "Someone else entirely", notes: "x" });
    await admin.from("intake_runs").insert({ team_id: teamId, source: "paste", status: "ok", items_read: 1, drafts_made: 2, dropped: 1, extract_calls: 1 });
    await signIn(founder);
    const page = html(await InboxPage());
    expect(page).toContain("Already logged: 50 (typed)");
    expect(page).toContain("Draft: 55 (pasted in)");
    expect(page).toMatch(/<input type="radio"[^>]*checked=""[^>]*value="keep_existing"/);
    expect(page).not.toMatch(/<input type="radio"[^>]*checked=""[^>]*value="replace"/);
    expect(page).toContain("Dana");
    expect(page).not.toContain("Someone else entirely");
    expect(page).toContain("Paste-in");
    expect(page).toMatch(/Drafted: 1 read, 2 drafts made, 1 left out/);
    expect(page).not.toMatch(BANNED);
  });

  it("links to the chat box and paste-in only when the mode is on", async () => {
    await signIn(founder);
    expect(html(await InboxPage())).not.toContain('href="/inbox/paste"');
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    expect(html(await InboxPage())).toContain('href="/inbox/paste"');
  });

  it("redirects staff", async () => {
    await signIn((await createTestUser("staff")).id);
    await expect(InboxPage()).rejects.toThrow("REDIRECT:/staff");
  });
});

describe("founder nav", () => {
  it("has an Inbox link with the pending count", async () => {
    await signIn(founder);
    expect(html(await FounderLayout({ children: null }))).toMatch(/href="\/inbox"[^>]*>Inbox<\/a>/);
    await draft(teamId, "interview", { held_on: "2026-03-02", person: "Dana", notes: "Invoices" });
    await draft(teamId, "spend", { amount_cents: 100, what: "x" });
    await draft(otherTeamId, "spend", { amount_cents: 100, what: "x" });
    const nav = html(await FounderLayout({ children: null }));
    expect(nav).toContain('aria-label="Inbox, 2 waiting"');
    expect(nav).toContain('<span class="count">2</span>');
  });
});
