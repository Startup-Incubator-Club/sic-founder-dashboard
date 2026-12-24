import { z } from "zod";

/**
 * Granola's official public API (design doc, "Sources > Granola"). Personal API key, Business or
 * Enterprise plan only. Base URL https://public-api.granola.ai/v1, `Authorization: Bearer grn_...`.
 *
 * The client never logs, and no error message it throws contains the API key or any note content.
 * Every response is parsed with Zod: strict on the fields we use, unknown fields passed through.
 */

export const GRANOLA_BASE_URL = "https://public-api.granola.ai/v1";
/** Granola gives webhook receivers 15 s; API calls use the same deadline. */
export const GRANOLA_TIMEOUT_MS = 15_000;
/** Granola allows 5 requests per second sustained (25 burst). We stay at the sustained rate. */
export const GRANOLA_RATE_PER_SECOND = 5;
/** Granola's maximum page size for list endpoints. */
export const GRANOLA_PAGE_SIZE = 30;

export const GRANOLA_EVENTS = ["note.generated", "note.edited"] as const;
export type GranolaEvent = (typeof GRANOLA_EVENTS)[number];

// ---------------------------------------------------------------------------------------------
// Response shapes

const nullableString = z.string().nullable().optional();

export const GranolaFolderSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  parent_folder_id: nullableString,
});
export type GranolaFolder = z.infer<typeof GranolaFolderSchema>;

export const GranolaNoteSummarySchema = z.looseObject({
  id: z.string().min(1),
  title: nullableString,
  created_at: z.string(),
  updated_at: z.string(),
  deleted_at: nullableString,
});
export type GranolaNoteListItem = z.infer<typeof GranolaNoteSummarySchema>;

/**
 * One transcript entry. Granola's docs do not spell the entry shape out in the pages we checked, so
 * only `text` is required; speaker and times are read loosely by `map.ts`.
 */
export const GranolaTranscriptEntrySchema = z.looseObject({
  text: z.string(),
  speaker: z.unknown().optional(),
  start_time: z.unknown().optional(),
  end_time: z.unknown().optional(),
});
export type GranolaTranscriptEntry = z.infer<typeof GranolaTranscriptEntrySchema>;

export const GranolaNoteSchema = z.looseObject({
  id: z.string().min(1),
  title: nullableString,
  created_at: z.string(),
  updated_at: z.string(),
  deleted_at: nullableString,
  /** Granola's AI summary. Never the founder's notes (design doc, Open question 3). */
  summary_text: nullableString,
  summary_markdown: nullableString,
  /** The note owner's own typed notes. Null unless the key belongs to the note's creator. */
  private_notes_text: nullableString,
  private_notes_markdown: nullableString,
  /** Null unless requested with include=transcript (and allowed by the workspace). */
  transcript: z.array(GranolaTranscriptEntrySchema).nullable().optional(),
  calendar_event: z.unknown().optional(),
});
export type GranolaNote = z.infer<typeof GranolaNoteSchema>;

const cursorFields = {
  hasMore: z.boolean().optional(),
  cursor: z.string().nullable().optional(),
};

const FolderPageSchema = z.looseObject({ folders: z.array(GranolaFolderSchema), ...cursorFields });
const NotePageSchema = z.looseObject({ notes: z.array(GranolaNoteSummarySchema), ...cursorFields });

export const GranolaWebhookEndpointSchema = z.looseObject({
  id: z.string().min(1),
  signing_secret: z.string().startsWith("whsec_"),
});
const DeletedSchema = z.looseObject({ id: z.string(), deleted: z.literal(true) });

export type Page<T> = { items: T[]; nextCursor: string | null };

// ---------------------------------------------------------------------------------------------
// Errors

export type GranolaErrorKind =
  | "auth" // 401: key wrong or revoked
  | "forbidden" // 403: plan has no API, or scope disabled by an admin
  | "not_found" // 404: note or endpoint gone, or the webhooks API is not on this plan
  | "rate_limited" // 429
  | "server" // 5xx
  | "client" // other 4xx
  | "transcript_too_large"
  | "timeout"
  | "network"
  | "bad_response";

export class GranolaError extends Error {
  kind: GranolaErrorKind;
  status: number | null;
  /** For 429: how long Granola asked us to wait, when it said. */
  retryAfterMs: number | null;
  constructor(kind: GranolaErrorKind, message: string, status: number | null = null, retryAfterMs: number | null = null) {
    super(message);
    this.name = "GranolaError";
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
  /** Worth trying again later (sweep or webhook retry), as opposed to a setup problem. */
  get retryable(): boolean {
    return ["rate_limited", "server", "timeout", "network"].includes(this.kind);
  }
}

/** Retry-After as seconds or an HTTP date. Null when absent or unreadable. */
export function parseRetryAfter(value: string | null, now: Date = new Date()): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - now.getTime());
}

