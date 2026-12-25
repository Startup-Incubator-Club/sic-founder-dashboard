import { describe, expect, it, vi } from "vitest";
import { DeepgramError, FAKE_TRANSCRIPT, transcribeFromUrl } from "@/lib/transcribe/deepgram";

const KEY = "dg_test_key_1234567890";
const AUDIO = "https://storage.example/recordings/t/r.webm?token=abc";
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const paragraphsBody = {
  metadata: { duration: 61.4 },
  results: {
    channels: [
      {
        alternatives: [
          {
            transcript: "hi there how much would you pay",
            paragraphs: {
              paragraphs: [
                { speaker: 0, sentences: [{ text: "Hi there." }, { text: "Thanks for coming." }] },
                { speaker: 1, sentences: [{ text: "How much would you pay?" }] },
              ],
            },
          },
        ],
      },
    ],
  },
};

describe("transcribeFromUrl", () => {
  it("sends the URL with the Token header and nova-3", async () => {
    const f = vi.fn(async () => ok(paragraphsBody));
    await transcribeFromUrl(KEY, AUDIO, f as unknown as typeof fetch);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://api.deepgram.com/v1/listen");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ model: "nova-3", smart_format: "true", diarize: "true", punctuate: "true", paragraphs: "true" });
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Token ${KEY}`);
    expect(JSON.parse(init.body as string)).toEqual({ url: AUDIO });
  });

  it("joins diarized paragraphs as Speaker lines, numbered from 1, and returns the duration", async () => {
    const r = await transcribeFromUrl(KEY, AUDIO, (async () => ok(paragraphsBody)) as unknown as typeof fetch);
    expect(r).toEqual({ transcript: "Speaker 1: Hi there. Thanks for coming.\nSpeaker 2: How much would you pay?", durationSeconds: 61.4 });
  });

  it("falls back to the plain transcript when there are no paragraphs", async () => {
    const body = { metadata: { duration: 3 }, results: { channels: [{ alternatives: [{ transcript: "just this" }] }] } };
    expect((await transcribeFromUrl(KEY, AUDIO, (async () => ok(body)) as unknown as typeof fetch)).transcript).toBe("just this");
  });

  it.each([
    [401, "bad_key"],
    [403, "bad_key"],
    [402, "no_credit"],
    [500, "failed"],
    [400, "failed"],
  ] as const)("maps HTTP %i to %s, and never puts the key or the audio URL in the message", async (status, code) => {
    const err = await transcribeFromUrl(KEY, AUDIO, (async () => new Response("{}", { status })) as unknown as typeof fetch).catch((e) => e);
    expect(err).toBeInstanceOf(DeepgramError);
    expect(err.code).toBe(code);
    expect(err.message).not.toContain(KEY);
    expect(err.message).not.toContain("token=abc");
  });

  it("maps an abort to timeout", async () => {
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
    await expect(transcribeFromUrl(KEY, AUDIO, hang, 20)).rejects.toMatchObject({ code: "timeout" });
  });

  it("maps a network failure or an unreadable body to failed", async () => {
    await expect(transcribeFromUrl(KEY, AUDIO, (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch)).rejects.toMatchObject({ code: "failed" });
    await expect(transcribeFromUrl(KEY, AUDIO, (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch)).rejects.toMatchObject({ code: "failed" });
  });

  it("has a canned transcript for fake mode", () => {
    expect(FAKE_TRANSCRIPT).toMatch(/^Speaker 1: /);
  });
});
