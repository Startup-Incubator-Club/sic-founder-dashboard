import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pending: (() => Promise<void>)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => Promise<void>) => pending.push(fn) }));
vi.mock("@/lib/agents/llm", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/agents/llm")>();
  return { ...real, llmFromEnv: vi.fn() };
});

import { llmFromEnv } from "@/lib/agents/llm";
import { POST } from "@/app/api/webhooks/granola/[connectionId]/route";
import { disconnectGranola } from "@/lib/intake/connections";
import { setFakeGranola } from "@/lib/intake/granola/fromEnv";
import { signWebhook } from "@/lib/intake/standardWebhooks";
import { adminClient, resetDb } from "../db/helpers";
import { recordingLlm, type RecordingLlm } from "../agents/fakeIntakeLlm";
import {
  EXTRACT_INTERVIEW,
  SORT_INTERVIEW,
  connectTo,
  draftsOf,
  interviewNote,
  kindAwareLlm,
  makeTeam,
  noteId,
  seededFake,
  stubGranolaEnv,
  type TeamSetup,
} from "../intake/granolaFixtures";
import type { FakeGranola } from "@/lib/intake/granola/fake";

const admin = adminClient();
let team: TeamSetup;
let fake: FakeGranola;
let connId: string;
let secret: string;
let llm: RecordingLlm;

const body = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ event_id: "evt_1", event_type: "note.generated", note_id: noteId(1), occurred_at: "2026-12-18T19:00:00Z", ...over });

