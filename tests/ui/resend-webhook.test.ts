import { createHmac, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pending: (() => Promise<void>)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => Promise<void>) => pending.push(fn) }));
vi.mock("@/lib/agents/llm", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/agents/llm")>();
  return { ...real, llmFromEnv: vi.fn() };
});

import { llmFromEnv } from "@/lib/agents/llm";
import { POST } from "@/app/api/webhooks/resend/route";
import { EMAIL_CONSENT_VERSION } from "@/lib/intake/email/consent";
import { ResendInboundError } from "@/lib/intake/email/client";
import { FakeResendInboundClient, fakeReceivedEmail } from "@/lib/intake/email/fake";
import { createInboundAddress } from "@/lib/intake/email/forwarding";
import { setFakeResendInbound } from "@/lib/intake/email/fromEnv";
import { adminClient, resetDb } from "../db/helpers";
import { recordingLlm, type RecordingLlm } from "../agents/fakeIntakeLlm";
import { draftsOf, makeTeam, runsOf, type TeamSetup } from "../intake/granolaFixtures";

/** POST /api/webhooks/resend: Svix signature, replay, event type, mode, unknown address. Fakes only. */

const DOMAIN = "in.sic.example";
const KEY = randomBytes(24);
const SECRET = "whsec_" + KEY.toString("base64");
const CUSTOMER_TEXT = "Hi, we spend about four hours every Sunday rebuilding the shift schedule by hand. Dana";
const EXTRACT = {
  drafts: [
    {
      kind: "interview",
      fields: { held_on: null, person: "Dana", notes: "Rebuilds the schedule by hand.", assumption: null },
      quotes: ["we spend about four hours every Sunday rebuilding the shift schedule by hand"],
    },
  ],
};

const admin = adminClient();
let team: TeamSetup;
let address: string;
let resend: FakeResendInboundClient;
let llm: RecordingLlm;

const payload = (over: Record<string, unknown> = {}, data: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "email.received",
    created_at: "2026-12-20T18:00:00.000Z",
    data: { email_id: "email-0001", from: "Dana <dana@clinic.example>", to: ["founder@gmail.com"], received_for: [address], subject: "Fwd: call", ...data },
    ...over,
  });

function deliver(opts: { id?: string; raw?: string; ts?: number; sig?: string; headers?: Record<string, string> } = {}) {
  const raw = opts.raw ?? payload();
  const id = opts.id ?? "msg_0001";
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const sig = opts.sig ?? "v1," + createHmac("sha256", KEY).update(`${id}.${ts}.${raw}`).digest("base64");
  const headers = opts.headers ?? { "svix-id": id, "svix-timestamp": ts, "svix-signature": sig, "content-type": "application/json" };
  return POST(new Request("https://hub.example.test/api/webhooks/resend", { method: "POST", headers, body: raw }));
}

async function flush() {
  while (pending.length) await pending.shift()!();
}

const eventsCount = async () =>
  (await admin.from("intake_webhook_events").select("*", { count: "exact", head: true }).eq("source", "email")).count;

