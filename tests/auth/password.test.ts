import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openedByLink, passwordProblem } from "@/lib/auth/password";

const sha1 = (s: string) => createHash("sha1").update(s).digest("hex").toUpperCase();
const fetchMock = vi.fn();
const answer = (body: string, status = 200) => fetchMock.mockResolvedValue(new Response(body, { status }));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  answer(`${"0".repeat(35)}:3\r\n`);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe("passwordProblem", () => {
  it("accepts a long password that isn't in a leak", async () => {
    expect(await passwordProblem("maple stapler orbit", "dana@x.test")).toBeNull();
  });

  it("wants at least 12 characters, and no more than the 72 bytes bcrypt reads", async () => {
    expect(await passwordProblem("elevenchars", "dana@x.test")).toMatch(/at least 12/);
    expect(await passwordProblem("é".repeat(37), "dana@x.test")).toMatch(/too long/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses one built around the person's email name", async () => {
    expect(await passwordProblem("Dana.Reyes2027!!", "dana.reyes@x.test")).toMatch(/email/);
    // Too short a name to mean anything: "al" is inside plenty of good passwords.
    expect(await passwordProblem("maple stapler alto", "al@x.test")).toBeNull();
  });

  it("refuses a leaked password, sending only the first 5 characters of its hash", async () => {
    const hash = sha1("password12345");
    answer(`${"A".repeat(35)}:1\r\n${hash.slice(5)}:9001\r\n`);
    expect(await passwordProblem("password12345", "dana@x.test")).toMatch(/leak/);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(JSON.stringify(init)).not.toContain(hash.slice(5));
    expect(JSON.stringify(init)).not.toContain("dana");
  });

  it("ignores the padding rows, which have a count of 0", async () => {
    answer(`${sha1("maple stapler orbit").slice(5)}:0\r\n`);
    expect(await passwordProblem("maple stapler orbit", "dana@x.test")).toBeNull();
  });

  it("still lets people in when the leak list can't be reached", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchMock.mockRejectedValue(new Error("down"));
    expect(await passwordProblem("maple stapler orbit", "dana@x.test")).toBeNull();
    answer("busy", 503);
    expect(await passwordProblem("maple stapler orbit", "dana@x.test")).toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/maple|dana/);
  });
});

describe("openedByLink", () => {
  const now = Date.parse("2027-01-02T12:00:00Z");
  const ago = (minutes: number) => now / 1000 - minutes * 60;
  it("is true for an hour after an emailed link signed them in", () => {
    expect(openedByLink({ amr: [{ method: "otp", timestamp: ago(59) }] }, now)).toBe(true);
    expect(openedByLink({ amr: [{ method: "otp", timestamp: ago(61) }] }, now)).toBe(false);
  });
  it("is false for a password sign-in, a connected app, or nothing readable", () => {
    expect(openedByLink({ amr: [{ method: "password", timestamp: ago(1) }] }, now)).toBe(false);
    expect(openedByLink({ amr: [{ method: "oauth_provider/authorization_code", timestamp: ago(1) }] }, now)).toBe(false);
    expect(openedByLink({ amr: ["otp"] }, now)).toBe(false);
    expect(openedByLink(undefined, now)).toBe(false);
  });
});
