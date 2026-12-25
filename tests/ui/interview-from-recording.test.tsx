import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import InterviewsPage from "@/app/(founder)/(gated)/log/interviews/page";
import { submitInterview } from "@/app/(founder)/(gated)/log/form-actions";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { getCtx } from "@/lib/supabase/server";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
let teamA: string;
let ctx: Ctx;
let founderId: string;

async function readyRecording(extra: Record<string, unknown> = {}): Promise<string> {
  const r = await admin
    .from("recordings")
    .insert({
      team_id: teamA,
      created_by: founderId,
      mime_type: "audio/webm",
      duration_seconds: 600,
      consent_at: "2026-12-20T20:00:00Z",
      created_at: "2026-12-20T20:00:00Z",
      status: "ready",
      transcript: "Speaker 1: What do you pay today?",
      ...extra,
    })
    .select("id")
    .single();
  if (r.error) throw new Error(r.error.message);
  return r.data.id as string;
}

const html = async (searchParams: Record<string, string> = {}) =>
  renderToStaticMarkup((await InterviewsPage({ searchParams: Promise.resolve(searchParams) })) as ReactElement);
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(async () => {
  await resetDb();
  teamA = (await admin.from("teams").insert({ name: "Team A" }).select("id").single()).data!.id as string;
  founderId = (await createTestUser("founder", { teamId: teamA })).id;
  ctx = await ctxFromClient(await asUser(founderId));
  vi.mocked(getCtx).mockResolvedValue(ctx);
});

describe("an interview from a recording", { timeout: 60_000 }, () => {
  it("lists ready, unlinked recordings to start from", async () => {
    const id = await readyRecording();
    await readyRecording({ status: "failed", transcript: null });
    const page = await html();
    expect(page).toContain(`href="/log/interviews?recording=${id}"`);
    expect(page.match(/\/log\/interviews\?recording=/g)).toHaveLength(1);
  });

  it("pre-fills the date from the recording and shows its transcript", async () => {
    const id = await readyRecording();
    const page = await html({ recording: id });
    expect(page).toContain('value="2026-12-20"');
    expect(page).toContain("What do you pay today?");
    expect(page).toContain(`name="recording_id" value="${id}"`);
  });

  it("saving links the recording to the new interview", async () => {
    const id = await readyRecording();
    const state = await submitInterview({}, form({ held_on: "2026-12-20", person: "Priya", notes: "Pays $20", recording_id: id }));
    expect(state.ok).toBe(true);
    const rec = (await admin.from("recordings").select("interview_id").eq("id", id).single()).data!;
    const iv = (await admin.from("interviews").select("id, person").eq("id", rec.interview_id).single()).data!;
    expect(iv.person).toBe("Priya");
  });

  it("a recording id that is not the team's is ignored, and the interview still saves", async () => {
    const state = await submitInterview({}, form({ held_on: "2026-12-20", person: "P", notes: "n", recording_id: "00000000-0000-4000-8000-000000000000" }));
    expect(state.ok).toBe(true);
    expect(state.message).toMatch(/could not be linked/);
    expect((await admin.from("interviews").select("id")).data).toHaveLength(1);
  });
});
