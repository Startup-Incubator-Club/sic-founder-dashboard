import { randomBytes } from "node:crypto";
import {
  GRANOLA_EVENTS,
  GRANOLA_PAGE_SIZE,
  GranolaError,
  type GranolaClient,
  type GranolaEvent,
  type GranolaFolder,
  type GranolaNote,
  type GranolaNoteListItem,
  type Page,
} from "./client";

/** A seeded note: the API's note fields plus the folders it sits in. */
export type FakeNote = GranolaNote & { folderIds: string[] };

export type FakeWebhook = { id: string; url: string; folderIds: string[]; events: GranolaEvent[]; signingSecret: string };

type Call = { method: keyof GranolaClient; args: unknown[] };

/**
 * In-memory Granola for tests and local dev (GRANOLA_MODE=fake). Behaves like the API where it
 * matters to us: list endpoints page with cursors, only notes with a summary are listed, the
 * transcript comes back only when asked for, and private notes are whatever was seeded.
 */
export class FakeGranola implements GranolaClient {
  folders: GranolaFolder[] = [];
  notes = new Map<string, FakeNote>();
  webhooks = new Map<string, FakeWebhook>();
  calls: Call[] = [];
  pageSize: number;
  private failures: GranolaError[] = [];
  private seq = 0;

  constructor(seed: { folders?: GranolaFolder[]; notes?: FakeNote[]; pageSize?: number } = {}) {
    this.folders = [...(seed.folders ?? [])];
    for (const n of seed.notes ?? []) this.notes.set(n.id, n);
    this.pageSize = seed.pageSize ?? GRANOLA_PAGE_SIZE;
  }

  addNote(note: FakeNote): void {
    this.notes.set(note.id, note);
  }

  /** The next call throws `err` (queue several to fail several calls in a row). */
  failNext(err: GranolaError): void {
    this.failures.push(err);
  }

  private enter(method: keyof GranolaClient, args: unknown[]) {
    this.calls.push({ method, args });
    const err = this.failures.shift();
    if (err) throw err;
  }

  private page<T>(all: T[], cursor: string | null | undefined): Page<T> {
    const start = cursor ? Number(cursor.replace(/^c_/, "")) : 0;
    if (!Number.isInteger(start) || start < 0) throw new GranolaError("client", "Invalid cursor", 400);
    const end = start + this.pageSize;
    return { items: all.slice(start, end), nextCursor: end < all.length ? `c_${end}` : null };
  }

  async listFolders(args: { cursor?: string | null } = {}): Promise<Page<GranolaFolder>> {
    this.enter("listFolders", [args]);
    const sorted = [...this.folders].sort((a, b) => a.name.localeCompare(b.name));
    return this.page(sorted, args.cursor);
  }

  async listNotes(args: { folderId: string; updatedAfter?: string | null; cursor?: string | null }): Promise<Page<GranolaNoteListItem>> {
    this.enter("listNotes", [args]);
    const after = args.updatedAfter ? Date.parse(args.updatedAfter) : null;
    const all = [...this.notes.values()]
      .filter((n) => n.folderIds.includes(args.folderId))
      .filter((n) => n.summary_text != null && n.summary_text !== "")
      .filter((n) => after === null || Date.parse(n.updated_at) > after)
      .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.id.localeCompare(b.id))
      .map(({ id, title, created_at, updated_at, deleted_at }) => ({ id, title, created_at, updated_at, deleted_at }));
    return this.page(all, args.cursor);
  }

  async getNote(id: string, opts: { transcript?: boolean } = {}): Promise<GranolaNote> {
    this.enter("getNote", [id, opts]);
    const n = this.notes.get(id);
    if (!n) throw new GranolaError("not_found", "Granola GET /notes: not found (404)", 404);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { folderIds, ...note } = n;
    return { ...note, transcript: opts.transcript ? (note.transcript ?? null) : null };
  }

  async createWebhook(args: { url: string; folderIds: string[]; events?: readonly GranolaEvent[] }) {
    this.enter("createWebhook", [args]);
    const id = `whe_fake${String(++this.seq).padStart(6, "0")}`;
    const signingSecret = `whsec_${randomBytes(24).toString("base64")}`;
    this.webhooks.set(id, { id, url: args.url, folderIds: [...args.folderIds], events: [...(args.events ?? GRANOLA_EVENTS)], signingSecret });
    return { id, signingSecret };
  }

  async deleteWebhook(id: string): Promise<void> {
    this.enter("deleteWebhook", [id]);
    if (!this.webhooks.delete(id)) throw new GranolaError("not_found", "Granola DELETE /webhook-endpoints: not found (404)", 404);
  }
}

/** A plausible note for tests and the local demo. Ids follow Granola's `not_` + 14 pattern. */
export function fakeNote(over: Partial<FakeNote> & { id: string }): FakeNote {
  return {
    title: "Customer call",
    created_at: "2027-02-10T18:00:00Z",
    updated_at: "2027-02-10T19:00:00Z",
    deleted_at: null,
    summary_text: "Granola's AI summary of the call.",
    summary_markdown: "Granola's AI summary of the call.",
    private_notes_text: null,
    private_notes_markdown: null,
    transcript: null,
    folderIds: [],
    ...over,
  };
}
