import { describe, expect, it } from "vitest";
import config from "../../next.config";

describe("next.config", () => {
  it("no page can be framed by another site (the OAuth Approve button cannot be clickjacked)", async () => {
    const rules = (await config.headers?.()) ?? [];
    const all = rules.find((r) => r.source === "/:path*");
    expect(all?.headers).toEqual(
      expect.arrayContaining([
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
      ]),
    );
  });
});
