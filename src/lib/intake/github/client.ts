/**
 * GitHub REST client for the evidence-intake GitHub App (P4), and the one place that decides
 * which GitHub URLs the hub may call.
 *
 * The hub is code-blind: it never reads files, diffs, patches or commits (design doc,
 * "Sources > GitHub App"; Contents read is Open question 1). Every request made by
 * `app.ts` and this file goes through `assertAllowedGithubUrl` first, so a new call
 * that reaches for repository contents throws here instead of quietly working.
 */
export const GITHUB_API = "https://api.github.com";
export const GITHUB_WEB = "https://github.com";

const SEG = "[A-Za-z0-9_.-]+";

export type GithubMethod = "GET" | "POST" | "DELETE";

/**
 * Path patterns on api.github.com, each with the methods it may be called with. Anything not
 * listed throws, and so does a listed path called with a method it does not list.
 */
const API_ALLOW: readonly { re: RegExp; methods: readonly GithubMethod[] }[] = [
  { re: /^\/app\/installations\/\d+\/access_tokens$/, methods: ["POST"] },
  // App JWT only. GET confirms an installation event with GitHub before acting on it;
  // DELETE uninstalls the App when the founder disconnects (D7). Nothing else.
  { re: /^\/app\/installations\/\d+$/, methods: ["GET", "DELETE"] },
  { re: /^\/user\/installations$/, methods: ["GET"] },
  { re: /^\/installation\/repositories$/, methods: ["GET"] },
  { re: new RegExp(`^/repos/${SEG}/${SEG}/pulls$`), methods: ["GET"] },
  { re: new RegExp(`^/repos/${SEG}/${SEG}/issues$`), methods: ["GET"] },
  { re: new RegExp(`^/repos/${SEG}/${SEG}/deployments$`), methods: ["GET"] },
  { re: new RegExp(`^/repos/${SEG}/${SEG}/deployments/\\d+/statuses$`), methods: ["GET"] },
];

/** Paths on github.com (OAuth code exchange only). */
const WEB_ALLOW: readonly { re: RegExp; methods: readonly GithubMethod[] }[] = [
  { re: /^\/login\/oauth\/access_token$/, methods: ["POST"] },
];

/** Belt and braces: words that mean code or file content, refused even if a pattern above were loosened. */
const DENY_WORDS = [
  "/contents",
  "/commits",
  "/files",
  "/git/",
  "/compare",
  "/tarball",
  "/zipball",
  "/blobs",
  "/trees",
  "/readme",
  "/archive",
  ".diff",
  ".patch",
];

export class GithubPathRefused extends Error {
  constructor(url: string) {
    super(`refused GitHub request outside the allowlist: ${url}`);
    this.name = "GithubPathRefused";
  }
}

/**
 * Throws GithubPathRefused unless `url` is an https URL on the allowlist and `method` is one
 * that path allows (GET when not given). Returns the parsed URL.
 */
export function assertAllowedGithubUrl(url: string, method: GithubMethod = "GET"): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new GithubPathRefused(url);
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash) {
    throw new GithubPathRefused(url);
  }
  const path = u.pathname;
  const lower = path.toLowerCase();
  if (path.includes("..") || path.includes("//") || DENY_WORDS.some((w) => lower.includes(w))) {
    throw new GithubPathRefused(url);
  }
  const allow =
    u.origin === GITHUB_API ? API_ALLOW : u.origin === GITHUB_WEB ? WEB_ALLOW : null;
  if (!allow || !allow.some((a) => a.re.test(path) && a.methods.includes(method))) {
    throw new GithubPathRefused(`${method} ${url}`);
  }
  return u;
}

/** "owner/name", checked so it cannot smuggle extra path segments. */
export function splitRepo(fullName: string): { owner: string; name: string } {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(fullName);
  if (!m || m[1] === "." || m[1] === ".." || m[2] === "." || m[2] === "..") {
    throw new GithubPathRefused(`repo:${fullName}`);
  }
  return { owner: m[1], name: m[2] };
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Headers every api.github.com call sends. JSON only: never the diff or patch media types. */
export const GITHUB_JSON_HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "sic-founder-dashboard",
} as const;

/** `timeout`: no answer within GITHUB_TIMEOUT_MS (or the network failed); worth retrying later. */
export type GithubErrorKind = "rate_limited" | "not_found" | "unauthorized" | "http" | "bad_response" | "timeout";

/** Per-request limit for every GitHub call. GitHub wants a webhook reply within 10 s. */
export const GITHUB_TIMEOUT_MS = 10_000;

