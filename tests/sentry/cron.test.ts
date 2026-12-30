import { afterEach, describe, expect, it, vi } from "vitest";

const captureCheckIn = vi.fn<(...args: unknown[]) => string>(() => "check-1");
vi.mock("@sentry/nextjs", () => ({ captureCheckIn: (...args: unknown[]) => captureCheckIn(...args) }));

async function load(env: string) {
  vi.resetModules();
  vi.stubEnv("SENTRY_APP_ENV", env);
  return (await import("@/lib/sentry/cron")).withDailyMonitor;
}

const statuses = () => captureCheckIn.mock.calls.map((c) => (c[0] as { status: string }).status);

afterEach(() => {
  vi.unstubAllEnvs();
  captureCheckIn.mockClear();
});

describe("withDailyMonitor", () => {
  it("checks in around the run, on the schedule in vercel.json", async () => {
    const run = await load("production");
    expect(await run(async () => 7, () => false)).toBe(7);
    expect(statuses()).toEqual(["in_progress", "ok"]);
    expect(captureCheckIn.mock.calls[0][1]).toMatchObject({
      schedule: { type: "crontab", value: "0 6 * * *" },
      timezone: "America/Los_Angeles",
    });
  });

  it("reports a run whose parts failed, or that threw, as an error", async () => {
    const run = await load("production");
    await run(async () => "partial", () => true);
    await expect(run(() => Promise.reject(new Error("boom")), () => false)).rejects.toThrow("boom");
    expect(statuses()).toEqual(["in_progress", "error", "in_progress", "error"]);
  });

  it("only runs the job outside production", async () => {
    for (const env of ["", "development", "preview"]) {
      expect(await (await load(env))(async () => 1, () => true)).toBe(1);
    }
    expect(captureCheckIn).not.toHaveBeenCalled();
  });
});
