import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

// The chat box on home, the paste-in page and their server actions, behind INTAKE_CHAT_MODE.

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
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
import PastePage from "@/app/(founder)/(gated)/inbox/paste/page";
import { submitChat, submitPaste } from "@/app/(founder)/(gated)/chat-actions";
import { chatMode, chatModeOrOff } from "@/lib/intake/chatMode";
import { getCtx, serverClient } from "@/lib/supabase/server";

const admin = adminClient();
const BANNED = /\b(ready|passed|cleared)\b/i;
const CALL = "Talked to Dana, ops lead at Acme, on 2026-12-18.\nShe spends 3 hours a week on invoices by hand.";
let teamId: string;
let otherTeamId: string;
let founder: string;

const html = (el: unknown) => renderToStaticMarkup(el as ReactElement);
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const signIn = async (id: string) => {
  const ctx = await ctxFromClient(await asUser(id));
  vi.mocked(getCtx).mockResolvedValue(ctx);
  vi.mocked(serverClient).mockResolvedValue(ctx.db as never);
  return ctx;
};
const runs = async () => (await admin.from("intake_runs").select("*").eq("team_id", teamId)).data ?? [];

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("INTAKE_CHAT_MODE", "");
  vi.stubEnv("LLM_MODE", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  await resetDb();
  const t1 = await admin.from("teams").insert({ name: "Alpha" }).select("id").single();
  const t2 = await admin.from("teams").insert({ name: "Beta" }).select("id").single();
  if (t1.error || t2.error) throw new Error("team insert failed");
  teamId = t1.data.id;
  otherTeamId = t2.data.id;
  founder = (await createTestUser("founder", { teamId })).id;
  await admin.from("profiles").update({ consented_at: new Date().toISOString() }).eq("id", founder);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("INTAKE_CHAT_MODE", () => {
  it("is off unless set to fake or real", () => {
    expect(chatMode()).toBe("off");
    vi.stubEnv("INTAKE_CHAT_MODE", "yes");
    expect(chatMode()).toBe("off");
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    expect(chatMode()).toBe("fake");
  });

  it("fake throws on Vercel; real needs LLM_MODE=real", () => {
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    vi.stubEnv("VERCEL", "1");
    expect(() => chatMode()).toThrow(/not allowed on deployed sites/);
    expect(chatModeOrOff()).toBe("off");
    vi.stubEnv("INTAKE_CHAT_MODE", "real");
    expect(() => chatMode()).toThrow(/LLM_MODE=real/);
    vi.stubEnv("LLM_MODE", "real");
    expect(chatMode()).toBe("real");
  });
});

describe("chat box on home", () => {
  it("is hidden when the mode is off", async () => {
    await signIn(founder);
    const page = html(await HomePage());
    expect(page).not.toContain("Tell us what happened");
    expect(page).not.toContain("/inbox/paste");
  });

  it("shows when the mode is fake: textarea capped at 4,000, counter, paste-in link, no banned words", async () => {
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    await signIn(founder);
    const page = html(await HomePage());
    expect(page).toContain("Tell us what happened");
    expect(page).toContain('maxLength="4000"');
    expect(page).toContain("0 / 4,000 characters");
    expect(page).toContain('href="/inbox/paste"');
    expect(page).toContain("Paste notes or a transcript");
    const box = /<section class="card intake"[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
    expect(box).not.toBe("");
    expect(box).not.toMatch(BANNED);
  });
});

describe("paste-in page", () => {
  it("says it is not turned on when the mode is off", async () => {
    await signIn(founder);
    const page = html(await PastePage());
    expect(page).toContain("not turned on");
    expect(page).not.toContain("<textarea");
  });

  it("carries the California recording reminder and a 40,000 cap when on", async () => {
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    await signIn(founder);
    const page = html(await PastePage());
    expect(page).toContain("California");
    expect(page).toMatch(/told the other person/);
    expect(page).toContain('maxLength="40000"');
    expect(page).not.toMatch(BANNED);
  });

  it("redirects staff", async () => {
    await signIn((await createTestUser("staff")).id);
    await expect(PastePage()).rejects.toThrow("REDIRECT:/staff");
  });
});

describe("submitChat / submitPaste", () => {
  it("refuse when the mode is off, and log nothing", async () => {
    await signIn(founder);
    const r = await submitChat({}, form({ text: CALL }));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/not turned on/);
    expect(await runs()).toHaveLength(0);
    expect((await submitPaste({}, form({ text: CALL }))).ok).toBe(false);
  });

  it("refuse fake mode on a Vercel deployment", async () => {
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    vi.stubEnv("VERCEL", "1");
    await signIn(founder);
    expect((await submitChat({}, form({ text: CALL }))).ok).toBe(false);
    expect(await runs()).toHaveLength(0);
  });

  it("make drafts for the session's team, ignoring a team id in the form", async () => {
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    await signIn(founder);
    const r = await submitChat({}, form({ text: CALL, team_id: otherTeamId, user_id: founder }));
    expect(r.ok).toBe(true);
    expect(r.outcome).toBe("drafted");
    expect(r.draftsMade).toBeGreaterThan(0);
    expect(r.message).not.toMatch(BANNED);
    const { data } = await admin.from("intake_drafts").select("team_id, source");
    expect((data ?? []).every((d) => d.team_id === teamId && d.source === "chat")).toBe(true);
  });

  it("reject a chat over 4,000 characters before anything runs", async () => {
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    await signIn(founder);
    const r = await submitChat({}, form({ text: "x".repeat(4001) }));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/4,000/);
    expect(await runs()).toHaveLength(0);
  });

  it("paste takes the longer text", async () => {
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    await signIn(founder);
    const r = await submitPaste({}, form({ text: `${CALL}\n${"more ".repeat(1000)}` }));
    expect(r.outcome).toBe("drafted");
  });

  it("redirect staff and signed-out callers", async () => {
    vi.stubEnv("INTAKE_CHAT_MODE", "fake");
    await signIn((await createTestUser("staff")).id);
    await expect(submitChat({}, form({ text: CALL }))).rejects.toThrow("REDIRECT:/staff");
    vi.mocked(getCtx).mockResolvedValue(null);
    await expect(submitPaste({}, form({ text: CALL }))).rejects.toThrow("REDIRECT:/login");
  });
});
