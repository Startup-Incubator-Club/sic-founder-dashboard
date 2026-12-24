import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCohort } from "../../scripts/seed";
import { pacificToday } from "@/lib/dates";
import { adminClient, createTestUser } from "../db/helpers";

vi.mock("@/lib/agents/runner", () => ({ runAdvisors: vi.fn(async () => ({ created: 0, discarded: 0, skipped: null })) }));
vi.mock("@/lib/agents/shadow", () => ({ runShadow: vi.fn(async () => undefined) }));
// The real sync, wrapped so one test can make it fail.
vi.mock("@/lib/signals/sync", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/signals/sync")>();
  return { ...real, syncAllTeams: vi.fn(real.syncAllTeams) };
});

import { runAdvisors } from "@/lib/agents/runner";
import { runShadow } from "@/lib/agents/shadow";
import { GET } from "@/app/api/cron/daily/route";
import { syncAllTeams } from "@/lib/signals/sync";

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

describe("cron route: meeting signals and digest", () => {
  const admin = adminClient();
  const ok = () => call(`Bearer ${SECRET}`);
  const nudgesOf = async (team: string) =>
    (await admin.from("nudges").select("*").eq("team_id", team)).data ?? [];
  const activeOf = async (team: string, trigger: string) =>
    (await nudgesOf(team)).filter((n) => n.trigger === trigger && n.state !== "resolved");
  const fakeSends = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("[email:fake]"));

  beforeEach(() => {
    vi.stubEnv("EMAIL_MODE", "");
  });

  it("cron syncs nudges for every team", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const res = await ok();
    expect(res.status).toBe(200);
    expect(await activeOf(teams.stalled, "stalled")).toHaveLength(1);
    expect((await activeOf(teams.stalled, "stalled"))[0].state).toBe("open");
    expect(await activeOf(teams.strong, "checklist_complete")).toHaveLength(1);
    const body = await res.json();
    expect(body.signals.opened).toBeGreaterThanOrEqual(2);
    expect(body.signals.failed).toBe(0);
    // Facts are the computed numbers.
    expect((await activeOf(teams.strong, "checklist_complete"))[0].facts).toMatchObject({ tier: 2, met: 3, total: 3 });
  });

  it("cron is idempotent for nudges", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await ok();
    const second = await (await ok()).json();
    expect(second.signals.opened).toBe(0);
    const { data } = await admin.from("nudges").select("team_id, trigger").neq("state", "resolved");
    const keys = (data ?? []).map((n) => `${n.team_id}:${n.trigger}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("cron auto-resolves a cleared nudge", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await ok();
    const [before] = await activeOf(teams.stalled, "stalled");
    expect(before).toBeDefined();
    await admin.from("interviews").insert({
      team_id: teams.stalled,
      held_on: pacificToday(),
      person: "Fresh (fake)",
      notes: "n",
    });
    const body = await (await ok()).json();
    expect(body.signals.resolved).toBeGreaterThanOrEqual(1);
    const row = (await nudgesOf(teams.stalled)).find((n) => n.id === before.id)!;
    expect(row).toMatchObject({ state: "resolved", resolved_reason: "condition_cleared" });
    expect(await activeOf(teams.stalled, "stalled")).toEqual([]);
  });

  it("cron runs signals and the digest even when the LLM is not configured", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("LLM_MODE", "");
    vi.stubEnv("EMAIL_MODE", "real");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "SIC <no-reply@example.com>");
    vi.stubEnv("SITE_URL", "https://sic.example");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const realFetch = globalThis.fetch;
    const urlOf = (input: unknown) => (input instanceof Request ? input.url : String(input));
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        urlOf(input).startsWith("https://api.resend.com/")
          ? Promise.resolve(new Response("{}", { status: 200 }))
          : realFetch(input, init),
      );
    const res = await ok();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toMatch(/LLM is not configured/);
    expect(advisors).not.toHaveBeenCalled();
    expect(shadow).not.toHaveBeenCalled();
    expect(await activeOf(teams.stalled, "stalled")).toHaveLength(1);
    const resend = fetchSpy.mock.calls.filter((c) => urlOf(c[0]).startsWith("https://api.resend.com/"));
    expect(resend.length).toBeGreaterThanOrEqual(1);
    expect(body.digest).toMatchObject({ sent: resend.length });
    expect((await admin.from("nudge_digests").select("sent_on")).data).toEqual([{ sent_on: pacificToday() }]);
  });

  it("a signals failure does not stop advisors", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(syncAllTeams).mockRejectedValueOnce(new Error("signals boom"));
    const res = await ok();
    expect(res.status).toBe(200);
    expect(advisors).toHaveBeenCalledTimes(Object.keys(teams).length);
    expect(err.mock.calls.flat().join(" ")).toContain("signals boom");
    const body = await res.json();
    expect(body).toMatchObject({ teams: Object.keys(teams).length, failed: 0 });
    expect(body.signals).toHaveProperty("error");
    expect((await admin.from("nudges").select("id")).data).toEqual([]);
  });

  it("unauthorized calls do not touch nudges", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect((await admin.from("nudges").select("id")).data).toEqual([]);
    expect((await admin.from("nudge_digests").select("sent_on")).data).toEqual([]);
  });

  it("digest goes once per Pacific day", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const first = await (await ok()).json();
    const staff = (await admin.from("profiles").select("id").eq("role", "staff")).data ?? [];
    expect(first.digest).toEqual({ sent: staff.length, recipients: staff.length, failed: 0 });
    const second = await (await ok()).json();
    expect(second.digest).toEqual({ skipped: "already_sent" });
    expect(fakeSends(log)).toHaveLength(staff.length);
  });

  it("the cron JSON reports a digest send that failed", async () => {
    vi.stubEnv("EMAIL_MODE", "real");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "SIC <no-reply@example.com>");
    vi.stubEnv("SITE_URL", "https://sic.example");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The seed has one staff profile; add a second so one of two sends can fail.
    const extra = await createTestUser("staff", { name: "Zz Second Staff" });
    const staff = (await admin.from("profiles").select("id").eq("role", "staff")).data ?? [];
    expect(staff.length).toBeGreaterThanOrEqual(2);
    const realFetch = globalThis.fetch;
    const urlOf = (input: unknown) => (input instanceof Request ? input.url : String(input));
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      urlOf(input).startsWith("https://api.resend.com/")
        ? Promise.resolve(new Response("{}", { status: n++ === 0 ? 500 : 200 }))
        : realFetch(input, init),
    );
    try {
      const body = await (await ok()).json();
      expect(body.digest).toEqual({ sent: staff.length - 1, recipients: staff.length, failed: 1 });
    } finally {
      await admin.from("profiles").update({ role: "reviewer" }).eq("id", extra.id);
    }
  });

  it("digest is skipped when nothing is open", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await ok();
    await admin.from("nudge_digests").delete().gte("sent_on", "1900-01-01");
    const ack = await admin.from("nudges").update({ state: "acknowledged" }).eq("state", "open");
    expect(ack.error).toBeNull();
    log.mockClear();
    const body = await (await ok()).json();
    expect(body.digest).toEqual({ skipped: "none_open" });
    expect(fakeSends(log)).toEqual([]);
    expect((await admin.from("nudge_digests").select("sent_on")).data).toEqual([]);
  });
});
