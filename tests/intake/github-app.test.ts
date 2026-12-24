import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  INSTALLATION_TOKEN_PERMISSIONS,
  STATE_TTL_MS,
  createAppJwt,
  exchangeOAuthCode,
  makeState,
  mintInstallationToken,
  stateSecretFromEnv,
  verifyState,
  verifyUserHasInstallation,
} from "@/lib/intake/github/app";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const NOW = new Date("2026-12-20T18:00:00Z");
const SECRET = "s".repeat(40);
const PROFILE = "11111111-1111-4111-8111-111111111111";
const TEAM = "22222222-2222-4222-8222-222222222222";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function decode(part: string) {
  return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
}

describe("createAppJwt", () => {
  it("signs RS256 with iat now-60 and exp now+9min", () => {
    const jwt = createAppJwt("123456", PEM, NOW);
    const [h, p, s] = jwt.split(".");
    expect(decode(h)).toEqual({ alg: "RS256", typ: "JWT" });
    const t = NOW.getTime() / 1000;
    expect(decode(p)).toEqual({ iat: t - 60, exp: t + 540, iss: "123456" });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${p}`);
    expect(v.verify(publicKey, Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"))).toBe(true);
  });

  it("accepts a PEM with literal \\n escapes", () => {
    expect(() => createAppJwt("1", PEM.replace(/\n/g, "\\n"), NOW)).not.toThrow();
  });

  it("rejects a strange app id", () => {
    expect(() => createAppJwt('1","admin":"x', PEM, NOW)).toThrow();
  });
});

describe("mintInstallationToken", () => {
  it("posts to the access_tokens endpoint with read-only permissions", async () => {
    const fetch = vi.fn(async () => json({ token: "ghs_x", expires_at: "2026-12-20T19:00:00Z" }, 201));
    const r = await mintInstallationToken(fetch, "jwt", 42);
    expect(r).toEqual({ token: "ghs_x", expiresAt: new Date("2026-12-20T19:00:00Z") });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/app/installations/42/access_tokens");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer jwt");
    const body = JSON.parse(String(init.body));
    expect(body.permissions).toEqual(INSTALLATION_TOKEN_PERMISSIONS);
    expect(body.permissions.contents).toBeUndefined();
  });

  it("rejects a non-numeric installation id before any request", async () => {
    const fetch = vi.fn();
    await expect(mintInstallationToken(fetch, "jwt", "1/../../repos")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("throws on a response without a token", async () => {
    await expect(mintInstallationToken(async () => json({}), "jwt", 1)).rejects.toThrow(/no installation token/);
  });
});

describe("exchangeOAuthCode", () => {
  it("returns the access token", async () => {
    const fetch = vi.fn(async () => json({ access_token: "ghu_abc", token_type: "bearer" }));
    expect(await exchangeOAuthCode(fetch, "cid", "csecret", "code123")).toBe("ghu_abc");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://github.com/login/oauth/access_token");
    expect(JSON.parse(String(init.body))).toEqual({ client_id: "cid", client_secret: "csecret", code: "code123" });
  });

  it("treats GitHub's 200 { error } as a refusal", async () => {
    await expect(
      exchangeOAuthCode(async () => json({ error: "bad_verification_code" }), "c", "s", "x"),
    ).rejects.toThrow(/refused/);
  });

  it("rejects a malformed code without calling GitHub", async () => {
    const fetch = vi.fn();
    await expect(exchangeOAuthCode(fetch, "c", "s", "a b&c")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("verifyUserHasInstallation", () => {
  const inst = (id: number) => ({ id, account: { id: id * 10, login: `acct${id}` } });

  it("finds the installation in the user's list", async () => {
    const fetch = vi.fn(async () => json({ total_count: 2, installations: [inst(1), inst(7)] }));
    expect(await verifyUserHasInstallation(fetch, "ghu", "7")).toEqual({
      installationId: 7,
      accountId: 70,
      accountLogin: "acct7",
    });
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe(
      "https://api.github.com/user/installations?per_page=100&page=1",
    );
  });

  it("returns null when the redirect's installation id is not the user's", async () => {
    expect(await verifyUserHasInstallation(async () => json({ installations: [inst(1)] }), "ghu", 999)).toBeNull();
  });

  it("pages until found", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => inst(i + 1));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ installations: page1 }))
      .mockResolvedValueOnce(json({ installations: [inst(555)] }));
    expect((await verifyUserHasInstallation(fetch, "ghu", 555))?.accountId).toBe(5550);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("throws on 401", async () => {
    await expect(verifyUserHasInstallation(async () => json({}, 401), "bad", 1)).rejects.toMatchObject({
      kind: "unauthorized",
    });
  });
});

describe("install state", () => {
  it("round-trips profile and team", () => {
    const s = makeState(SECRET, PROFILE, TEAM, NOW);
    const v = verifyState(SECRET, s, PROFILE, NOW);
    expect(v).toMatchObject({ profileId: PROFILE, teamId: TEAM });
    expect(v?.expiresAt.getTime()).toBe(NOW.getTime() + STATE_TTL_MS);
  });

  it("is unique per call", () => {
    expect(makeState(SECRET, PROFILE, TEAM, NOW)).not.toBe(makeState(SECRET, PROFILE, TEAM, NOW));
  });

  it("rejects after 10 minutes", () => {
    const s = makeState(SECRET, PROFILE, TEAM, NOW);
    expect(verifyState(SECRET, s, PROFILE, new Date(NOW.getTime() + STATE_TTL_MS - 1))).not.toBeNull();
    expect(verifyState(SECRET, s, PROFILE, new Date(NOW.getTime() + STATE_TTL_MS + 1))).toBeNull();
  });

  it("rejects another session's profile", () => {
    const s = makeState(SECRET, PROFILE, TEAM, NOW);
    expect(verifyState(SECRET, s, "33333333-3333-4333-8333-333333333333", NOW)).toBeNull();
  });

  it("rejects a tampered payload (team swapped)", () => {
    const s = makeState(SECRET, PROFILE, TEAM, NOW);
    const [payload, mac] = s.split(".");
    const data = JSON.parse(Buffer.from(payload, "base64").toString());
    data.t = "44444444-4444-4444-8444-444444444444";
    const forged = Buffer.from(JSON.stringify(data)).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    expect(verifyState(SECRET, `${forged}.${mac}`, PROFILE, NOW)).toBeNull();
  });

  it("rejects a wrong secret, garbage and missing state", () => {
    const s = makeState(SECRET, PROFILE, TEAM, NOW);
    expect(verifyState("t".repeat(40), s, PROFILE, NOW)).toBeNull();
    expect(verifyState(SECRET, "x", PROFILE, NOW)).toBeNull();
    expect(verifyState(SECRET, "a.b.c", PROFILE, NOW)).toBeNull();
    expect(verifyState(SECRET, null, PROFILE, NOW)).toBeNull();
    expect(verifyState(SECRET, `${s.split(".")[0]}.`, PROFILE, NOW)).toBeNull();
  });

  it("compares the MAC with timingSafeEqual", () => {
    const src = readFileSync("src/lib/intake/github/app.ts", "utf8");
    const fn = src.slice(src.indexOf("export function verifyState"));
    expect(fn).toMatch(/timingSafeEqual\(got, want\)/);
  });

  it("refuses short secrets and non-uuid ids", () => {
    expect(() => makeState("short", PROFILE, TEAM, NOW)).toThrow();
    expect(() => makeState(SECRET, "me", TEAM, NOW)).toThrow();
    expect(() => stateSecretFromEnv({})).toThrow();
    expect(stateSecretFromEnv({ GITHUB_APP_STATE_SECRET: SECRET })).toBe(SECRET);
  });
});
