import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = JSON.parse(readFileSync("vercel.json", "utf8"));

describe("vercel.json", () => {
  it("schedules is an object keyed by name, with no legacy crons key", () => {
    expect(typeof config.schedules).toBe("object");
    expect(Array.isArray(config.schedules)).toBe(false);
    expect(config.crons).toBeUndefined();
  });

  it("daily-advisors targets the cron route with GET and a 5-field cron", () => {
    const s = config.schedules["daily-advisors"];
    expect(s.path).toBe("/api/cron/daily");
    expect(s.requestMethod).toBe("GET");
    expect(s.schedule.trim().split(/\s+/)).toHaveLength(5);
    expect(existsSync("src/app/api/cron/daily/route.ts")).toBe(true);
  });
});
