// Deepgram's pre-recorded API, on the team's own key (design doc 2026-12-24, part 2). Deepgram
// fetches the audio itself from a short-lived signed URL. This is the server's only call to a
// speech model, and it runs only with TRANSCRIBE_MODE=real.
//
// Not sent: mip_opt_out=true. Deepgram's reference says to check its docs "for pricing impacts"
// before opting out of its Model Improvement Program, so it is left to the team's account setting.

export type DeepgramErrorCode = "bad_key" | "no_credit" | "timeout" | "failed";

/** Messages are safe to show: never the key, never the audio URL. */
export class DeepgramError extends Error {
  code: DeepgramErrorCode;
  constructor(code: DeepgramErrorCode, message: string) {
    super(message);
    this.name = "DeepgramError";
    this.code = code;
  }
}

export const DEEPGRAM_LISTEN_URL =
  "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&diarize=true&punctuate=true&paragraphs=true";

/** Under the function's 300 s limit, so a slow transcription ends as "timeout", not a killed request. */
export const DEEPGRAM_TIMEOUT_MS = 280_000;

export const FAKE_TRANSCRIPT = [
  "Speaker 1: Thanks for making time. How do you handle this today?",
  "Speaker 2: Mostly a spreadsheet. It takes me about two hours every Friday.",
  "Speaker 1: What would you pay to get those two hours back?",
  "Speaker 2: Maybe twenty dollars a month, if it just worked.",
].join("\n");

type Paragraph = { speaker?: number; sentences?: { text?: string }[] };
type ListenBody = {
  metadata?: { duration?: number };
  results?: { channels?: { alternatives?: { transcript?: string; paragraphs?: { paragraphs?: Paragraph[] } }[] }[] };
};

function transcriptOf(body: ListenBody): string {
  const alt = body.results?.channels?.[0]?.alternatives?.[0];
  const paragraphs = alt?.paragraphs?.paragraphs ?? [];
  if (paragraphs.length > 0) {
    return paragraphs
      .map((p) => {
        const text = (p.sentences ?? []).map((s) => s.text ?? "").join(" ").trim();
        return typeof p.speaker === "number" ? `Speaker ${p.speaker + 1}: ${text}` : text;
      })
      .join("\n");
  }
  return (alt?.transcript ?? "").trim();
}

export async function transcribeFromUrl(
  apiKey: string,
  audioUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = DEEPGRAM_TIMEOUT_MS,
): Promise<{ transcript: string; durationSeconds: number }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(DEEPGRAM_LISTEN_URL, {
      method: "POST",
      headers: { Authorization: `Token ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ url: audioUrl }),
      signal: abort.signal,
    });
  } catch {
    if (abort.signal.aborted) throw new DeepgramError("timeout", "Deepgram took too long. Try again.");
    throw new DeepgramError("failed", "Could not reach Deepgram. Try again.");
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) throw new DeepgramError("bad_key", "Deepgram rejected the team's key.");
  if (res.status === 402) throw new DeepgramError("no_credit", "The team's Deepgram account is out of credit.");
  if (!res.ok) throw new DeepgramError("failed", `Deepgram could not transcribe this recording (HTTP ${res.status}).`);
  let body: ListenBody;
  try {
    body = (await res.json()) as ListenBody;
  } catch {
    throw new DeepgramError("failed", "Deepgram sent back an answer that could not be read.");
  }
  return { transcript: transcriptOf(body), durationSeconds: Number(body.metadata?.duration ?? 0) };
}
