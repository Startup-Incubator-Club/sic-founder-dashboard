/**
 * GitHub App identity: the App JWT, installation tokens, the user OAuth exchange during
 * install, and the signed `state` that ties an install to the founder's session.
 *
 * Nothing here is stored. Installation tokens last an hour and are minted per run; the user
 * token from the OAuth exchange is used once, to check `GET /user/installations`, and dropped.
 * The `installation_id` on the setup redirect is untrusted: the callback keeps it only if
 * `verifyUserHasInstallation` finds it in the signed-in GitHub user's own list.
 */
import { createHmac, createSign, randomBytes, timingSafeEqual } from "node:crypto";
import {
  GITHUB_API,
  GITHUB_JSON_HEADERS,
  GITHUB_WEB,
  GithubError,
  assertAllowedGithubUrl,
  githubErrorFrom,
  githubFetch,
  type FetchLike,
} from "./client";

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function fromB64url(s: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

// ---------------------------------------------------------------------------
// App JWT
// ---------------------------------------------------------------------------

/**
 * RS256 JWT that authenticates as the App. `iat` is backdated 60 s for clock drift and `exp`
 * is 9 minutes ahead (GitHub's ceiling is 10). `appId` may be the numeric App ID or the
 * client ID; GitHub accepts either as `iss`.
 */
export function createAppJwt(appId: string, privateKeyPem: string, now: Date = new Date()): string {
  if (!/^[A-Za-z0-9.]+$/.test(appId)) throw new Error("invalid GitHub App id");
  const t = Math.floor(now.getTime() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat: t - 60, exp: t + 9 * 60, iss: appId }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  signer.end();
  // Vercel env vars often hold the PEM with literal "\n"; accept both.
  const pem = privateKeyPem.includes("\\n") ? privateKeyPem.replace(/\\n/g, "\n") : privateKeyPem;
  return `${header}.${payload}.${b64url(signer.sign(pem))}`;
}

/** The only permissions an installation token is ever asked for: read-only, no Contents. */
export const INSTALLATION_TOKEN_PERMISSIONS = {
  metadata: "read",
  pull_requests: "read",
  issues: "read",
  deployments: "read",
} as const;

function checkId(id: number | string, what: string): string {
  const s = String(id);
  if (!/^[1-9]\d{0,19}$/.test(s)) throw new Error(`invalid ${what}`);
  return s;
}

/**
 * Mint a one-hour installation token, narrowed to the read-only permissions above.
 * Hold it in memory for the run; never write it anywhere.
 */
export async function mintInstallationToken(
  fetch: FetchLike,
  jwt: string,
  installationId: number | string,
): Promise<{ token: string; expiresAt: Date }> {
  const id = checkId(installationId, "installation id");
  const url = assertAllowedGithubUrl(`${GITHUB_API}/app/installations/${id}/access_tokens`, "POST").toString();
  const res = await githubFetch(fetch, url, {
    method: "POST",
    headers: { ...GITHUB_JSON_HEADERS, Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: JSON.stringify({ permissions: INSTALLATION_TOKEN_PERMISSIONS }),
    redirect: "error",
  });
  if (!res.ok) throw githubErrorFrom(res);
  const body = (await res.json().catch(() => null)) as { token?: unknown; expires_at?: unknown } | null;
  const expires = typeof body?.expires_at === "string" ? Date.parse(body.expires_at) : NaN;
  if (typeof body?.token !== "string" || !body.token || !Number.isFinite(expires)) {
    throw new GithubError("bad_response", res.status, "GitHub returned no installation token");
  }
  return { token: body.token, expiresAt: new Date(expires) };
}

// ---------------------------------------------------------------------------
// User authorization during install
// ---------------------------------------------------------------------------

/**
 * Exchange the `code` from the install callback for a user access token. The token is used
 * once, for `verifyUserHasInstallation`, and never stored.
 */
export async function exchangeOAuthCode(
  fetch: FetchLike,
  clientId: string,
  clientSecret: string,
  code: string,
): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(code)) throw new Error("invalid OAuth code");
  const url = assertAllowedGithubUrl(`${GITHUB_WEB}/login/oauth/access_token`, "POST").toString();
  const res = await githubFetch(fetch, url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": GITHUB_JSON_HEADERS["User-Agent"] },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    redirect: "error",
  });
  if (!res.ok) throw githubErrorFrom(res);
  // GitHub answers 200 with { error } for a bad or used code.
  const body = (await res.json().catch(() => null)) as { access_token?: unknown } | null;
  if (typeof body?.access_token !== "string" || !body.access_token) {
    throw new GithubError("unauthorized", res.status, "GitHub refused the OAuth code");
  }
  return body.access_token;
}

export type VerifiedInstallation = { installationId: number; accountId: number; accountLogin: string };

/**
 * Is `installationId` one the signed-in GitHub user can access? Pages through
 * `GET /user/installations` (100 per page, at most 10 pages). Returns the installation's
 * account, or null when it is not in the user's list: the caller then writes nothing.
 */
