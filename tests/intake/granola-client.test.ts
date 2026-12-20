import { describe, expect, it, vi } from "vitest";
import {
  GRANOLA_BASE_URL,
  GranolaError,
  GranolaHttpClient,
  TokenBucket,
  collectAll,
  parseRetryAfter,
  type Clock,
  type FetchLike,
} from "@/lib/intake/granola/client";
import { FakeGranola, fakeNote } from "@/lib/intake/granola/fake";

const KEY = "grn_TestKeyDoNotLeak_9f8e7d6c5b4a";
const NOTE_ID = "not_AbCdEfGhIjKlMn";
const FOLDER = "fol_AbCdEfGhIjKlMn";

type Call = { url: string; init: RequestInit };

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/** Stub fetch: answers from a queue of responses (or functions), records every call. */
function stubFetch(...answers: Array<Response | ((c: Call) => Response) | Error>) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = vi.fn(async (url: string, init: RequestInit) => {
    const c = { url, init };
    calls.push(c);
    const next = answers.shift();
    if (!next) throw new Error("no more stubbed responses");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(c) : next;
  });
  return { fetchImpl, calls };
}

/** A limiter that never waits, so tests that are not about rate limiting stay instant. */
const noLimit = () => new TokenBucket(1_000_000, 1_000_000);

function client(...answers: Parameters<typeof stubFetch>) {
  const s = stubFetch(...answers);
  return { ...s, c: new GranolaHttpClient(KEY, s.fetchImpl, { limiter: noLimit() }) };
}

async function caught(p: Promise<unknown>): Promise<GranolaError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(GranolaError);
    return e as GranolaError;
  }
  throw new Error("expected a rejection");
}

const fullNote = {
  id: NOTE_ID,
  object: "note",
  title: "Call with Dana",
  owner: { name: "Founder", email: "f@example.com" },
  created_at: "2027-02-10T18:00:00Z",
  updated_at: "2027-02-10T19:00:00Z",
  deleted_at: null,
  summary_text: "AI summary",
  summary_markdown: "AI summary",
  private_notes_text: "my notes",
  private_notes_markdown: "my notes",
  transcript: [{ text: "hello", speaker: { source: "microphone" } }],
  calendar_event: null,
  some_future_field: { nested: true },
};