function deliver(opts: { id?: string; raw?: string; ts?: number; sig?: string; conn?: string; headers?: Record<string, string> } = {}) {
  const raw = opts.raw ?? body();
  const id = opts.id ?? "msg_0001";
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  const sig = opts.sig ?? signWebhook({ id, timestamp: ts, body: raw, secret });
  const headers = opts.headers ?? { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": sig, "content-type": "application/json" };
  const conn = opts.conn ?? connId;
  return POST(new Request(`https://hub.example.test/api/webhooks/granola/${conn}`, { method: "POST", headers, body: raw }), {
    params: Promise.resolve({ connectionId: conn }),
  });
}

async function flush() {
  while (pending.length) await pending.shift()!();
}

const eventsCount = async () =>
  (await admin.from("intake_webhook_events").select("*", { count: "exact", head: true })).count;

beforeEach(async () => {
  pending.length = 0;
  stubGranolaEnv();
  await resetDb();
  team = await makeTeam();
  fake = seededFake([interviewNote(1)]);
  setFakeGranola(fake);
  connId = await connectTo(team, fake);
  secret = [...fake.webhooks.values()][0].signingSecret;
  llm = recordingLlm([SORT_INTERVIEW, EXTRACT_INTERVIEW]);
  vi.mocked(llmFromEnv).mockReturnValue(llm);
});

afterEach(() => {
  setFakeGranola(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/webhooks/granola/[connectionId]", { timeout: 60_000 }, () => {
  it("a valid delivery answers 200 at once and drafts the note after the response", async () => {
    const res = await deliver();
    expect(res.status).toBe(200);
    expect(await draftsOf(team.teamId)).toHaveLength(0); // nothing yet: the work runs in after()
    await flush();
    const drafts = await draftsOf(team.teamId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ source: "granola", source_item_id: noteId(1), team_id: team.teamId });
  });

  it("a replay of the same delivery id makes one draft", async () => {
    expect((await deliver()).status).toBe(200);
    const again = await deliver();
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true });
    await flush();
    expect(await draftsOf(team.teamId)).toHaveLength(1);
    expect(llm.calls).toBe(2);
    expect(await eventsCount()).toBe(1);
  });

  it("a new delivery for an unchanged note makes no model call", async () => {
    await deliver({ id: "msg_a" });
    await flush();
    await deliver({ id: "msg_b", raw: body({ event_type: "note.edited", event_id: "evt_2" }) });
    await flush();
    expect(llm.calls).toBe(2);
    expect(await draftsOf(team.teamId)).toHaveLength(1);
  });

  it("a bad signature answers 401 with no body, stores nothing, and schedules no work", async () => {
    const res = await deliver({ sig: "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    expect(pending).toHaveLength(0);
    expect(await eventsCount()).toBe(0);
  });

  it("a body changed after signing answers 401", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = signWebhook({ id: "msg_x", timestamp: ts, body: body(), secret });
    const res = await deliver({ id: "msg_x", ts, sig, raw: body({ note_id: noteId(2) }) });
    expect(res.status).toBe(401);
  });

  it("an expired timestamp answers 401 even with a valid signature", async () => {
    const res = await deliver({ ts: Math.floor(Date.now() / 1000) - 10 * 60 });
    expect(res.status).toBe(401);
    expect(pending).toHaveLength(0);
  });

  it("missing signature headers answer 401", async () => {
    const res = await deliver({ headers: { "content-type": "application/json" } });
    expect(res.status).toBe(401);
  });

  it("GRANOLA_MODE off answers 404 before reading anything", async () => {
    vi.stubEnv("GRANOLA_MODE", "");
    expect((await deliver()).status).toBe(404);
    expect(await eventsCount()).toBe(0);
  });

  it("an unknown, malformed or disconnected connection answers 404", async () => {
    expect((await deliver({ conn: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
    expect((await deliver({ conn: "not-a-uuid" })).status).toBe(404);
    expect((await disconnectGranola(team.ctx, { granola: () => fake })).ok).toBe(true);
    expect((await deliver()).status).toBe(404);
  });

  it("another team's signing secret does not open this team's endpoint", async () => {
    const other = await makeTeam("Other");
    const otherFake = seededFake();
    await connectTo(other, otherFake);
    const otherSecret = [...otherFake.webhooks.values()][0].signingSecret;
    const ts = Math.floor(Date.now() / 1000);
    const sig = signWebhook({ id: "msg_o", timestamp: ts, body: body(), secret: otherSecret });
    expect((await deliver({ id: "msg_o", ts, sig })).status).toBe(401);
  });

  it("events other than note.generated and note.edited are acknowledged and ignored", async () => {
    const res = await deliver({ raw: body({ event_type: "note.access_granted" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ignored: true });
    expect(pending).toHaveLength(0);
  });

  it("an oversized body answers 413", async () => {
    const raw = body({ padding: "x".repeat(70 * 1024) });
    expect((await deliver({ raw })).status).toBe(413);
  });

  it("never logs the body or the note content", async () => {
    const spies = (["log", "error", "warn", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    vi.mocked(llmFromEnv).mockReturnValue(recordingLlm([{ throw: "api" }]));
    await deliver({ raw: body({ secret_marker: "BODY-MARKER-123" }) });
    await flush();
    const logged = spies.flatMap((s) => s.mock.calls.flat()).map(String).join(" ");
    expect(logged).not.toContain("BODY-MARKER-123");
    expect(logged).not.toContain("Dana");
    expect(logged).not.toContain(secret);
  });

  it("the same message id delivered to two connections is processed for both (replay key includes the connection)", async () => {
    const other = await makeTeam("Shared Workspace Team");
    const otherConn = await connectTo(other, fake);
    const otherSecret = [...fake.webhooks.values()].find((w) => w.url.endsWith(otherConn))!.signingSecret;
    vi.mocked(llmFromEnv).mockReturnValue(kindAwareLlm() as unknown as RecordingLlm);
    const ts = Math.floor(Date.now() / 1000);
    expect((await deliver({ id: "msg_shared", ts })).status).toBe(200);
    const sig = signWebhook({ id: "msg_shared", timestamp: ts, body: body(), secret: otherSecret });
    const res = await deliver({ id: "msg_shared", ts, sig, conn: otherConn });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toMatchObject({ duplicate: true });
    await flush();
    expect(await draftsOf(team.teamId)).toHaveLength(1);
    expect(await draftsOf(other.teamId)).toHaveLength(1);
    expect(await eventsCount()).toBe(2);
    // A replay to either one is still a duplicate.
    expect(await (await deliver({ id: "msg_shared", ts })).json()).toMatchObject({ duplicate: true });
  });

  it("a disconnect between accepting the event and processing it: nothing is drafted", async () => {
    expect((await deliver()).status).toBe(200);
    expect((await disconnectGranola(team.ctx, { granola: () => fake })).ok).toBe(true);
    await flush();
    expect(await draftsOf(team.teamId)).toEqual([]);
    expect(llm.calls).toBe(0);
    expect((await admin.from("intake_connections").select("status").eq("id", connId).single()).data!.status).toBe("disconnected");
  });

  it("a signed webhook-id over 256 characters answers 401", async () => {
    const id = "m".repeat(257);
    const ts = Math.floor(Date.now() / 1000);
    const sig = signWebhook({ id, timestamp: ts, body: body(), secret });
    expect((await deliver({ id, ts, sig })).status).toBe(401);
    expect(await eventsCount()).toBe(0);
  });
});