export class GithubError extends Error {
  kind: GithubErrorKind;
  status: number;
  /** When the rate limit resets (rate_limited only). */
  resetAt?: Date;
  constructor(kind: GithubErrorKind, status: number, message: string, resetAt?: Date) {
    super(message);
    this.name = "GithubError";
    this.kind = kind;
    this.status = status;
    this.resetAt = resetAt;
  }
}

/**
 * `fetch` with a GITHUB_TIMEOUT_MS abort signal. A timeout or a network failure becomes a
 * GithubError of kind "timeout" (status 0), so a hung socket never holds the function until
 * maxDuration. Never puts the URL's query or any header in the message.
 */
export async function githubFetch(fetch: FetchLike, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
  } catch (e) {
    if (e instanceof GithubError) throw e;
    throw new GithubError("timeout", 0, (e as { name?: string })?.name === "TimeoutError" ? "GitHub did not answer in time" : "Could not reach GitHub");
  }
}

/** Turn a non-2xx response into a GithubError. Reads only headers, never echoes the body. */
export function githubErrorFrom(res: Response, now: Date = new Date()): GithubError {
  const s = res.status;
  const remaining = res.headers.get("x-ratelimit-remaining");
  const retryAfter = res.headers.get("retry-after");
  if (s === 429 || (s === 403 && (remaining === "0" || retryAfter !== null))) {
    let resetAt: Date | undefined;
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > 0) resetAt = new Date(reset * 1000);
    else if (retryAfter !== null && Number.isFinite(Number(retryAfter))) {
      resetAt = new Date(now.getTime() + Number(retryAfter) * 1000);
    }
    return new GithubError("rate_limited", s, "GitHub rate limit reached", resetAt);
  }
  if (s === 404) return new GithubError("not_found", s, "GitHub returned 404");
  if (s === 401 || s === 403) return new GithubError("unauthorized", s, `GitHub returned ${s}`);
  return new GithubError("http", s, `GitHub returned ${s}`);
}

// ---------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------

/** A repository the installation can see. Ids only, plus the name to call it by. */
export type GithubRepo = { id: number; fullName: string; private: boolean };
export type MergedPull = { id: number; number: number; mergedAt: string };
export type ClosedIssue = { id: number; number: number; closedAt: string };
/** A production deployment; `succeededAt` is the first "success" status, or null if none yet. */
export type ProductionDeployment = {
  id: number;
  createdAt: string;
  environment: string;
  succeededAt: string | null;
};

/**
 * Everything the hub reads from GitHub. Deliberately no method that returns contents,
 * files, diffs, patches or commits: active days are derived from the timestamps below
 * (see counts.ts), not from the events or commits APIs, which carry commit messages.
 */
export interface GithubClient {
  listInstallationRepos(): Promise<GithubRepo[]>;
  listMergedPullsSince(repo: string, since: Date): Promise<MergedPull[]>;
  listProductionDeploymentsSince(repo: string, since: Date): Promise<ProductionDeployment[]>;
  listClosedIssuesSince(repo: string, since: Date): Promise<ClosedIssue[]>;
}

const PER_PAGE = 100;
/** Hard stop on pagination so a runaway repo cannot eat the rate limit. 10 pages = 1,000 items. */
export const MAX_PAGES = 10;

/** True for environment names the hub counts as production ("production", "Production", "prod"). */
export function isProductionEnvironment(env: string, productionFlag?: boolean): boolean {
  if (productionFlag === true) return true;
  const e = env.trim().toLowerCase();
  return e === "production" || e === "prod";
}

function iso(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
}

/**
 * The real client. `token` is an installation token from `mintInstallationToken`, held in
 * memory for this run only. `fetch` is injected so tests never touch the network.
 */
export class RealGithubClient implements GithubClient {
  constructor(
    private readonly opts: { fetch: FetchLike; token: string; now?: () => Date },
  ) {}

  private async get(path: string, query: Record<string, string>): Promise<unknown> {
    const u = new URL(GITHUB_API + path);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    const url = assertAllowedGithubUrl(u.toString()).toString();
    const res = await githubFetch(this.opts.fetch, url, {
      method: "GET",
      headers: { ...GITHUB_JSON_HEADERS, Authorization: `Bearer ${this.opts.token}` },
      redirect: "error",
    });
    if (!res.ok) throw githubErrorFrom(res, this.opts.now?.());
    try {
      return await res.json();
    } catch (e) {
      // The timeout signal also covers reading the body.
      if ((e as { name?: string })?.name === "TimeoutError") throw new GithubError("timeout", 0, "GitHub did not answer in time");
      throw new GithubError("bad_response", res.status, "GitHub returned invalid JSON");
    }
  }

