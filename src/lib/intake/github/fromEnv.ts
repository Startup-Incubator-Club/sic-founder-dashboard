/**
 * The GitHub App's identity and clients, chosen by GITHUB_APP_MODE (design doc, "Env vars"):
 * `real` calls api.github.com through the path-guarded client, `fake` uses one in-memory fake
 * per server process (never on Vercel: sourceMode throws there), and `off` (unset or anything
 * else) throws. Callers check the mode first.
 *
 * Nothing here stores a token. Installation tokens are minted per call of `clientFor` and live
 * only in the returned client.
 */
import { createAppJwt, mintInstallationToken, stateSecretFromEnv } from "./app";
import { RealGithubClient, type FetchLike, type GithubClient, type GithubRepo } from "./client";
import { FakeGithubClient, type FakeRepoData } from "./fake";
import { sourceMode, type SourceMode } from "../mode";

export type GithubDeps = {
  /** For the OAuth code exchange, GET /user/installations and DELETE /app/installations/{id}. */
  fetch: FetchLike;
  /** A fresh App JWT (9 minutes). */
  appJwt(): string;
  /** A client for one installation, with a freshly minted one-hour token. */
  clientFor(installationId: number): Promise<GithubClient>;
};

export type GithubConfig = {
  slug: string;
  clientId: string;
  clientSecret: string;
  stateSecret: string;
  webhookSecret: string | null;
};

/** off | fake | real, or "bad" for fake on Vercel. Never throws. */
export function githubMode(env: NodeJS.ProcessEnv = process.env): SourceMode | "bad" {
  try {
    return sourceMode("GITHUB_APP_MODE", env);
  } catch {
    return "bad";
  }
}

/** Fake mode only: a fixed local secret, so `GITHUB_APP_MODE=fake` works with no other setup. Never on Vercel. */
const FAKE_STATE_SECRET = "local-fake-github-state-secret-not-for-production";

const SLUG = /^[a-z0-9][a-z0-9-]{0,98}$/;

/**
 * The App's non-key settings. Throws (naming the variable, never its value) when real mode is
 * missing any of them. The webhook secret is checked by the webhook route itself.
 */
export function githubConfig(env: NodeJS.ProcessEnv = process.env): GithubConfig {
  const mode = githubMode(env);
  if (mode === "off" || mode === "bad") throw new Error("GitHub is not switched on (GITHUB_APP_MODE)");
  const webhookSecret = env.GITHUB_APP_WEBHOOK_SECRET?.trim() || null;
  if (mode === "fake") {
    return {
      slug: "sic-founder-hub-fake",
      clientId: "fake-client-id",
      clientSecret: "fake-client-secret",
      stateSecret: env.GITHUB_APP_STATE_SECRET && env.GITHUB_APP_STATE_SECRET.length >= 32 ? env.GITHUB_APP_STATE_SECRET : FAKE_STATE_SECRET,
      webhookSecret,
    };
  }
  for (const name of ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY"]) {
    if (!env[name]?.trim()) throw new Error(`${name} must be set when GITHUB_APP_MODE=real`);
  }
  const slug = env.GITHUB_APP_SLUG!.trim();
  if (!SLUG.test(slug)) throw new Error("GITHUB_APP_SLUG is not a valid App slug");
  return {
    slug,
    clientId: env.GITHUB_APP_CLIENT_ID!.trim(),
    clientSecret: env.GITHUB_APP_CLIENT_SECRET!.trim(),
    stateSecret: stateSecretFromEnv(env),
    webhookSecret,
  };
}

// ---------------------------------------------------------------------------
// Fake GitHub (tests and local fake mode)
// ---------------------------------------------------------------------------

export type FakeInstallation = {
  id: number;
  account: { id: number; login: string };
  repos: GithubRepo[];
  data?: Record<string, FakeRepoData>;
};

/** An in-memory GitHub: OAuth exchange, /user/installations, token minting, uninstall, repo data. */
export class FakeGithub {
  /** Every request the fake fetch answered, as "METHOD path". */
  readonly requests: string[] = [];
  readonly deleted = new Set<number>();
  /** Set to make DELETE /app/installations/{id} fail with this status. */
  deleteStatus: number | null = null;
  /** Installations GitHub reports as suspended (GET /app/installations/{id} shows suspended_at). */
  readonly suspended = new Set<number>();
  /** Set to make GET /app/installations/{id} fail with this status. */
  getStatus: number | null = null;
  /** The user token the OAuth exchange hands out. */
  readonly userToken = "ghu_fakeUserToken0123456789";
  readonly installationToken = "ghs_fakeInstallToken0123456789";
  readonly clients = new Map<number, FakeGithubClient>();

  constructor(public installations: FakeInstallation[] = []) {}

