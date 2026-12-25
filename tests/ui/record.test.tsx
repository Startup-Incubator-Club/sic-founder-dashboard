// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("@/app/(founder)/team", () => ({ founderTeamId: vi.fn() }));
vi.mock("@/lib/transcribe/keys", () => ({ teamHasKey: vi.fn() }));
vi.mock("@/lib/transcribe/recordings", async () => {
  const limits = await import("@/lib/transcribe/limits");
  return { ...limits, listRecordings: vi.fn(), getRecording: vi.fn(), interviewChoices: vi.fn(async () => []) };
});
vi.mock("@/app/(founder)/(gated)/record/actions", () => ({
  startUploadAction: vi.fn(),
  transcribeAction: vi.fn(),
  renameAction: vi.fn(),
  linkAction: vi.fn(),
  deleteAction: vi.fn(),
  startInterviewAction: vi.fn(),
}));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  useRouter: () => ({ refresh }),
}));

import { startUploadAction, transcribeAction } from "@/app/(founder)/(gated)/record/actions";
import RecordPage from "@/app/(founder)/(gated)/record/page";
import { Recorder } from "@/app/(founder)/(gated)/record/Recorder";
import { founderTeamId } from "@/app/(founder)/team";
import type { Ctx } from "@/lib/data/ctx";
import { getCtx } from "@/lib/supabase/server";
import { teamHasKey } from "@/lib/transcribe/keys";
import { RECORDING_MAX_SECONDS } from "@/lib/transcribe/limits";
import { listRecordings, type RecordingRow } from "@/lib/transcribe/recordings";

// A stand-in for the browser's MediaRecorder: hands over one chunk every second while recording.
class FakeRecorder {
  static supported = new Set(["audio/webm"]);
  static isTypeSupported = (t: string) => FakeRecorder.supported.has(t);
  static last: FakeRecorder | null = null;
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  timer: ReturnType<typeof setInterval> | null = null;
  constructor(_stream: unknown, public options: { mimeType: string }) {
    FakeRecorder.last = this;
  }
  start() {
    this.state = "recording";
    this.timer = setInterval(() => this.ondataavailable?.({ data: new Blob([new Uint8Array(10)], { type: this.options.mimeType }) }), 1000);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array(5)], { type: this.options.mimeType }) });
    this.onstop?.();
  }
}

const trackStop = vi.fn();
const row = (over: Partial<RecordingRow>): RecordingRow => ({
  id: "r1",
  created_at: "2026-12-23T17:00:00Z",
  title: null,
  duration_seconds: 1080,
  status: "ready",
  error_code: null,
  interview_id: null,
  audio_kept: false,
  ...over,
});
const page = async (searchParams: Record<string, string> = {}) =>
  render((await RecordPage({ searchParams: Promise.resolve(searchParams) })) as ReactElement);

beforeEach(() => {
  vi.stubEnv("TRANSCRIBE_MODE", "fake");
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: trackStop }] })) },
  });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.mocked(getCtx).mockResolvedValue({ userId: "u1", role: "founder", db: {} } as unknown as Ctx);
  vi.mocked(founderTeamId).mockResolvedValue("team-1");
  vi.mocked(teamHasKey).mockResolvedValue(true);
  vi.mocked(listRecordings).mockResolvedValue([]);
  vi.mocked(startUploadAction).mockResolvedValue({ ok: true, recordingId: "r9", uploadUrl: "https://storage.example/upload?token=t" });
  vi.mocked(transcribeAction).mockResolvedValue({ ok: true, row: row({ id: "r9" }) });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