// ---------------------------------------------------------------------------------------------
// Rate limiter

export type Clock = { now(): number; sleep(ms: number): Promise<void> };
const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/**
 * Token bucket: `capacity` tokens, refilled at `ratePerSecond`. Per client instance, so per API key
 * and per server invocation; Granola's own 429 is the backstop across invocations.
 */
export class TokenBucket {
  private tokens: number;
  private last: number;
  private queue: Promise<void> = Promise.resolve();
  constructor(
    private readonly ratePerSecond: number,
    private readonly capacity: number,
    private readonly clock: Clock = realClock,
  ) {
    this.tokens = capacity;
    this.last = clock.now();
  }

  private refill() {
    const now = this.clock.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.ratePerSecond);
    this.last = now;
  }

  /** Resolves when a request may go. Callers are served in order. */
  take(): Promise<void> {
    const next = this.queue.then(async () => {
      this.refill();
      while (this.tokens < 1) {
        await this.clock.sleep(Math.ceil(((1 - this.tokens) / this.ratePerSecond) * 1000));
        this.refill();
      }
      this.tokens -= 1;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}

// ---------------------------------------------------------------------------------------------
// Client

export interface GranolaClient {
  listFolders(args?: { cursor?: string | null }): Promise<Page<GranolaFolder>>;
  /** Only notes with a generated summary are listed by Granola. `folderId` includes subfolders. */
  listNotes(args: { folderId: string; updatedAfter?: string | null; cursor?: string | null }): Promise<Page<GranolaNoteListItem>>;
  getNote(id: string, opts?: { transcript?: boolean }): Promise<GranolaNote>;
  /** Registers a folder-scoped endpoint. The signing secret is returned once: encrypt it at once. */
  createWebhook(args: {
    url: string;
    folderIds: string[];
    events?: readonly GranolaEvent[];
  }): Promise<{ id: string; signingSecret: string }>;
  deleteWebhook(id: string): Promise<void>;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type GranolaHttpOptions = {
  baseUrl?: string;
  timeoutMs?: number;
  limiter?: TokenBucket;
  clock?: Clock;
};

const NOTE_ID = /^not_[A-Za-z0-9]{14}$/i;
const FOLDER_ID = /^fol_[A-Za-z0-9]{14}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function requireId(id: string, what: string, pattern: RegExp = SAFE_ID): string {
  if (!pattern.test(id)) throw new GranolaError("client", `Invalid Granola ${what} id`);
  return id;
}

/** Real client over `fetchImpl`. Construct one per team key; it never stores the key anywhere else. */
export class GranolaHttpClient implements GranolaClient {
  readonly #apiKey: string;
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #limiter: TokenBucket;

  constructor(apiKey: string, fetchImpl: FetchLike, opts: GranolaHttpOptions = {}) {
    if (!apiKey || /\s/.test(apiKey)) throw new GranolaError("auth", "Granola API key is missing or malformed");
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl;
    this.#baseUrl = (opts.baseUrl ?? GRANOLA_BASE_URL).replace(/\/+$/, "");
    this.#timeoutMs = opts.timeoutMs ?? GRANOLA_TIMEOUT_MS;
    this.#limiter = opts.limiter ?? new TokenBucket(GRANOLA_RATE_PER_SECOND, GRANOLA_RATE_PER_SECOND, opts.clock);
  }

  /** Belt and braces: strip the key from any text before it becomes an error message. */
  #redact(text: string): string {
    return text.split(this.#apiKey).join("[redacted]");
  }

  async #request<T>(method: "GET" | "POST" | "DELETE", path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
    // Path without query, for messages: ids only, never content.
    const label = `${method} ${path.split("?")[0]}`;
    await this.#limiter.take();
    let res: Response;
    try {
      res = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.#apiKey}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.#timeoutMs),
        redirect: "error",
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new GranolaError("timeout", `Granola ${label} timed out after ${this.#timeoutMs} ms`);
      }
      throw new GranolaError("network", this.#redact(`Granola ${label} could not connect`));
    }

    if (!res.ok) throw await this.#httpError(res, label);

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new GranolaError("bad_response", `Granola ${label} returned a body that is not JSON`, res.status);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      // Paths only: issue messages could echo values.
      const paths = parsed.error.issues.map((i) => i.path.join(".") || "(root)").slice(0, 5);
      throw new GranolaError("bad_response", `Granola ${label} returned an unexpected shape at ${paths.join(", ")}`, res.status);
    }
    return parsed.data;
  }

  async #httpError(res: Response, label: string): Promise<GranolaError> {
    const status = res.status;
    // Read the error code only; the rest of the body is never put in a message.
    let code: string | null = null;
    try {
      const body = (await res.json()) as { code?: unknown; error?: { code?: unknown } };
      const c = body?.code ?? body?.error?.code;
      code = typeof c === "string" ? c : null;
    } catch {
      /* not JSON */
    }
    if (code === "TRANSCRIPT_TOO_LARGE") {
      return new GranolaError("transcript_too_large", `Granola ${label}: transcript too large to return inline`, status);
    }
    if (status === 401) return new GranolaError("auth", `Granola ${label}: API key rejected (401)`, status);
    if (status === 403) {
      return new GranolaError("forbidden", `Granola ${label}: not allowed (403); the plan may not include the API, or an admin disabled it`, status);
    }
    if (status === 404) return new GranolaError("not_found", `Granola ${label}: not found (404)`, status);
    if (status === 429) {
      return new GranolaError("rate_limited", `Granola ${label}: rate limited (429)`, status, parseRetryAfter(res.headers.get("retry-after")));
    }
    if (status >= 500) return new GranolaError("server", `Granola ${label}: server error (${status})`, status);
    return new GranolaError("client", `Granola ${label}: request refused (${status})`, status);
  }

  async listFolders(args: { cursor?: string | null } = {}): Promise<Page<GranolaFolder>> {
    const q = new URLSearchParams({ page_size: String(GRANOLA_PAGE_SIZE) });
    if (args.cursor) q.set("cursor", args.cursor);
    const page = await this.#request("GET", `/folders?${q}`, FolderPageSchema);
    return { items: page.folders, nextCursor: page.hasMore === false ? null : (page.cursor ?? null) };
  }

  async listNotes(args: { folderId: string; updatedAfter?: string | null; cursor?: string | null }): Promise<Page<GranolaNoteListItem>> {
    const q = new URLSearchParams({
      folder_id: requireId(args.folderId, "folder", FOLDER_ID),
      page_size: String(GRANOLA_PAGE_SIZE),
    });
    if (args.updatedAfter) q.set("updated_after", args.updatedAfter);
    if (args.cursor) q.set("cursor", args.cursor);
    const page = await this.#request("GET", `/notes?${q}`, NotePageSchema);
    return { items: page.notes, nextCursor: page.hasMore === false ? null : (page.cursor ?? null) };
  }

  async getNote(id: string, opts: { transcript?: boolean } = {}): Promise<GranolaNote> {
    const path = `/notes/${requireId(id, "note", NOTE_ID)}${opts.transcript ? "?include=transcript" : ""}`;
    return this.#request("GET", path, GranolaNoteSchema);
  }

  async createWebhook(args: { url: string; folderIds: string[]; events?: readonly GranolaEvent[] }) {
    if (!args.url.startsWith("https://")) throw new GranolaError("client", "Granola webhook URL must be https");
    if (args.folderIds.length < 1 || args.folderIds.length > 100) {
      throw new GranolaError("client", "Granola webhook needs 1 to 100 folder ids");
    }
    args.folderIds.forEach((f) => requireId(f, "folder", FOLDER_ID));
    const res = await this.#request("POST", "/webhook-endpoints", GranolaWebhookEndpointSchema, {
      url: args.url,
      // A founder's personal key; notes in private folders need the personal scope.
      scopes: ["personal"],
      events: [...(args.events ?? GRANOLA_EVENTS)],
      folder_ids: args.folderIds,
    });
    return { id: res.id, signingSecret: res.signing_secret };
  }

  async deleteWebhook(id: string): Promise<void> {
    await this.#request("DELETE", `/webhook-endpoints/${requireId(id, "webhook endpoint")}`, DeletedSchema);
  }
}

/**
 * Every page of a list, following cursors. `maxPages` stops a runaway loop if the API ever
 * repeats a cursor; hitting it throws rather than returning a silently partial list.
 */
export async function collectAll<T>(
  fetchPage: (cursor: string | null) => Promise<Page<T>>,
  maxPages = 100,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(cursor);
    out.push(...page.items);
    if (!page.nextCursor) return out;
    if (seen.has(page.nextCursor)) throw new GranolaError("bad_response", "Granola pagination repeated a cursor");
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new GranolaError("bad_response", `Granola pagination exceeded ${maxPages} pages`);
}
