import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/health/route";

describe("health route", () => {
  it("returns ok true", async () => {
    const res = GET();
    expect(await res.json()).toEqual({ ok: true });
  });
});
