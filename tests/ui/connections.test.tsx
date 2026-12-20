import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import ConnectionsPage from "@/app/(founder)/(gated)/connections/page";
import {
  connectGranolaAction,
  disconnectGranolaAction,
  findGranolaFoldersAction,
} from "@/app/(founder)/(gated)/connections/actions";
import { GranolaConnectForm } from "@/app/(founder)/(gated)/connections/GranolaForm";
import FounderLayout from "@/app/(founder)/layout";
import { ctxFromClient } from "@/lib/data/ctx";
import { GRANOLA_CONSENT_V1, GRANOLA_CONSENT_VERSION, GRANOLA_RECORDING_NOTICE } from "@/lib/intake/granola/consent";
import { GranolaError } from "@/lib/intake/granola/client";
import type { FakeGranola } from "@/lib/intake/granola/fake";
import { setFakeGranola } from "@/lib/intake/granola/fromEnv";
import { getCtx } from "@/lib/supabase/server";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";
import { API_KEY, FOLDER, makeTeam, seededFake, stubGranolaEnv, type TeamSetup } from "../intake/granolaFixtures";

const admin = adminClient();
const html = (el: unknown) => renderToStaticMarkup(el as ReactElement);
let team: TeamSetup;
let fake: FakeGranola;

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const connectForm = (over: Record<string, string> = {}) =>
  form({ apiKey: API_KEY, folderId: FOLDER, consent: GRANOLA_CONSENT_VERSION, ...over });

beforeEach(async () => {
  stubGranolaEnv();
  await resetDb();
  team = await makeTeam();
  fake = seededFake();
  setFakeGranola(fake);
  vi.mocked(getCtx).mockResolvedValue(team.ctx);
});

