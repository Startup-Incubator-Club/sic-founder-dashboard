import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCohort } from "../../scripts/seed";
import { adminClient } from "../db/helpers";

vi.mock("@/lib/agents/runner", () => ({ runAdvisors: vi.fn(async () => ({ created: 0, discarded: 0, skipped: null })) }));
vi.mock("@/lib/agents/shadow", () => ({ runShadow: vi.fn(async () => undefined) }));

import { runAdvisors } from "@/lib/agents/runner";
import { runShadow } from "@/lib/agents/shadow";
import { GET } from "@/app/api/cron/daily/route";

const advisors = vi.mocked(runAdvisors);
const shadow = vi.mocked(runShadow);
const SECRET = "test-cron-secret-123456";

const call = (auth?: string) =>
  GET(new Request("http://localhost/api/cron/daily", { headers: auth ? { authorization: auth } : {} }));

let teams: Record<string, string>;

beforeEach(async () => {
  vi.stubEnv("CRON_SECRET", SECRET);
  advisors.mockClear();
  shadow.mockClear();
  ({ teams } = await seedCohort());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("cron route", () => {
  it("cron route returns 401 without the secret", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect((await call(`Bearer ${SECRET}x`)).status).toBe(401);
    expect(advisors).not.toHaveBeenCalled();
    expect(shadow).not.toHaveBeenCalled();
  });

  it("cron route returns 401 when CRON_SECRET is unset", async () => {
    for (const v of ["", undefined]) {
      if (v === undefined) delete process.env.CRON_SECRET;
      else vi.stubEnv("CRON_SECRET", v);
      expect((await call("Bearer ")).status).toBe(401);
      expect((await call("Bearer undefined")).status).toBe(401);
    }
    expect(advisors).not.toHaveBeenCalled();
  });

  it("cron route answers 500 (not a crash) when deployed without LLM_MODE=real", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("LLM_MODE", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    expect(advisors).not.toHaveBeenCalled();
  });

  it("cron route runs once per team with the secret", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    const n = Object.keys(teams).length;
    expect(advisors).toHaveBeenCalledTimes(n);
    expect(new Set(advisors.mock.calls.map((c) => c[0]))).toEqual(new Set(Object.values(teams)));
    expect(advisors.mock.calls.every((c) => c[1] === "daily")).toBe(true);
    expect(await res.json()).toMatchObject({ teams: n, failed: 0 });
  });

  it("cron route counts failures and logs them without throwing", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    advisors.mockRejectedValueOnce(new Error("boom"));
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ failed: 1 });
    expect(err.mock.calls.flat().join(" ")).toContain("boom");
  });

  it("cron route retries missing shadow verdicts but not decided or verdicted submissions", async () => {
    const admin = adminClient();
    const teamId = Object.values(teams)[0];
    const sub = async (tier: number) =>
      (await admin.from("gate_submissions").insert({ team_id: teamId, tier, snapshot: {} }).select("id").single())
        .data!.id as string;
    const missing = await sub(2);
    const verdicted = await sub(3);
    const decided = await sub(4);
    const tier5 = await sub(5);
    await admin.from("shadow_verdicts").insert({ submission_id: verdicted, verdict: "pass", reasons: "r", model: "m" });
    await admin.from("gate_decisions").insert({ submission_id: decided, result: "sprint_again" });

    const res = await call(`Bearer ${SECRET}`);
    const ids = shadow.mock.calls.map((c) => c[0]);
    expect(ids).toContain(missing);
    expect(ids).not.toContain(verdicted);
    expect(ids).not.toContain(decided);
    expect(ids).not.toContain(tier5);
    expect((await res.json()).shadows).toBe(ids.length);
  });
});