describe("GranolaHttpClient requests", () => {
  it("sends Bearer auth to the official base URL with a timeout signal and no redirects", async () => {
    const { c, calls } = client(json(200, fullNote));
    await c.getNote(NOTE_ID);
    expect(calls[0].url).toBe(`${GRANOLA_BASE_URL}/notes/${NOTE_ID}`);
    expect(calls[0].init.method).toBe("GET");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].init.redirect).toBe("error");
  });

  it("asks for the transcript only when told to", async () => {
    const { c, calls } = client(json(200, fullNote), json(200, { ...fullNote, transcript: null }));
    await c.getNote(NOTE_ID, { transcript: true });
    await c.getNote(NOTE_ID);
    expect(calls[0].url).toBe(`${GRANOLA_BASE_URL}/notes/${NOTE_ID}?include=transcript`);
    expect(calls[1].url).not.toContain("include");
  });

  it("parses a note, keeping unknown fields and separating summary from private notes", async () => {
    const { c } = client(json(200, fullNote));
    const n = await c.getNote(NOTE_ID);
    expect(n.summary_text).toBe("AI summary");
    expect(n.private_notes_text).toBe("my notes");
    expect((n as Record<string, unknown>).some_future_field).toEqual({ nested: true });
  });

  it("accepts a note with optional fields missing", async () => {
    const { c } = client(json(200, { id: NOTE_ID, created_at: "2027-02-10T18:00:00Z", updated_at: "2027-02-10T18:00:00Z" }));
    const n = await c.getNote(NOTE_ID);
    expect(n.private_notes_text).toBeUndefined();
  });

  it("rejects a malformed id before calling Granola", async () => {
    const { c, fetchImpl } = client();
    expect((await caught(c.getNote("../folders"))).kind).toBe("client");
    expect((await caught(c.listNotes({ folderId: "fol_x/../y" }))).kind).toBe("client");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("lists notes in a folder with updated_after, cursor and page_size 30", async () => {
    const { c, calls } = client(
      json(200, { notes: [{ id: NOTE_ID, title: null, created_at: "2027-02-10T18:00:00Z", updated_at: "2027-02-10T18:00:00Z" }], hasMore: true, cursor: "abc" }),
    );
    const page = await c.listNotes({ folderId: FOLDER, updatedAfter: "2027-02-01T00:00:00Z", cursor: "prev" });
    const u = new URL(calls[0].url);
    expect(u.pathname).toBe("/v1/notes");
    expect(u.searchParams.get("folder_id")).toBe(FOLDER);
    expect(u.searchParams.get("updated_after")).toBe("2027-02-01T00:00:00Z");
    expect(u.searchParams.get("cursor")).toBe("prev");
    expect(u.searchParams.get("page_size")).toBe("30");
    expect(page).toEqual({ items: [expect.objectContaining({ id: NOTE_ID })], nextCursor: "abc" });
  });

  it("treats hasMore false as the last page even if a cursor is present", async () => {
    const { c } = client(json(200, { folders: [{ id: FOLDER, name: "Interviews" }], hasMore: false, cursor: "stale" }));
    expect(await c.listFolders()).toEqual({ items: [expect.objectContaining({ name: "Interviews" })], nextCursor: null });
  });

  it("creates a folder-scoped webhook with the personal scope and returns the whsec secret", async () => {
    const { c, calls } = client(json(201, { id: "whe_123", object: "webhook_endpoint", signing_secret: "whsec_c2VjcmV0" }));
    const res = await c.createWebhook({ url: "https://hub.example/api/webhooks/granola", folderIds: [FOLDER] });
    expect(res).toEqual({ id: "whe_123", signingSecret: "whsec_c2VjcmV0" });
    expect(calls[0].url).toBe(`${GRANOLA_BASE_URL}/webhook-endpoints`);
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      url: "https://hub.example/api/webhooks/granola",
      scopes: ["personal"],
      events: ["note.generated", "note.edited"],
      folder_ids: [FOLDER],
    });
  });

  it("refuses a non-https webhook URL or no folders", async () => {
    const { c, fetchImpl } = client();
    expect((await caught(c.createWebhook({ url: "http://x", folderIds: [FOLDER] }))).kind).toBe("client");
    expect((await caught(c.createWebhook({ url: "https://x", folderIds: [] }))).kind).toBe("client");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("deletes a webhook endpoint", async () => {
    const { c, calls } = client(json(200, { id: "whe_123", object: "webhook_endpoint", deleted: true }));
    await c.deleteWebhook("whe_123");
    expect(calls[0].init.method).toBe("DELETE");
    expect(calls[0].url).toBe(`${GRANOLA_BASE_URL}/webhook-endpoints/whe_123`);
  });
});

