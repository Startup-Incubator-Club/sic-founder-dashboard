import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/agents/llm", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/agents/llm")>();
  return { ...real, llmFromEnv: vi.fn() };
});

import { llmFromEnv } from "@/lib/agents/llm";
import { GET } from "@/app/api/cron/intake/route";
import { setFakeGranola } from "@/lib/intake/granola/fromEnv";
import { adminClient, resetDb } from "../db/helpers";
import { recordingLlm } from "../agents/fakeIntakeLlm";
import {
  EXTRACT_INTERVIEW,
  SORT_INTERVIEW,
  connectTo,
  connectionOf,
  draftsOf,
  interviewNote,
  makeTeam,
  seededFake,
  stubGranolaEnv,
} from "../intake/granolaFixtures";

const SECRET = "test-cron-secret-intake-123";
const admin = adminClient();
const call = (auth?: string) =>
  GET(new Request("http://localhost/api/cron/intake", { headers: auth ? { authorization: auth } : {} }));

beforeEach(async () => {
  stubGranolaEnv();
  vi.stubEnv("CRON_SECRET", SECRET);
  await resetDb();
  vi.mocked(llmFromEnv).mockReturnValue(recordingLlm([SORT_INTERVIEW, EXTRACT_INTERVIEW, SORT_INTERVIEW, EXTRACT_INTERVIEW]));
});

afterEach(() => {
  setFakeGranola(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/cron/intake", { timeout: 60_000 }, () => {
  it("answers 401 without the right secret, and when CRON_SECRET is unset", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect((await call(`Bearer ${SECRET}x`)).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await call("Bearer undefined")).status).toBe(401);
    expect(llmFromEnv).not.toHaveBeenCalled();
  });

  it("does nothing for Granola when GRANOLA_MODE is off", async () => {
    vi.stubEnv("GRANOLA_MODE", "");
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ granola: "off" });
  });

  it("answers 500 when GRANOLA_MODE=fake on a deployed site", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call(`Bearer ${SECRET}`)).status).toBe(500);
  });

  it("sweeps each connected team; one team's failure does not stop the others", async () => {
    const a = await makeTeam("Team A");
    const b = await makeTeam("Team B");
    const fake = seededFake([interviewNote(1)]);
    setFakeGranola(fake);
    await connectTo(a, fake);
    await connectTo(b, fake);
    // Team A's stored key is corrupted: it cannot be decrypted.
    await admin
      .from("intake_secrets")
      .update({ ciphertext: "v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:AAAA" })
      .eq("team_id", a.teamId)
      .eq("purpose", "api_key");

    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.granola).toMatchObject({ teams: 2, failed: 0, swept: 2, drafts: 1, stopped: 1 });
    expect(await draftsOf(a.teamId)).toHaveLength(0);
    expect(await draftsOf(b.teamId)).toHaveLength(1);
    expect((await connectionOf(b.teamId))!.last_sync_at).not.toBeNull();
    // Counts only in the response: no note ids or content.
    expect(JSON.stringify(json)).not.toMatch(/not_|Dana/);
  });

  it("prunes webhook delivery ids older than 7 days and keeps recent ones", async () => {
    vi.stubEnv("GRANOLA_MODE", "");
    await admin.from("intake_webhook_events").insert([
      { source: "granola", event_id: "old", received_at: new Date(Date.now() - 8 * 86_400_000).toISOString() },
      { source: "granola", event_id: "new", received_at: new Date().toISOString() },
    ]);
    await call(`Bearer ${SECRET}`);
    const { data } = await admin.from("intake_webhook_events").select("event_id");
    expect(data!.map((r) => r.event_id)).toEqual(["new"]);
  });
});