  clientFor(installationId: number): FakeGithubClient {
    let c = this.clients.get(installationId);
    if (!c) {
      const inst = this.installations.find((i) => i.id === installationId);
      c = new FakeGithubClient(inst?.repos ?? [], inst?.data ?? {});
      this.clients.set(installationId, c);
    }
    return c;
  }

  readonly fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const method = (init?.method ?? "GET").toUpperCase();
    this.requests.push(`${method} ${u.pathname}`);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (u.origin === "https://github.com" && u.pathname === "/login/oauth/access_token") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { code?: string };
      return body.code?.startsWith("fake") ? json({ access_token: this.userToken }) : json({ error: "bad_verification_code" });
    }
    if (u.pathname === "/user/installations") {
      const auth = new Headers(init?.headers).get("authorization");
      if (auth !== `Bearer ${this.userToken}`) return json({ message: "Bad credentials" }, 401);
      return json({ installations: this.installations.map((i) => ({ id: i.id, account: i.account })) });
    }
    const m = /^\/app\/installations\/(\d+)(\/access_tokens)?$/.exec(u.pathname);
    if (m && m[2] && method === "POST") {
      return json({ token: this.installationToken, expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
    }
    if (m && !m[2] && method === "GET") {
      if (new Headers(init?.headers).get("authorization") !== "Bearer fake.app.jwt") return json({ message: "Bad credentials" }, 401);
      if (this.getStatus) return new Response(null, { status: this.getStatus });
      const id = Number(m[1]);
      const inst = this.installations.find((i) => i.id === id);
      if (!inst || this.deleted.has(id)) return json({ message: "Not Found" }, 404);
      return json({ id, account: inst.account, suspended_at: this.suspended.has(id) ? new Date().toISOString() : null });
    }
    if (m && !m[2] && method === "DELETE") {
      if (this.deleteStatus) return new Response(null, { status: this.deleteStatus });
      this.deleted.add(Number(m[1]));
      return new Response(null, { status: 204 });
    }
    return json({ message: "Not Found" }, 404);
  };

  deps(): GithubDeps {
    return {
      fetch: this.fetch,
      appJwt: () => "fake.app.jwt",
      clientFor: async (id) => this.clientFor(id),
    };
  }
}

/** Demo installation for local fake mode: the install button lands here. */
export const DEMO_INSTALLATION_ID = 1000001;

function demoGithub(now = new Date()): FakeGithub {
  const day = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
  const repo = "demo-founder/app";
  return new FakeGithub([
    {
      id: DEMO_INSTALLATION_ID,
      account: { id: 3000001, login: "demo-founder" },
      repos: [{ id: 2000001, fullName: repo, private: true }],
      data: {
        [repo]: {
          pulls: [
            { id: 501, number: 11, mergedAt: day(1) },
            { id: 502, number: 12, mergedAt: day(3) },
            { id: 503, number: 13, mergedAt: day(9) },
          ],
          deployments: [{ id: 601, createdAt: day(1), environment: "Production", succeededAt: day(1) }],
          issues: [{ id: 701, number: 4, closedAt: day(2) }],
        },
      },
    },
  ]);
}

// globalThis, not a module variable: Next can load this module more than once per process.
const KEY = Symbol.for("sic.intake.fakeGithub");
type Holder = { [KEY]?: FakeGithub };

/** The process-wide fake (seeded with a demo installation on first use). */
export function fakeGithub(): FakeGithub {
  const g = globalThis as Holder;
  g[KEY] ??= demoGithub();
  return g[KEY];
}

/** Tests: replace the process-wide fake (null resets it to the demo seed on next use). */
export function setFakeGithub(f: FakeGithub | null): void {
  const g = globalThis as Holder;
  if (f) g[KEY] = f;
  else delete g[KEY];
}

/** The App's clients per GITHUB_APP_MODE. Throws when off, fake on Vercel, or real and misconfigured. */
export function githubFromEnv(env: NodeJS.ProcessEnv = process.env): GithubDeps {
  const mode = githubMode(env);
  if (mode === "fake") return fakeGithub().deps();
  if (mode !== "real") throw new Error("GitHub is not switched on (GITHUB_APP_MODE)");
  const appId = env.GITHUB_APP_ID?.trim();
  const key = env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !key) throw new Error("GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY must be set when GITHUB_APP_MODE=real");
  const realFetch: FetchLike = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const appJwt = () => createAppJwt(appId, key);
  return {
    fetch: realFetch,
    appJwt,
    clientFor: async (installationId) => {
      const { token } = await mintInstallationToken(realFetch, appJwt(), installationId);
      return new RealGithubClient({ fetch: realFetch, token });
    },
  };
}