describe("GranolaHttpClient errors", () => {
  it.each([
    [401, "auth"],
    [403, "forbidden"],
    [404, "not_found"],
    [400, "client"],
    [500, "server"],
    [503, "server"],
  ] as const)("HTTP %i is %s", async (status, kind) => {
    const { c } = client(json(status, { message: `echo ${KEY} secret note text` }));
    const e = await caught(c.getNote(NOTE_ID));
    expect(e.kind).toBe(kind);
    expect(e.status).toBe(status);
  });

  it("429 carries Retry-After in ms and is retryable", async () => {
    const { c } = client(json(429, {}, { "retry-after": "7" }));
    const e = await caught(c.listFolders());
    expect(e.kind).toBe("rate_limited");
    expect(e.retryAfterMs).toBe(7000);
    expect(e.retryable).toBe(true);
  });

  it("429 without Retry-After still reports rate_limited", async () => {
    const { c } = client(json(429, {}));
    const e = await caught(c.listFolders());
    expect(e.kind).toBe("rate_limited");
    expect(e.retryAfterMs).toBeNull();
  });

  it("setup problems are not retryable; outages are", async () => {
    const { c } = client(json(401, {}), json(502, {}));
    expect((await caught(c.listFolders())).retryable).toBe(false);
    expect((await caught(c.listFolders())).retryable).toBe(true);
  });

  it("TRANSCRIPT_TOO_LARGE gets its own kind", async () => {
    const { c } = client(json(422, { code: "TRANSCRIPT_TOO_LARGE" }));
    expect((await caught(c.getNote(NOTE_ID, { transcript: true }))).kind).toBe("transcript_too_large");
  });

  it("a timeout is reported as timeout", async () => {
    const err = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const { c } = client(err);
    expect((await caught(c.getNote(NOTE_ID))).kind).toBe("timeout");
  });

  it("a real slow server hits the timeout", async () => {
    const slow: FetchLike = (_u, init) =>
      new Promise((_res, rej) => init.signal?.addEventListener("abort", () => rej(init.signal?.reason)));
    const c = new GranolaHttpClient(KEY, slow, { limiter: noLimit(), timeoutMs: 20 });
    expect((await caught(c.getNote(NOTE_ID))).kind).toBe("timeout");
  });

  it("a network failure is network", async () => {
    const { c } = client(new TypeError(`fetch failed for Bearer ${KEY}`));
    expect((await caught(c.getNote(NOTE_ID))).kind).toBe("network");
  });

  it("a wrong shape is bad_response, naming paths but not values", async () => {
    const { c } = client(json(200, { ...fullNote, id: 42, private_notes_text: 7 }));
    const e = await caught(c.getNote(NOTE_ID));
    expect(e.kind).toBe("bad_response");
    expect(e.message).toContain("id");
    expect(e.message).not.toContain("42");
  });

  it("a body that is not JSON is bad_response", async () => {
    const { c } = client(new Response("<html>", { status: 200 }));
    expect((await caught(c.getNote(NOTE_ID))).kind).toBe("bad_response");
  });

  it("the API key never appears in any error message or stack", async () => {
    const answers = [
      json(401, { message: KEY }),
      json(403, { message: KEY }),
      json(404, { message: KEY }),
      json(429, { message: KEY }, { "retry-after": "1" }),
      json(500, { message: KEY }),
      json(200, { id: KEY }),
      new TypeError(`connect ECONNREFUSED Authorization: Bearer ${KEY}`),
      new DOMException(`timeout ${KEY}`, "TimeoutError"),
    ];
    for (const a of answers) {
      const { c } = client(a);
      const e = await caught(c.getNote(NOTE_ID));
      expect(`${e.message}\n${e.stack}\n${JSON.stringify(e)}`).not.toContain(KEY);
    }
  });

  it("note content in a response never reaches an error message", async () => {
    const { c } = client(json(200, { ...fullNote, created_at: 123, private_notes_text: "CONFIDENTIAL pricing" }));
    const e = await caught(c.getNote(NOTE_ID));
    expect(e.message).not.toContain("CONFIDENTIAL");
  });

  it("does not expose the key as an enumerable property", () => {
    const c = new GranolaHttpClient(KEY, stubFetch().fetchImpl, { limiter: noLimit() });
    expect(JSON.stringify(c)).not.toContain(KEY);
    expect(Object.values(c).map(String).join(" ")).not.toContain(KEY);
  });

  it("refuses an empty or malformed key without echoing it", () => {
    expect(() => new GranolaHttpClient("", stubFetch().fetchImpl)).toThrow(GranolaError);
    try {
      new GranolaHttpClient("grn_ab cd", stubFetch().fetchImpl);
    } catch (e) {
      expect((e as Error).message).not.toContain("grn_ab");
    }
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds and HTTP dates", () => {
    const now = new Date("2027-02-10T18:00:00Z");
    expect(parseRetryAfter("3", now)).toBe(3000);
    expect(parseRetryAfter("Wed, 10 Feb 2027 18:00:05 GMT", now)).toBe(5000);
    expect(parseRetryAfter("Wed, 10 Feb 2027 17:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter("soon", now)).toBeNull();
  });
});

describe("TokenBucket", () => {
  function fakeClock(): Clock & { t: number; slept: number[] } {
    const c = {
      t: 0,
      slept: [] as number[],
      now: () => c.t,
      sleep: async (ms: number) => {
        c.slept.push(ms);
        c.t += ms;
      },
    };
    return c;
  }

  it("lets a burst of `capacity` through, then holds to the rate", async () => {
    const clock = fakeClock();
    const b = new TokenBucket(5, 5, clock);
    for (let i = 0; i < 5; i++) await b.take();
    expect(clock.slept).toEqual([]);
    for (let i = 0; i < 5; i++) await b.take();
    // Five more requests at 5 per second take about one second of waiting.
    expect(clock.t).toBeGreaterThanOrEqual(1000);
    expect(clock.t).toBeLessThanOrEqual(1005);
  });

  it("the client waits on the limiter before every request (at most 5 per second)", async () => {
    const clock = fakeClock();
    const answers = Array.from({ length: 12 }, () => json(200, fullNote));
    const s = stubFetch(...answers);
    const c = new GranolaHttpClient(KEY, s.fetchImpl, { clock });
    await Promise.all(Array.from({ length: 12 }, () => c.getNote(NOTE_ID)));
    expect(s.calls).toHaveLength(12);
    // 5 free, then 7 more at 200 ms each.
    expect(clock.t).toBeGreaterThanOrEqual(1400);
  });
});

describe("collectAll (pagination)", () => {
  it("follows cursors through every page of the real client", async () => {
    const item = (i: number) => ({ id: `not_AbCdEfGhIjK${String(i).padStart(3, "0")}`, created_at: "2027-02-10T18:00:00Z", updated_at: "2027-02-10T18:00:00Z" });
    const { c, calls } = client(
      json(200, { notes: [item(1), item(2)], hasMore: true, cursor: "p2" }),
      json(200, { notes: [item(3)], hasMore: true, cursor: "p3" }),
      json(200, { notes: [], hasMore: false, cursor: null }),
    );
    const all = await collectAll((cursor) => c.listNotes({ folderId: FOLDER, cursor }));
    expect(all.map((n) => n.id)).toHaveLength(3);
    expect(calls.map((x) => new URL(x.url).searchParams.get("cursor"))).toEqual([null, "p2", "p3"]);
  });

  it("throws on a repeated cursor rather than looping", async () => {
    const e = await caught(collectAll(async () => ({ items: [1], nextCursor: "same" })));
    expect(e.message).toMatch(/repeated/);
  });

  it("throws past maxPages rather than returning a partial list", async () => {
    let n = 0;
    await expect(collectAll(async () => ({ items: [n], nextCursor: `c${++n}` }), 3)).rejects.toThrow(/exceeded 3 pages/);
  });

  it("a failing page fails the whole collection (the caller keeps its cursor)", async () => {
    const { c } = client(json(200, { notes: [], hasMore: true, cursor: "p2" }), json(429, {}, { "retry-after": "2" }));
    const e = await caught(collectAll((cursor) => c.listNotes({ folderId: FOLDER, cursor })));
    expect(e.kind).toBe("rate_limited");
  });
});

describe("FakeGranola", () => {
  const notes = Array.from({ length: 5 }, (_v, i) =>
    fakeNote({ id: `not_FakeNote0000000${i}`, folderIds: [FOLDER], updated_at: `2027-02-1${i}T00:00:00Z` }),
  );

  it("pages, filters by folder and updated_after, and lists only notes with a summary", async () => {
    const g = new FakeGranola({
      notes: [...notes, fakeNote({ id: "not_NoSummary000000", folderIds: [FOLDER], summary_text: null }), fakeNote({ id: "not_OtherFolder0000", folderIds: ["fol_Other000000000"] })],
      pageSize: 2,
    });
    const all = await collectAll((cursor) => g.listNotes({ folderId: FOLDER, cursor }));
    expect(all.map((n) => n.id)).toEqual(notes.map((n) => n.id));
    const recent = await collectAll((cursor) => g.listNotes({ folderId: FOLDER, cursor, updatedAfter: "2027-02-12T12:00:00Z" }));
    expect(recent.map((n) => n.id)).toEqual([notes[3].id, notes[4].id]);
  });

  it("returns the transcript only when asked", async () => {
    const g = new FakeGranola({ notes: [fakeNote({ id: NOTE_ID, transcript: [{ text: "hi" }] })] });
    expect((await g.getNote(NOTE_ID)).transcript).toBeNull();
    expect((await g.getNote(NOTE_ID, { transcript: true })).transcript).toEqual([{ text: "hi" }]);
    expect(await g.getNote(NOTE_ID)).not.toHaveProperty("folderIds");
  });

  it("creates and deletes webhooks, and 404s an unknown one", async () => {
    const g = new FakeGranola();
    const w = await g.createWebhook({ url: "https://x/hook", folderIds: [FOLDER] });
    expect(w.signingSecret).toMatch(/^whsec_/);
    expect(g.webhooks.get(w.id)?.events).toEqual(["note.generated", "note.edited"]);
    await g.deleteWebhook(w.id);
    expect((await caught(g.deleteWebhook(w.id))).kind).toBe("not_found");
  });

  it("injects failures and records calls", async () => {
    const g = new FakeGranola({ notes });
    g.failNext(new GranolaError("rate_limited", "429", 429, 1000));
    expect((await caught(g.getNote(notes[0].id))).kind).toBe("rate_limited");
    expect((await g.getNote(notes[0].id)).id).toBe(notes[0].id);
    expect(g.calls.map((c) => c.method)).toEqual(["getNote", "getNote"]);
    expect((await caught(g.getNote("not_Missing00000000"))).kind).toBe("not_found");
  });
});