export async function verifyUserHasInstallation(
  fetch: FetchLike,
  userToken: string,
  installationId: number | string,
): Promise<VerifiedInstallation | null> {
  const want = Number(checkId(installationId, "installation id"));
  for (let page = 1; page <= 10; page++) {
    const url = assertAllowedGithubUrl(
      `${GITHUB_API}/user/installations?per_page=100&page=${page}`,
    ).toString();
    const res = await githubFetch(fetch, url, {
      method: "GET",
      headers: { ...GITHUB_JSON_HEADERS, Authorization: `Bearer ${userToken}` },
      redirect: "error",
    });
    if (!res.ok) throw githubErrorFrom(res);
    const body = (await res.json().catch(() => null)) as { installations?: unknown } | null;
    const list = Array.isArray(body?.installations) ? body.installations : [];
    for (const it of list as { id?: unknown; account?: { id?: unknown; login?: unknown } | null }[]) {
      if (it?.id === want && typeof it.account?.id === "number" && typeof it.account.login === "string") {
        return { installationId: want, accountId: it.account.id, accountLogin: it.account.login };
      }
    }
    if (list.length < 100) break;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Signed install state
// ---------------------------------------------------------------------------

/** How long an install link stays valid. */
export const STATE_TTL_MS = 10 * 60 * 1000;
/** Env var holding the HMAC key for `state`. Not yet in the design doc's env table (to add). */
export const STATE_SECRET_ENV = "GITHUB_APP_STATE_SECRET";

/** Reads the state secret; throws when unset or shorter than 32 characters. */
export function stateSecretFromEnv(env: Record<string, string | undefined> = process.env): string {
  const s = env[STATE_SECRET_ENV];
  if (!s || s.length < 32) throw new Error(`${STATE_SECRET_ENV} must be set (32+ characters)`);
  return s;
}

export type InstallState = { profileId: string; teamId: string; expiresAt: Date; nonce: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stateMac(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(`github-install-state.${payload}`).digest();
}

/**
 * `state` for the install URL: base64url JSON {p, t, e, n} plus an HMAC-SHA256 over it.
 * Binds the founder's profile id and team id, and expires after 10 minutes. The nonce is
 * returned in the payload so a caller can make a state single-use if it wants.
 */
export function makeState(
  secret: string,
  profileId: string,
  teamId: string,
  now: Date = new Date(),
): string {
  if (!secret || secret.length < 32) throw new Error("state secret too short");
  if (!UUID.test(profileId) || !UUID.test(teamId)) throw new Error("state ids must be uuids");
  const payload = b64url(
    JSON.stringify({
      p: profileId.toLowerCase(),
      t: teamId.toLowerCase(),
      e: now.getTime() + STATE_TTL_MS,
      n: b64url(randomBytes(16)),
    }),
  );
  return `${payload}.${b64url(stateMac(secret, payload))}`;
}

/**
 * Checks `state` from the callback. Returns the payload only if the MAC matches (constant
 * time), it has not expired, and it was made for `expectedProfileId` (the profile in the
 * current session). The caller must still check, through RLS, that this profile belongs to
 * the returned team.
 */
export function verifyState(
  secret: string,
  state: string | null | undefined,
  expectedProfileId: string,
  now: Date = new Date(),
): InstallState | null {
  if (!secret || typeof state !== "string" || state.length > 512) return null;
  const parts = state.split(".");
  if (parts.length !== 2) return null;
  const [payload, mac] = parts;
  const got = fromB64url(mac);
  const want = stateMac(secret, payload);
  if (!got || got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let data: { p?: unknown; t?: unknown; e?: unknown; n?: unknown };
  try {
    data = JSON.parse((fromB64url(payload) ?? Buffer.alloc(0)).toString("utf8"));
  } catch {
    return null;
  }
  if (
    typeof data.p !== "string" ||
    typeof data.t !== "string" ||
    typeof data.e !== "number" ||
    typeof data.n !== "string" ||
    !UUID.test(data.p) ||
    !UUID.test(data.t)
  ) {
    return null;
  }
  if (now.getTime() > data.e) return null;
  if (data.p !== expectedProfileId.toLowerCase()) return null;
  return { profileId: data.p, teamId: data.t, expiresAt: new Date(data.e), nonce: data.n };
}

// ---------------------------------------------------------------------------
// Uninstall on disconnect
// ---------------------------------------------------------------------------

/**
 * Uninstall the App from the founder's account (`DELETE /app/installations/{id}`, App JWT),
 * so disconnecting in the hub also revokes at GitHub (D7). A 404 means it is already gone
 * and counts as done. Any other failure throws; the caller tells the founder to uninstall it
 * at github.com/settings/installations.
 */
export async function deleteInstallation(
  fetch: FetchLike,
  jwt: string,
  installationId: number | string,
): Promise<void> {
  const id = checkId(installationId, "installation id");
  const url = assertAllowedGithubUrl(`${GITHUB_API}/app/installations/${id}`, "DELETE").toString();
  const res = await githubFetch(fetch, url, {
    method: "DELETE",
    headers: { ...GITHUB_JSON_HEADERS, Authorization: `Bearer ${jwt}` },
    redirect: "error",
  });
  if (res.status === 404 || res.status === 204 || res.ok) return;
  throw githubErrorFrom(res);
}