beforeEach(async () => {
  pending.length = 0;
  vi.stubEnv("INBOUND_EMAIL_MODE", "fake");
  vi.stubEnv("INBOUND_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("RESEND_INBOUND_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("VERCEL", "");
  await resetDb();
  team = await makeTeam("Webhook Team");
  const r = await createInboundAddress(team.ctx, { consentVersion: EMAIL_CONSENT_VERSION });
  if (!r.ok) throw new Error(r.code);
  address = r.address;
  resend = new FakeResendInboundClient([
    fakeReceivedEmail({ id: "email-0001", to: ["founder@gmail.com"], receivedFor: [address], subject: "Fwd: call", text: CUSTOMER_TEXT }),
  ]);
  setFakeResendInbound(resend);
  llm = recordingLlm([{ relevance: "relevant", kinds: ["interview"] }, EXTRACT]);
  vi.mocked(llmFromEnv).mockReturnValue(llm);
});

afterEach(() => {
  setFakeResendInbound(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/webhooks/resend", { timeout: 60_000 }, () => {
  it("a valid delivery answers 200 at once and drafts after the response", async () => {
    const res = await deliver();
    expect(res.status).toBe(200);
    expect(resend.calls).toHaveLength(0);
    await flush();
    expect(resend.calls).toEqual(["email-0001"]);
    const drafts = await draftsOf(team.teamId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ source: "email", source_item_id: "email-0001", kind: "interview" });
  });

  it("a bad signature answers 401 with no body, stores nothing and schedules nothing", async () => {
    const res = await deliver({ sig: "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    expect(pending).toHaveLength(0);
    expect(await eventsCount()).toBe(0);
  });

  it("a body changed after signing answers 401", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = "v1," + createHmac("sha256", KEY).update(`msg_x.${ts}.${payload()}`).digest("base64");
    expect((await deliver({ id: "msg_x", ts, sig, raw: payload({}, { email_id: "email-0002" }) })).status).toBe(401);
  });

  it("an expired timestamp answers 401 even with a valid signature", async () => {
    expect((await deliver({ ts: Math.floor(Date.now() / 1000) - 10 * 60 })).status).toBe(401);
    expect(pending).toHaveLength(0);
  });

  it("missing headers or an unset secret answer 401", async () => {
    expect((await deliver({ headers: { "content-type": "application/json" } })).status).toBe(401);
    vi.stubEnv("RESEND_INBOUND_WEBHOOK_SECRET", "");
    expect((await deliver()).status).toBe(401);
  });

  it("a replay of the same svix-id is acknowledged and processed once", async () => {
    expect((await deliver()).status).toBe(200);
    const again = await deliver();
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true });
    await flush();
    expect(resend.calls).toHaveLength(1);
    expect(await draftsOf(team.teamId)).toHaveLength(1);
    expect(await eventsCount()).toBe(1);
  });

  it("a failed processing releases the svix-id, so a replay of the same delivery is processed", async () => {
    vi.spyOn(resend, "getReceivedEmail").mockRejectedValueOnce(new ResendInboundError("timeout", 0, "timed out"));
    expect((await deliver()).status).toBe(200);
    await flush();
    expect(await eventsCount()).toBe(0);
    expect((await runsOf(team.teamId)).some((r) => r.error_code === "resend_timeout")).toBe(true);
    expect(await (await deliver()).json()).toEqual({ ok: true });
    await flush();
    expect(await draftsOf(team.teamId)).toHaveLength(1);
    expect(await eventsCount()).toBe(1);
  });

  it("another event type is acknowledged and ignored", async () => {
    const res = await deliver({ raw: payload({ type: "email.delivered" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ignored: true });
    expect(pending).toHaveLength(0);
  });

  it("INBOUND_EMAIL_MODE off answers 404 before reading anything", async () => {
    vi.stubEnv("INBOUND_EMAIL_MODE", "");
    expect((await deliver()).status).toBe(404);
    expect(await eventsCount()).toBe(0);
  });

  it("fake mode on Vercel answers 404", async () => {
    vi.stubEnv("VERCEL", "1");
    expect((await deliver()).status).toBe(404);
  });

  it("an unknown address answers 200 and is dropped: no fetch, no model call, no log line", async () => {
    const res = await deliver({ raw: payload({}, { received_for: [`t-${"a".repeat(32)}@${DOMAIN}`] }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    await flush();
    expect(resend.calls).toHaveLength(0);
    expect(llm.calls).toBe(0);
    expect((await runsOf(team.teamId)).filter((r) => r.items_read > 0)).toHaveLength(0);
  });

  it("an oversized body answers 413", async () => {
    const raw = payload({ padding: "x".repeat(300 * 1024) });
    expect((await deliver({ raw })).status).toBe(413);
  });

  it("a chunked body with no Content-Length is cut off at 256 KB and answers 413", async () => {
    let sent = 0;
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        // Endless unless the route stops reading: proves the cap, not the end of the stream, stops it.
        sent += 1;
        if (sent > 64) c.close();
        else c.enqueue(chunk);
      },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const req = new Request("https://hub.example.test/api/webhooks/resend", {
      method: "POST",
      headers: { "svix-id": "msg_big", "svix-timestamp": ts, "svix-signature": "v1,AAAA", "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    expect((await POST(req)).status).toBe(413);
    expect(sent).toBeLessThanOrEqual(6);
    expect(await eventsCount()).toBe(0);
  });

  it("a chunked body under the cap is read whole and verified", async () => {
    const raw = payload();
    const ts = Math.floor(Date.now() / 1000);
    const sig = "v1," + createHmac("sha256", KEY).update(`msg_chunked.${ts}.${raw}`).digest("base64");
    const bytes = new TextEncoder().encode(raw);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 10));
        c.enqueue(bytes.slice(10));
        c.close();
      },
    });
    const req = new Request("https://hub.example.test/api/webhooks/resend", {
      method: "POST",
      headers: { "svix-id": "msg_chunked", "svix-timestamp": String(ts), "svix-signature": sig },
      body,
      duplex: "half",
    } as RequestInit);
    expect((await POST(req)).status).toBe(200);
  });

  it("never logs the body, the address or the secret", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    llm = recordingLlm([{ throw: "api" }]);
    vi.mocked(llmFromEnv).mockReturnValue(llm);
    await deliver();
    await deliver({ id: "msg_bad", sig: "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
    await flush();
    const all = JSON.stringify([...err.mock.calls, ...log.mock.calls, ...warn.mock.calls]);
    expect(all).not.toContain("Sunday");
    expect(all).not.toContain(address);
    expect(all).not.toContain("dana@clinic.example");
    expect(all).not.toContain(SECRET);
  });
});