  /** Pages through a list. `stop` returns true once the rest of the list is older than wanted. */
  private async pages(
    path: string,
    query: Record<string, string>,
    pick: (body: unknown) => unknown[],
    stop?: (item: Record<string, unknown>) => boolean,
  ): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const items = pick(
        await this.get(path, { ...query, per_page: String(PER_PAGE), page: String(page) }),
      );
      let done = false;
      for (const it of items) {
        if (!it || typeof it !== "object") continue;
        const rec = it as Record<string, unknown>;
        if (stop?.(rec)) {
          done = true;
          break;
        }
        out.push(rec);
      }
      if (done || items.length < PER_PAGE) break;
    }
    return out;
  }

  async listInstallationRepos(): Promise<GithubRepo[]> {
    const rows = await this.pages("/installation/repositories", {}, (b) => {
      const r = (b as { repositories?: unknown }).repositories;
      return Array.isArray(r) ? r : [];
    });
    const out: GithubRepo[] = [];
    for (const r of rows) {
      const id = num(r.id);
      if (id === null || typeof r.full_name !== "string") continue;
      out.push({ id, fullName: r.full_name, private: r.private === true });
    }
    return out;
  }

  async listMergedPullsSince(repo: string, since: Date): Promise<MergedPull[]> {
    const { owner, name } = splitRepo(repo);
    const cutoff = since.getTime();
    // Sorted by last update, newest first: once updated_at is before `since`, nothing
    // later in the list can have been merged after it.
    const rows = await this.pages(
      `/repos/${owner}/${name}/pulls`,
      { state: "closed", sort: "updated", direction: "desc" },
      (b) => (Array.isArray(b) ? b : []),
      (r) => {
        const u = iso(r.updated_at);
        return u !== null && Date.parse(u) < cutoff;
      },
    );
    const out: MergedPull[] = [];
    for (const r of rows) {
      const id = num(r.id);
      const n = num(r.number);
      const mergedAt = iso(r.merged_at);
      if (id === null || n === null || mergedAt === null) continue;
      if (Date.parse(mergedAt) < cutoff) continue;
      out.push({ id, number: n, mergedAt });
    }
    return out;
  }

  async listProductionDeploymentsSince(repo: string, since: Date): Promise<ProductionDeployment[]> {
    const { owner, name } = splitRepo(repo);
    const cutoff = since.getTime();
    // Newest first. The environment filter is exact-match on GitHub, so filter here instead
    // ("Production" from Vercel, "production" from Actions).
    const rows = await this.pages(
      `/repos/${owner}/${name}/deployments`,
      {},
      (b) => (Array.isArray(b) ? b : []),
      (r) => {
        const c = iso(r.created_at);
        return c !== null && Date.parse(c) < cutoff;
      },
    );
    const out: ProductionDeployment[] = [];
    for (const r of rows) {
      const id = num(r.id);
      const createdAt = iso(r.created_at);
      const environment = typeof r.environment === "string" ? r.environment : "";
      const flag = r.production_environment === true;
      if (id === null || createdAt === null || !isProductionEnvironment(environment, flag)) continue;
      const statuses = await this.pages(
        `/repos/${owner}/${name}/deployments/${id}/statuses`,
        {},
        (b) => (Array.isArray(b) ? b : []),
      );
      let succeededAt: string | null = null;
      for (const s of statuses) {
        const at = iso(s.created_at);
        if (s.state === "success" && at !== null && (succeededAt === null || at < succeededAt)) {
          succeededAt = at;
        }
      }
      out.push({ id, createdAt, environment, succeededAt });
    }
    return out;
  }

  async listClosedIssuesSince(repo: string, since: Date): Promise<ClosedIssue[]> {
    const { owner, name } = splitRepo(repo);
    const cutoff = since.getTime();
    // `since` on this endpoint filters by updated_at, which is always >= closed_at.
    const rows = await this.pages(
      `/repos/${owner}/${name}/issues`,
      { state: "closed", since: since.toISOString(), sort: "updated", direction: "desc" },
      (b) => (Array.isArray(b) ? b : []),
    );
    const out: ClosedIssue[] = [];
    for (const r of rows) {
      if (r.pull_request !== undefined && r.pull_request !== null) continue; // a PR, not an issue
      const id = num(r.id);
      const n = num(r.number);
      const closedAt = iso(r.closed_at);
      if (id === null || n === null || closedAt === null) continue;
      if (Date.parse(closedAt) < cutoff) continue;
      out.push({ id, number: n, closedAt });
    }
    return out;
  }
}
