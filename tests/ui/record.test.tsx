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
// An in-memory stand-in for the browser store (IndexedDB) the recorder keeps audio in.
const store = vi.hoisted(() => ({
  meta: null as null | { mime: "audio/mp4" | "audio/webm"; seconds: number; startedAt: number },
  chunks: new Map<number, Blob>(),
}));
vi.mock("@/app/(founder)/(gated)/record/pending", () => ({
  startPending: vi.fn(async (meta: typeof store.meta) => {
    store.meta = meta;
    store.chunks.clear();
  }),
  addChunk: vi.fn(async (seq: number, blob: Blob, seconds: number) => {
    store.chunks.set(seq, blob);
    if (store.meta) store.meta.seconds = seconds;
  }),
  loadPending: vi.fn(async () =>
    store.meta && store.chunks.size ? { meta: store.meta, chunks: [...store.chunks.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]) } : null,
  ),
  clearPending: vi.fn(async () => {
    store.meta = null;
    store.chunks.clear();
  }),
}));
const refresh = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  useRouter: () => ({ refresh, replace }),
}));

import { deleteAction, renameAction, startUploadAction, transcribeAction } from "@/app/(founder)/(gated)/record/actions";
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
  retryable: false,
  ...over,
});
const page = async () => render((await RecordPage()) as ReactElement);

beforeEach(() => {
  store.meta = null;
  store.chunks.clear();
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

  it("shows Retry on a retryable failed recording, with the reason", async () => {
    vi.mocked(listRecordings).mockResolvedValue([
      row({ id: "a", status: "failed", error_code: "bad_key", audio_kept: true, retryable: true }),
      row({ id: "b", status: "failed", error_code: "timeout", audio_kept: false }),
    ]);
    await page();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    expect(screen.getByText(/Deepgram key rejected/)).toBeTruthy();
  });

  it("shows Transcribe on an uploading recording that can still be transcribed", async () => {
    vi.mocked(listRecordings).mockResolvedValue([row({ id: "a", status: "uploading", audio_kept: true, retryable: true })]);
    await page();
    expect(screen.getByRole("button", { name: "Transcribe" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("offers to start an interview from a ready, unlinked recording", async () => {
    vi.mocked(listRecordings).mockResolvedValue([row({ id: "a" }), row({ id: "b", interview_id: "i1" })]);
    await page();
    expect(screen.getAllByRole("button", { name: "Start an interview from this" })).toHaveLength(1);
    expect(screen.getByText(/linked to an interview/)).toBeTruthy();
  });

  it("links each transcript to its own page instead of opening it here", async () => {
    vi.mocked(listRecordings).mockResolvedValue([row({ id: "a" }), row({ id: "b", status: "uploading" })]);
    const { container } = await page();
    const links = screen.getAllByRole("link", { name: "Read transcript" });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/record/a"]);
    expect(container.querySelector(".transcript, details, summary")).toBeNull();
  });
});

describe("renaming a recording", () => {
  const title = () => screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
  const open = async (over: Partial<RecordingRow> = { title: "Coffee" }) => {
    vi.mocked(listRecordings).mockResolvedValue([row({ id: "a", ...over })]);
    await page();
    await click(/^Rename/);
  };
  const key = async (k: string) => {
    await act(async () => {
      fireEvent.keyDown(title(), { key: k });
    });
  };
  beforeEach(() => {
    vi.mocked(renameAction).mockResolvedValue({ ok: true });
  });

  it("clicking the title edits it in place, and Enter saves it once", async () => {
    await open();
    expect(title().value).toBe("Coffee");
    fireEvent.change(title(), { target: { value: "  Coffee with Dana " } });
    await key("Enter");
    expect(renameAction).toHaveBeenCalledTimes(1);
    expect(renameAction).toHaveBeenCalledWith("a", "Coffee with Dana");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: /^Rename/ }).textContent).toBe("Coffee with Dana");
  });

  it("clicking away saves too", async () => {
    await open();
    fireEvent.change(title(), { target: { value: "Lunch" } });
    await act(async () => {
      fireEvent.blur(title());
    });
    expect(renameAction).toHaveBeenCalledWith("a", "Lunch");
  });

  it("Escape puts the old title back", async () => {
    await open();
    fireEvent.change(title(), { target: { value: "Lunch" } });
    await key("Escape");
    expect(renameAction).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Rename/ }).textContent).toBe("Coffee");
  });

  it("an unchanged title is not sent", async () => {
    await open();
    await key("Enter");
    expect(renameAction).not.toHaveBeenCalled();
  });

  it("an untitled recording shows its date and starts empty", async () => {
    await open({ title: null });
    expect(title().value).toBe("");
    await key("Escape");
    expect(screen.getByRole("button", { name: /^Rename/ }).textContent).toMatch(/Dec 23/);
  });

  it("keeps what was typed when saving fails", async () => {
    vi.mocked(renameAction).mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    fireEvent.change(title(), { target: { value: "Lunch" } });
    await key("Enter");
    expect(title().value).toBe("Lunch");
    expect(screen.getByRole("alert").textContent).toMatch(/connection/i);
  });
});