afterEach(() => {
  setFakeGranola(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("consent text", () => {
  it("is versioned and carries the California all-party recording line and who sees what", () => {
    expect(GRANOLA_CONSENT_VERSION).toBe("granola-v1");
    expect(GRANOLA_CONSENT_V1).toContain(GRANOLA_RECORDING_NOTICE);
    expect(GRANOLA_RECORDING_NOTICE).toMatch(/California/);
    expect(GRANOLA_RECORDING_NOTICE).toMatch(/everyone/i);
    const all = GRANOLA_CONSENT_V1.join(" ");
    expect(all).toMatch(/only your team sees drafts/i);
    expect(all).toMatch(/SIC staff, the Keshif partner and reviewers/);
    expect(all).toMatch(/Nothing becomes evidence until you confirm/);
    expect(all).toMatch(/do not use Granola's AI summary/);
  });
});

describe("/connections page", { timeout: 60_000 }, () => {
  it("not connected: a password field for the key, the plan note, and the paste-in fallback", async () => {
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("<h1>Connections</h1>");
    expect(page).toContain("Not connected.");
    expect(page).toMatch(/<input type="password"[^>]*name="apiKey"/);
    expect(page).toContain("Business or Enterprise");
    expect(page).toContain('href="/inbox"');
    expect(page).toContain("Nothing read from Granola yet.");
  });

  it("GRANOLA_MODE off: no connect form, the fallback is still offered", async () => {
    vi.stubEnv("GRANOLA_MODE", "");
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("Not available yet.");
    expect(page).not.toContain('name="apiKey"');
    expect(page).toContain('href="/inbox"');
  });

  it("connected: status, folder and disconnect, and never the key, the secret or the cursor", async () => {
    expect((await connectGranolaAction({}, connectForm())).ok).toBe(true);
    const hook = [...fake.webhooks.values()][0];
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("Connected");
    expect(page).toContain("Interviews");
    expect(page).toContain("Disconnect Granola");
    expect(page).toContain("Entries you already confirmed stay");
    expect(page).not.toContain('name="apiKey"');
    expect(page).not.toContain(API_KEY);
    expect(page).not.toContain(hook.signingSecret);
    expect(page).not.toContain(hook.id);
    expect(page).not.toContain("v1:");
  });

  it("the sync log shows when, what happened, items read and drafts made", async () => {
    await admin.from("intake_runs").insert({
      team_id: team.teamId,
      source: "granola",
      status: "ok",
      started_at: "2026-12-18T19:30:00Z",
      items_read: 1,
      drafts_made: 2,
      sort_calls: 1,
      extract_calls: 1,
    });
    await admin.from("intake_runs").insert({ team_id: team.teamId, source: "granola", status: "capped", error_code: "cap" });
    await admin.from("intake_runs").insert({ team_id: team.teamId, source: "chat", status: "ok", items_read: 9 });
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("<th>When</th><th>What happened</th><th>Items read</th><th>Drafts made</th>");
    expect(page).toContain("Dec 18, 11:30 AM"); // Pacific
    expect(page).toContain("<td>Read</td><td>1</td><td>2</td>");
    expect(page).toContain("Over today&#x27;s limit; will try again after midnight");
    expect(page).not.toContain("<td>9</td>"); // chat runs are not Granola's log
  });

  it("another team's connection and log are not shown", async () => {
    const other = await makeTeam("Other");
    vi.mocked(getCtx).mockResolvedValue(other.ctx);
    expect((await connectGranolaAction({}, connectForm())).ok).toBe(true);
    vi.mocked(getCtx).mockResolvedValue(team.ctx);
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("Not connected.");
    expect(page).toContain("Nothing read from Granola yet.");
  });

  it("staff are sent to /staff and signed-out visitors to /login", async () => {
    const staff = await createTestUser("staff");
    vi.mocked(getCtx).mockResolvedValue(await ctxFromClient(await asUser(staff.id)));
    await expect(ConnectionsPage({})).rejects.toThrow("REDIRECT:/staff");
    vi.mocked(getCtx).mockResolvedValue(null);
    await expect(ConnectionsPage({})).rejects.toThrow("REDIRECT:/login");
  });

  it("the founder nav links to Connections", async () => {
    const page = html(await FounderLayout({ children: null }));
    expect(page).toContain('href="/connections"');
  });

  it("the connect form's first step renders with the key field only", () => {
    const out = html(<GranolaConnectForm consent={GRANOLA_CONSENT_V1} consentVersion={GRANOLA_CONSENT_VERSION} />);
    expect(out).toContain("Find my folders");
    expect(out).not.toContain("Connect Granola");
  });
});

describe("connections actions", { timeout: 60_000 }, () => {
  it("step 1 lists the key's folders and never returns the key", async () => {
    const r = await findGranolaFoldersAction({}, form({ apiKey: API_KEY }));
    expect(r.ok).toBe(true);
    expect(r.folders!.map((f) => f.name)).toEqual(["Interviews", "Personal"]);
    expect(JSON.stringify(r)).not.toContain(API_KEY);
    const bad = await findGranolaFoldersAction({}, form({ apiKey: "nope-not-a-key" }));
    expect(bad).toMatchObject({ ok: false });
    expect(bad.message).toMatch(/did not accept that key/);
    expect(JSON.stringify(bad)).not.toContain("nope-not-a-key");
  });

  it("connect requires ticking the versioned consent", async () => {
    const r = await connectGranolaAction({}, connectForm({ consent: "" }));
    expect(r).toMatchObject({ ok: false, message: "Tick the box to agree before connecting." });
    expect(fake.webhooks.size).toBe(0);
    const ok = await connectGranolaAction({}, connectForm());
    expect(ok.ok).toBe(true);
    expect(JSON.stringify(ok)).not.toContain(API_KEY);
  });

  it("disconnect needs the confirm tick, then reports what was removed", async () => {
    await connectGranolaAction({}, connectForm());
    expect(await disconnectGranolaAction({}, form({}))).toMatchObject({ ok: false, message: "Tick the box to confirm." });
    expect(fake.webhooks.size).toBe(1);
    const r = await disconnectGranolaAction({}, form({ confirm: "yes" }));
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/webhook was removed from Granola/);
    expect(fake.webhooks.size).toBe(0);
  });

  it("after a disconnect whose webhook delete failed, the page keeps saying so (with instructions) until a reconnect", async () => {
    await connectGranolaAction({}, connectForm());
    fake.failNext(new GranolaError("server", "x", 500));
    const r = await disconnectGranolaAction({}, form({ confirm: "yes" }));
    expect(r.ok).toBe(true);
    // A later visit, not just the toast.
    let page = html(await ConnectionsPage({}));
    expect(page).toContain("Our webhook may still be registered in Granola.");
    expect(page).toContain("Settings, Connectors, Webhooks");
    expect(page).toMatch(/When you disconnected on [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M/);
    expect(page).toContain("Not connected."); // and the connect form is still offered
    expect((await connectGranolaAction({}, connectForm())).ok).toBe(true);
    page = html(await ConnectionsPage({}));
    expect(page).not.toContain("Our webhook may still be registered");
  });

  it("a clean disconnect shows no webhook notice", async () => {
    await connectGranolaAction({}, connectForm());
    await disconnectGranolaAction({}, form({ confirm: "yes" }));
    expect(html(await ConnectionsPage({}))).not.toContain("Our webhook may still be registered");
  });

  it("staff calling the actions are redirected and nothing is stored", async () => {
    const staff = await createTestUser("staff", { teamId: team.teamId });
    vi.mocked(getCtx).mockResolvedValue(await ctxFromClient(await asUser(staff.id)));
    await expect(connectGranolaAction({}, connectForm())).rejects.toThrow("REDIRECT:/staff");
    await expect(findGranolaFoldersAction({}, form({ apiKey: API_KEY }))).rejects.toThrow("REDIRECT:/staff");
    expect(fake.calls).toEqual([]);
    expect((await admin.from("intake_connections").select("id")).data).toEqual([]);
  });
});