describe("/record page", () => {
  it("Record is hidden until the team has a key", async () => {
    vi.mocked(teamHasKey).mockResolvedValue(false);
    await page();
    expect(screen.queryByRole("button", { name: /record/i })).toBeNull();
    expect(screen.getByRole("link", { name: /connections/i }).getAttribute("href")).toBe("/connections");
    cleanup();
    vi.mocked(teamHasKey).mockResolvedValue(true);
    await page();
    expect(screen.getByRole("button", { name: "● Record" })).toBeTruthy();
  });

  it("Record is hidden while transcription is switched off", async () => {
    vi.stubEnv("TRANSCRIBE_MODE", "");
    await page();
    expect(screen.queryByRole("button", { name: /record/i })).toBeNull();
  });

  it("shows Retry on a failed recording while its audio is kept, with the reason", async () => {
    vi.mocked(listRecordings).mockResolvedValue([
      row({ id: "a", status: "failed", error_code: "bad_key", audio_kept: true }),
      row({ id: "b", status: "failed", error_code: "timeout", audio_kept: false }),
    ]);
    await page();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    expect(screen.getByText(/Deepgram key rejected/)).toBeTruthy();
  });

  it("offers to start an interview from a ready, unlinked recording", async () => {
    vi.mocked(listRecordings).mockResolvedValue([row({ id: "a" }), row({ id: "b", interview_id: "i1" })]);
    await page();
    expect(screen.getAllByRole("button", { name: "Start an interview from this" })).toHaveLength(1);
    expect(screen.getByText(/linked to an interview/)).toBeTruthy();
  });
});

describe("Recorder", () => {
  it("Save is disabled until the consent box is ticked", async () => {
    render(<Recorder />);
    await click("● Record");
    expect(screen.getByText(/Keep this screen open/)).toBeTruthy();
    await click("■ Stop");
    const save = screen.getByRole("button", { name: "Save recording" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Everyone in this conversation agreed to be recorded/ }));
    expect(save.disabled).toBe(false);
    expect(trackStop).toHaveBeenCalled();
  });

  it("Recorder keeps the recorded audio when the page is hidden", async () => {
    vi.useFakeTimers();
    render(<Recorder />);
    await click("● Record");
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(screen.queryByRole("button", { name: "■ Stop" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /agreed to be recorded/ }));
    vi.useRealTimers();
    await click("Save recording");
    expect(startUploadAction).toHaveBeenCalledWith({ consent: true, mimeType: "audio/webm", durationSeconds: 3 });
    const [url, init] = vi.mocked(fetch).mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://storage.example/upload?token=t");
    expect(init.method).toBe("PUT");
    expect((init.body as Blob).size).toBeGreaterThan(0);
    expect((init.headers as Record<string, string>)["content-type"]).toBe("audio/webm");
    expect(transcribeAction).toHaveBeenCalledWith("r9");
    expect(refresh).toHaveBeenCalled();
  });

  it("uses audio/mp4 where the browser supports it", async () => {
    FakeRecorder.supported = new Set(["audio/mp4", "audio/webm"]);
    try {
      render(<Recorder />);
      await click("● Record");
      expect(FakeRecorder.last!.options.mimeType).toBe("audio/mp4");
    } finally {
      FakeRecorder.supported = new Set(["audio/webm"]);
    }
  });

  it("stops by itself at RECORDING_MAX_SECONDS", async () => {
    vi.useFakeTimers();
    render(<Recorder />);
    await click("● Record");
    await act(async () => {
      vi.advanceTimersByTime((RECORDING_MAX_SECONDS - 1) * 1000);
    });
    expect(screen.getByRole("button", { name: "■ Stop" })).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByRole("button", { name: "■ Stop" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save recording" })).toBeTruthy();
    expect(screen.getByText(/60:00/)).toBeTruthy();
  });

  it("says so when the save fails, and keeps the recording to try again", async () => {
    vi.mocked(startUploadAction).mockResolvedValue({ ok: false, message: "Recordings can be at most 60 minutes." });
    render(<Recorder />);
    await click("● Record");
    await click("■ Stop");
    fireEvent.click(screen.getByRole("checkbox", { name: /agreed to be recorded/ }));
    await click("Save recording");
    expect(screen.getByRole("alert").textContent).toContain("Recordings can be at most 60 minutes.");
    expect(screen.getByRole("button", { name: "Save recording" })).toBeTruthy();
  });
});
