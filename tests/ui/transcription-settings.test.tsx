import { randomBytes } from "node:crypto";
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

import { TranscriptionSection } from "@/app/(founder)/(gated)/connections/TranscriptionSection";
import { removeKeyAction, saveKeyAction } from "@/app/(founder)/(gated)/connections/transcription-actions";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { getCtx } from "@/lib/supabase/server";
import { loadTeamKey } from "@/lib/transcribe/keys";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
const KEY = "dg_secret_" + "z9".repeat(15);
let teamA: string;
let ctx: Ctx;
const html = async () => renderToStaticMarkup((await TranscriptionSection({ ctx, teamId: teamA })) as ReactElement);
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(async () => {
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  await resetDb();
  teamA = (await admin.from("teams").insert({ name: "Team A" }).select("id").single()).data!.id as string;
  ctx = await ctxFromClient(await asUser((await createTestUser("founder", { teamId: teamA })).id));
  vi.mocked(getCtx).mockResolvedValue(ctx);
});
afterEach(() => vi.unstubAllEnvs());

describe("Transcription settings", { timeout: 60_000 }, () => {
  it("saving a key never renders the key back", async () => {
    expect(await html()).toContain("No Deepgram key yet");
    const state = await saveKeyAction({}, form({ api_key: KEY }));
    expect(state.ok).toBe(true);
    expect(JSON.stringify(state)).not.toContain(KEY);
    expect(await loadTeamKey(teamA)).toBe(KEY);
    const page = await html();
    expect(page).toContain("Your team has a Deepgram key");
    expect(page).not.toContain(KEY);
    expect(page).not.toContain(KEY.slice(-8));
    expect(page).toMatch(/type="password"/);
    expect(page).not.toMatch(/name="api_key"[^>]*value=/);
  });

  it("a bad key is refused without echoing it", async () => {
    const state = await saveKeyAction({}, form({ api_key: "short" }));
    expect(state.ok).toBe(false);
    expect(JSON.stringify(state)).not.toContain('"short"');
    expect(await loadTeamKey(teamA)).toBeNull();
  });

  it("any founder on the team can remove it", async () => {
    await saveKeyAction({}, form({ api_key: KEY }));
    expect((await removeKeyAction()).ok).toBe(true);
    expect(await loadTeamKey(teamA)).toBeNull();
    expect(await html()).toContain("No Deepgram key yet");
  });

  it("staff are sent away", async () => {
    vi.mocked(getCtx).mockResolvedValue(await ctxFromClient(await asUser((await createTestUser("staff")).id)));
    await expect(saveKeyAction({}, form({ api_key: KEY }))).rejects.toThrow("REDIRECT:/staff");
  });
});
