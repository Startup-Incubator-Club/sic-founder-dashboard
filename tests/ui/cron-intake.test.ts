import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/intake/route";
import { adminClient, resetDb } from "../db/helpers";

const SECRET = "test-cron-secret-intake-123";
const admin = adminClient();
const call = (auth?: string) =>
  GET(new Request("http://localhost/api/cron/intake", { headers: auth ? { authorization: auth } : {} }));

beforeEach(async () => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("GITHUB_APP_MODE", "");
  await resetDb();
});

afterEach(() => {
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
  });

  it("answers {} when GitHub is off: Granola and email are gone", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
  });

  it("prunes webhook delivery ids older than 7 days and keeps recent ones", async () => {
    await admin.from("intake_webhook_events").insert([
      { source: "github", event_id: "old", received_at: new Date(Date.now() - 8 * 86_400_000).toISOString() },
      { source: "github", event_id: "new", received_at: new Date().toISOString() },
    ]);
    await call(`Bearer ${SECRET}`);
    const { data } = await admin.from("intake_webhook_events").select("event_id");
    expect(data!.map((r) => r.event_id)).toEqual(["new"]);
  });
});