describe("deleting a recording", () => {
  const open = async () => {
    vi.mocked(listRecordings).mockResolvedValue([row({ id: "a", title: "Coffee" })]);
    await page();
    await click("Delete Coffee");
  };

  it("asks once before deleting, then refreshes the list", async () => {
    vi.mocked(deleteAction).mockResolvedValue({ ok: true });
    await open();
    expect(deleteAction).not.toHaveBeenCalled();
    await click("Delete for good");
    expect(deleteAction).toHaveBeenCalledWith("a");
    expect(refresh).toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("Keep it changes nothing", async () => {
    await open();
    await click("Keep it");
    expect(deleteAction).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Delete for good" })).toBeNull();
  });

  it("says so when deleting fails", async () => {
    vi.mocked(deleteAction).mockResolvedValue({ ok: false, message: "That did not save. Please try again." });
    await open();
    await click("Delete for good");
    expect(screen.getByRole("alert").textContent).toMatch(/try again/i);
  });
});

describe("Recorder", () => {
  const saveOne = async () => {
    render(<Recorder />);
    await click("● Record");
    await click("■ Stop");
    fireEvent.click(screen.getByRole("checkbox", { name: /agreed to be recorded/ }));
    await click("Save recording");
  };

  it("'Transcript ready' goes away after 2 seconds", async () => {
    vi.useFakeTimers();
    await saveOne();
    expect(screen.getByText("Transcript ready.")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(1900);
    });
    expect(screen.getByText("Transcript ready.")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.queryByText("Transcript ready.")).toBeNull();
  });

  it("a failed transcript stays on screen", async () => {
    vi.useFakeTimers();
    vi.mocked(transcribeAction).mockResolvedValue({ ok: true, row: row({ id: "r9", status: "failed", error_code: "bad_key" }) });
    await saveOne();
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByRole("alert").textContent).toMatch(/transcript did not work/);
  });

  it("shows moving bars while recording, and lets go of the sound when it stops", async () => {
    const close = vi.fn(async () => {});
    vi.stubGlobal("AudioContext", class {
      sampleRate = 48_000;
      createAnalyser = () => ({ frequencyBinCount: 512, context: { sampleRate: 48_000 }, getByteFrequencyData: () => {} });
      createMediaStreamSource = () => ({ connect: () => {} });
      resume = async () => {};
      close = close;
    });
    const { container } = render(<Recorder />);
    expect(container.querySelector(".voice")).toBeNull();
    await click("● Record");
    expect(container.querySelector(".voice")).toBeTruthy();
    await click("■ Stop");
    expect(container.querySelector(".voice")).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("still records where the browser can't measure sound", async () => {
    vi.stubGlobal("AudioContext", undefined);
    const { container } = render(<Recorder />);
    await click("● Record");
    expect(screen.getByRole("button", { name: "■ Stop" })).toBeTruthy();
    expect(container.querySelector(".voice")).toBeNull();
  });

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

  it("keeps each piece of audio in the browser as it is recorded", async () => {
    vi.useFakeTimers();
    render(<Recorder />);
    await click("● Record");
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(store.meta).toMatchObject({ mime: "audio/webm", seconds: expect.any(Number) });
    expect(store.chunks.size).toBeGreaterThanOrEqual(3);
  });

  it("offers an unsaved recording again when the page opens, and saving it clears it", async () => {
    store.meta = { mime: "audio/webm", seconds: 95, startedAt: Date.parse("2026-12-24T22:10:00Z") };
    store.chunks.set(0, new Blob([new Uint8Array(7)], { type: "audio/webm" }));
    store.chunks.set(1, new Blob([new Uint8Array(5)], { type: "audio/webm" }));
    await act(async () => {
      render(<Recorder />);
    });
    expect(screen.getByText(/unsaved recording/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /agreed to be recorded/ }));
    await click("Save recording");
    expect(startUploadAction).toHaveBeenCalledWith({ consent: true, mimeType: "audio/webm", durationSeconds: 95 });
    const [, init] = vi.mocked(fetch).mock.calls[0] as unknown as [string, RequestInit];
    expect((init.body as Blob).size).toBe(12);
    expect(store.meta).toBeNull();
  });

  it("Discard drops an unsaved recording", async () => {
    store.meta = { mime: "audio/webm", seconds: 30, startedAt: Date.now() };
    store.chunks.set(0, new Blob([new Uint8Array(7)], { type: "audio/webm" }));
    await act(async () => {
      render(<Recorder />);
    });
    await click("Discard");
    expect(store.meta).toBeNull();
    expect(screen.getByRole("button", { name: "● Record" })).toBeTruthy();
  });

  it("warns before the page closes while a recording is unsaved", async () => {
    render(<Recorder />);
    const quiet = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(quiet);
    expect(quiet.defaultPrevented).toBe(false);
    await click("● Record");
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
  });

  it("the browser store fails quietly where IndexedDB is missing", async () => {
    const real = await vi.importActual<typeof import("@/app/(founder)/(gated)/record/pending")>("@/app/(founder)/(gated)/record/pending");
    expect("indexedDB" in globalThis).toBe(false);
    await expect(real.startPending({ mime: "audio/webm", seconds: 0, startedAt: 1 })).resolves.toBeUndefined();
    await expect(real.addChunk(0, new Blob(["x"]), 1)).resolves.toBeUndefined();
    await expect(real.loadPending()).resolves.toBeNull();
    await expect(real.clearPending()).resolves.toBeUndefined();
  });

  it("says the recording is saved when transcription cannot be started, instead of waiting forever", async () => {
    vi.mocked(transcribeAction).mockRejectedValue(new TypeError("Failed to fetch"));
    render(<Recorder />);
    await click("● Record");
    await click("■ Stop");
    fireEvent.click(screen.getByRole("checkbox", { name: /agreed to be recorded/ }));
    await click("Save recording");
    expect(screen.queryByText(/Transcribing…/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/saved.*Transcribe/i);
  });

  it("says so when the server cannot be reached, and keeps the recording", async () => {
    vi.mocked(startUploadAction).mockRejectedValue(new TypeError("Failed to fetch"));
    render(<Recorder />);
    await click("● Record");
    await click("■ Stop");
    fireEvent.click(screen.getByRole("checkbox", { name: /agreed to be recorded/ }));
    await click("Save recording");
    expect(screen.getByRole("alert").textContent).toMatch(/connection/i);
    expect(screen.getByRole("button", { name: "Save recording" })).toBeTruthy();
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
