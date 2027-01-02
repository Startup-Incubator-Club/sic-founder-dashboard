// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("@/app/(founder)/team", () => ({ founderTeamId: vi.fn() }));
vi.mock("@/lib/transcribe/recordings", () => ({ getRecording: vi.fn(), interviewChoices: vi.fn() }));
vi.mock("@/app/(founder)/(gated)/record/actions", () => ({
  transcribeAction: vi.fn(),
  renameAction: vi.fn(),
  linkAction: vi.fn(),
  deleteAction: vi.fn(),
  startInterviewAction: vi.fn(),
}));
const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  useRouter: () => router,
}));

import TranscriptPage from "@/app/(founder)/(gated)/record/[id]/page";
import { deleteAction } from "@/app/(founder)/(gated)/record/actions";
import { founderTeamId } from "@/app/(founder)/team";
import type { Ctx } from "@/lib/data/ctx";
import { NotFoundError } from "@/lib/evidence/edit";
import { getCtx } from "@/lib/supabase/server";
import { getRecording, interviewChoices } from "@/lib/transcribe/recordings";

const ID = "aca9e9ce-cb34-4e6f-9761-967c9aa0d369";
const recording = {
  id: ID,
  created_at: "2026-12-23T17:00:00Z",
  title: "Coffee with Dana",
  duration_seconds: 1080,
  status: "ready" as const,
  error_code: null,
  interview_id: null,
  audio_kept: false,
  retryable: false,
  transcript: "Speaker 1: Hi.\nSpeaker 2: We pay $20.",
};
const page = async (id = ID) => render((await TranscriptPage({ params: Promise.resolve({ id }) })) as ReactElement);
const writeText = vi.fn(async () => {});

beforeEach(() => {
  vi.mocked(getCtx).mockResolvedValue({ userId: "u1", role: "founder", db: {} } as unknown as Ctx);
  vi.mocked(founderTeamId).mockResolvedValue("team-1");
  vi.mocked(getRecording).mockResolvedValue(recording);
  vi.mocked(interviewChoices).mockResolvedValue([]);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

describe("/record/[id]", () => {
  it("shows the whole transcript, read as the signed-in founder's own team", async () => {
    await page();
    expect(getRecording).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1" }), "team-1", ID);
    expect(screen.getByText(/We pay \$20\./)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Coffee with Dana");
    expect(screen.getByRole("link", { name: /recordings/i }).getAttribute("href")).toBe("/record");
  });

  it("copies the transcript, and says so for 2 seconds", async () => {
    vi.useFakeTimers();
    await page();
    await click("Copy transcript");
    expect(writeText).toHaveBeenCalledWith(recording.transcript);
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByRole("button", { name: "Copy transcript" })).toBeTruthy();
  });

  it("copies the page's own link", async () => {
    await page();
    await click("Copy link");
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/record/${ID}`);
  });

  it("says so when the browser won't copy", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    await page();
    await click("Copy transcript");
    expect(screen.getByRole("alert").textContent).toMatch(/select/i);
  });

  it.each([
    ["a recording that is gone or another team's", ID, () => vi.mocked(getRecording).mockRejectedValue(new NotFoundError("recording not found"))],
    ["a broken link", "not-an-id", () => {}],
  ])("says the recording isn't here for %s", async (_n, id, setup) => {
    setup();
    await page(id);
    expect(screen.getByText(/isn't here/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy transcript" })).toBeNull();
  });

  it("does not hide a database problem behind 'isn't here'", async () => {
    vi.mocked(getRecording).mockRejectedValue(new Error("Could not read the recording: timeout"));
    await expect(page()).rejects.toThrow(/timeout/);
  });

  it("offers Retry instead of copying when there is no transcript yet", async () => {
    vi.mocked(getRecording).mockResolvedValue({ ...recording, transcript: null, status: "failed", error_code: "bad_key", retryable: true, audio_kept: true });
    await page();
    expect(screen.getByText(/Deepgram key rejected/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy transcript" })).toBeNull();
  });

  it("links the recording to an interview from here", async () => {
    vi.mocked(interviewChoices).mockResolvedValue([{ id: "i1", held_on: "2026-12-20", person: "Dana" }] as never);
    await page();
    expect(screen.getByRole("combobox", { name: /linked interview/i })).toBeTruthy();
  });

  it("goes back to the list after deleting", async () => {
    vi.mocked(deleteAction).mockResolvedValue({ ok: true });
    await page();
    await click(/^Delete/);
    await click("Delete for good");
    expect(deleteAction).toHaveBeenCalledWith(ID);
    expect(router.replace).toHaveBeenCalledWith("/record");
  });

  it("sends staff away", async () => {
    vi.mocked(getCtx).mockResolvedValue({ userId: "s", role: "staff", db: {} } as unknown as Ctx);
    await expect(page()).rejects.toThrow("REDIRECT:/staff");
    expect(getRecording).not.toHaveBeenCalled();
  });
});
