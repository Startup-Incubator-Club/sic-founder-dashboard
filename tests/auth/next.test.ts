import { describe, expect, it } from "vitest";
import { safeNext } from "@/lib/auth/next";

describe("safeNext", () => {
  it("accepts only the OAuth consent page with an authorization id", () => {
    expect(safeNext("/oauth/consent?authorization_id=abc_123")).toBe("/oauth/consent?authorization_id=abc_123");
    expect(safeNext("/oauth/consent?authorization_id=" + "a".repeat(128))).not.toBeNull();
  });

  it.each([
    "https://evil.test/oauth/consent?authorization_id=a",
    "//evil.test",
    "/staff",
    "/oauth/consent?authorization_id=a&x=1",
    "/oauth/consent?authorization_id=",
    "/oauth/consent?authorization_id=a b",
    "/oauth/consent?authorization_id=" + "a".repeat(129),
    "/oauth/consent?authorization_id=a\n",
    null,
    undefined,
    "",
  ])("refuses %j", (bad) => {
    expect(safeNext(bad)).toBeNull();
  });
});
