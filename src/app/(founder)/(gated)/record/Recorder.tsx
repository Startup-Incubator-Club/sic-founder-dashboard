"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { RECORDING_BITS_PER_SECOND, RECORDING_MAX_SECONDS } from "@/lib/transcribe/limits";
import { startUploadAction, transcribeAction } from "./actions";
import { addChunk, clearPending, loadPending, startPending } from "./pending";
import { listen, openAudio } from "./voice";
import { VoiceBars } from "./VoiceBars";

type Phase = "idle" | "recording" | "stopped" | "saving" | "transcribing" | "done";
type Mime = "audio/mp4" | "audio/webm";

const timeOfDay = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

/**
 * Records in the browser (MediaRecorder: iOS Safari gives audio/mp4, Chrome audio/webm), holds a
 * screen wake lock, stops at the length cap or when the page is hidden, and keeps what it has.
 * Saving needs the consent tick; the audio goes straight to storage through a signed URL.
 * Each piece is also kept in this browser (pending.ts) until it is saved or discarded, so leaving
 * the page or the phone dropping the tab does not lose it: /record offers it again.
 */
export function Recorder() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [bytes, setBytes] = useState(0);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [recoveredAt, setRecoveredAt] = useState<number | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);

  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const chunks = useRef<Blob[]>([]);
  const mime = useRef<Mime>("audio/webm");
  const startedAt = useRef(0);
  const seconds = useRef(0);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);
  // Browser-store writes run one after another, in the order the pieces arrive.
  const writes = useRef<Promise<void>>(Promise.resolve());
  const seq = useRef(0);
  const unsaved = phase === "recording" || phase === "stopped" || phase === "saving";

  function release() {
    if (ticker.current) clearInterval(ticker.current);
    ticker.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setAnalyser(null);
    audio.current?.close().catch(() => {});
    audio.current = null;
    wakeLock.current?.release().catch(() => {});
    wakeLock.current = null;
  }

  function stop() {
    const r = recorder.current;
    if (r && r.state !== "inactive") r.stop();
  }

  async function start() {
    setError(null);
    setNotice(null);
    setConsent(false);
    const sound = openAudio();
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      sound?.close().catch(() => {});
      setError("Allow the microphone to record, then try again.");
      return;
    }
    mime.current = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : "audio/webm";
    const r = new MediaRecorder(s, { mimeType: mime.current, audioBitsPerSecond: RECORDING_BITS_PER_SECOND });
    chunks.current = [];
    seq.current = 0;
    setRecoveredAt(null);
    const meta = { mime: mime.current, seconds: 0, startedAt: Date.now() };
    writes.current = writes.current.then(() => startPending(meta));
    r.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size > 0) {
        chunks.current.push(e.data);
        const n = seq.current++;
        const data = e.data;
        const secs = Math.min(RECORDING_MAX_SECONDS, Math.max(1, Math.round((Date.now() - startedAt.current) / 1000)));
        writes.current = writes.current.then(() => addChunk(n, data, secs));
      }
    };
    r.onstop = () => {
      release();
      setBytes(chunks.current.reduce((n, c) => n + c.size, 0));
      setPhase("stopped");
    };
    recorder.current = r;
    stream.current = s;
    audio.current = sound;
    setAnalyser(listen(sound, s));
    // A chunk every second, so audio recorded before the page is hidden is never lost.
    r.start(1000);
    startedAt.current = Date.now();
    seconds.current = 0;
    setElapsed(0);
    ticker.current = setInterval(() => {
      const n = Math.min(RECORDING_MAX_SECONDS, Math.floor((Date.now() - startedAt.current) / 1000));
      seconds.current = n;
      setElapsed(n);
      if (n >= RECORDING_MAX_SECONDS) stop();
    }, 1000);
    setPhase("recording");
    try {
      const lock = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock;
      wakeLock.current = lock ? await lock.request("screen") : null;
    } catch {
      // No wake lock (older browsers, low battery): the "keep this screen open" note still applies.
    }
  }

  // An unsaved recording from an earlier visit (page left, reloaded, or tab dropped by the phone).
  useEffect(() => {
    let live = true;
    loadPending().then((p) => {
      if (!live || !p || recorder.current) return;
      chunks.current = p.chunks;
      mime.current = p.meta.mime;
      seconds.current = Math.max(1, Math.min(RECORDING_MAX_SECONDS, p.meta.seconds));
      setElapsed(seconds.current);
      setBytes(p.chunks.reduce((n, c) => n + c.size, 0));
      setRecoveredAt(p.meta.startedAt);
      setPhase("stopped");
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 2000);
    return () => clearTimeout(t);
  }, [notice]);

  // Closing or reloading the tab while a recording is unsaved asks first.
  useEffect(() => {
    if (!unsaved) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [unsaved]);

  async function discard() {
    chunks.current = [];
    setBytes(0);
    setRecoveredAt(null);
    setConsent(false);
    setPhase("idle");
    writes.current = writes.current.then(() => clearPending());
    await writes.current;
  }

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") stop();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      stop();
      release();
    };
  }, []);

  async function save() {
    const blob = new Blob(chunks.current, { type: mime.current });
    if (!consent || blob.size === 0) return;
    setPhase("saving");
    setError(null);
    const started = await startUploadAction({ consent: true, mimeType: mime.current, durationSeconds: Math.max(1, seconds.current) }).catch(
      () => ({ ok: false as const, message: "Could not reach the server. Check your connection and save again." }),
    );
    if (!started.ok) {
      setError(started.message);
      setPhase("stopped");
      return;
    }
    const put = await fetch(started.uploadUrl, { method: "PUT", body: blob, headers: { "content-type": mime.current } }).catch(() => null);
    if (!put || !put.ok) {
      setError("The upload did not finish. Check your connection and save again.");
      setPhase("stopped");
      return;
    }
    chunks.current = [];
    setBytes(0);
    setRecoveredAt(null);
    writes.current = writes.current.then(() => clearPending());
    setPhase("transcribing");
    router.refresh();
    const done = await transcribeAction(started.recordingId).catch(() => null);
    setPhase("done");
    if (done === null) setError("Saved, but the transcript has not started. Tap Transcribe on it in the list below.");
    else if (!done.ok) setError(done.message);
    else if (done.row.status === "ready") setNotice("Transcript ready.");
    else setError("Saved. The transcript did not work: see the list below.");
    router.refresh();
  }

  return (
    <section className="recorder" aria-label="Recorder">
      {(phase === "idle" || phase === "done") && (
        <button type="button" onClick={start}>● Record</button>
      )}
      {phase === "recording" && (
        <>
          <p aria-live="polite" className="clock">recording {clock(elapsed)}</p>
          {analyser && <VoiceBars analyser={analyser} />}
          <button type="button" onClick={stop}>■ Stop</button>
          <p className="muted">Keep this screen open: phones stop recording when the screen locks.</p>
        </>
      )}
      {(phase === "stopped" || phase === "saving") && (
        <>
          {recoveredAt !== null && (
            <p role="status">You have an unsaved recording from {timeOfDay.format(new Date(recoveredAt))}. Save it or discard it.</p>
          )}
          <p className="clock">Recorded {clock(elapsed)}</p>
          <label className="radio">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> Everyone in this
            conversation agreed to be recorded
          </label>
          <div className="actions">
          <button type="button" onClick={save} disabled={!consent || bytes === 0 || phase === "saving"}>
            {phase === "saving" ? "Saving..." : "Save recording"}
          </button>
          <button type="button" className="secondary danger" onClick={discard} disabled={phase === "saving"}>
            Discard
          </button>
          </div>
        </>
      )}
      {phase === "transcribing" && <p role="status">Transcribing… (about a minute)</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="success">{notice}</p>}
    </section>
  );
}
