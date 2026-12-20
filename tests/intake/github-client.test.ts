import { describe, expect, it, vi } from "vitest";
import {
  GithubPathRefused,
  MAX_PAGES,
  RealGithubClient,
  assertAllowedGithubUrl,
  splitRepo,
  type GithubClient,
} from "@/lib/intake/github/client";
import { FakeGithubClient } from "@/lib/intake/github/fake";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

type Route = (url: URL) => Response | undefined;
function router(...routes: Route[]) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    void init;
    const u = new URL(url);
    for (const r of routes) {
      const res = r(u);
      if (res) return res;
    }
    throw new Error(`unexpected request ${url}`);
  });
}

const SINCE = new Date("2026-12-01T00:00:00Z");

describe("path guard", () => {
  const blocked = [
    "https://api.github.com/repos/acme/app/contents/README.md",
    "https://api.github.com/repos/acme/app/contents",
    "https://api.github.com/repos/acme/app/commits",
    "https://api.github.com/repos/acme/app/commits/abc123",
    "https://api.github.com/repos/acme/app/pulls/5/files",
    "https://api.github.com/repos/acme/app/pulls/5/commits",
    "https://api.github.com/repos/acme/app/pulls/5",
    "https://api.github.com/repos/acme/app/pulls/5.diff",
    "https://api.github.com/repos/acme/app/pulls/5.patch",
    "https://github.com/acme/app/pull/5.diff",
    "https://github.com/acme/app/pull/5.patch",
    "https://api.github.com/repos/acme/app/compare/a...b",
    "https://api.github.com/repos/acme/app/git/blobs/abc",
    "https://api.github.com/repos/acme/app/git/trees/main",
    "https://api.github.com/repos/acme/app/tarball",
    "https://api.github.com/repos/acme/app/zipball/main",
    "https://api.github.com/repos/acme/app/readme",
    "https://api.github.com/repos/acme/app/events",
    "https://api.github.com/repos/acme/app/pulls/../contents",
    "https://api.github.com/repos/acme/app/issues/1/comments",
    "https://api.github.com/user",
    "https://api.github.com/app/installations/42/../../repos/a/b/contents",
    "https://api.github.com/app/installations/abc",
    "https://api.github.com/app/installations",
    "http://api.github.com/installation/repositories",
    "https://evil.example.com/installation/repositories",
    "https://api.github.com:444/installation/repositories",
    "https://x:y@api.github.com/installation/repositories",
    "not a url",
  ];
  for (const url of blocked) {
    it(`blocks ${url}`, () => {
      expect(() => assertAllowedGithubUrl(url)).toThrow(GithubPathRefused);
    });
  }

  const allowed = [
    "https://api.github.com/installation/repositories?per_page=100",
    "https://api.github.com/repos/acme/app.web/pulls?state=closed",
    "https://api.github.com/repos/acme/app/issues?state=closed",
    "https://api.github.com/repos/acme/app/deployments",
    "https://api.github.com/repos/acme/app/deployments/9/statuses",
    "https://api.github.com/app/installations/42",
    "https://api.github.com/user/installations?page=2",
  ];
  for (const url of allowed) {
    it(`allows ${url}`, () => {
      expect(() => assertAllowedGithubUrl(url)).not.toThrow();
    });
  }

  it("is method-aware: each path allows only the methods it needs", () => {
    const inst = "https://api.github.com/app/installations/42";
    expect(() => assertAllowedGithubUrl(inst, "GET")).not.toThrow();
    expect(() => assertAllowedGithubUrl(inst, "DELETE")).not.toThrow();
    expect(() => assertAllowedGithubUrl(inst, "POST")).toThrow(GithubPathRefused);
    const tokens = "https://api.github.com/app/installations/42/access_tokens";
    expect(() => assertAllowedGithubUrl(tokens, "POST")).not.toThrow();
    expect(() => assertAllowedGithubUrl(tokens)).toThrow(GithubPathRefused);
    expect(() => assertAllowedGithubUrl(tokens, "DELETE")).toThrow(GithubPathRefused);
    expect(() => assertAllowedGithubUrl("https://github.com/login/oauth/access_token", "POST")).not.toThrow();
    expect(() => assertAllowedGithubUrl("https://github.com/login/oauth/access_token")).toThrow(GithubPathRefused);
    for (const read of [
      "https://api.github.com/installation/repositories",
      "https://api.github.com/user/installations",
      "https://api.github.com/repos/acme/app/pulls",
      "https://api.github.com/repos/acme/app/issues",
      "https://api.github.com/repos/acme/app/deployments",
      "https://api.github.com/repos/acme/app/deployments/9/statuses",
    ]) {
      expect(() => assertAllowedGithubUrl(read)).not.toThrow();
      expect(() => assertAllowedGithubUrl(read, "DELETE"), read).toThrow(GithubPathRefused);
      expect(() => assertAllowedGithubUrl(read, "POST"), read).toThrow(GithubPathRefused);
    }
  });

  it("splitRepo refuses names that add path segments", () => {
    expect(splitRepo("acme/app")).toEqual({ owner: "acme", name: "app" });
    for (const bad of ["acme/app/contents", "../x", "acme/..", "acme", "acme/app?x=1", "acme/app#x", "a b/c"]) {
      expect(() => splitRepo(bad)).toThrow(GithubPathRefused);
    }
  });

  it("the client interface has no method for contents, files, diffs or commits", () => {
    const methods = [
      ...Object.getOwnPropertyNames(RealGithubClient.prototype),
      ...Object.getOwnPropertyNames(FakeGithubClient.prototype),
    ].join(" ").toLowerCase();
    for (const word of ["content", "file", "diff", "patch", "commit", "blob", "tree", "event"]) {
      expect(methods).not.toContain(word);
    }
  });
});

describe("RealGithubClient", () => {
  it("lists installation repos with the token and JSON accept header", async () => {
    const fetch = router((u) =>
      u.pathname === "/installation/repositories"
        ? json({ total_count: 1, repositories: [{ id: 5, full_name: "acme/app", private: true, extra: "x" }] })
        : undefined,
    );
    const c = new RealGithubClient({ fetch, token: "ghs_t" });
    expect(await c.listInstallationRepos()).toEqual([{ id: 5, fullName: "acme/app", private: true }]);
    const init = fetch.mock.calls[0][1] as RequestInit;
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer ghs_t");
    expect(h.Accept).toBe("application/vnd.github+json");
  });

  it("merged pulls: keeps merged since, drops unmerged, stops at older updates", async () => {
    const fetch = router((u) =>
      u.pathname === "/repos/acme/app/pulls"
        ? json([
            { id: 1, number: 10, merged_at: "2026-12-10T10:00:00Z", updated_at: "2026-12-10T10:00:00Z" },
            { id: 2, number: 11, merged_at: null, updated_at: "2026-12-09T10:00:00Z" },
            { id: 3, number: 12, merged_at: "2026-11-20T10:00:00Z", updated_at: "2026-12-05T10:00:00Z" },
            { id: 4, number: 13, merged_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-02T10:00:00Z" },
          ])
        : undefined,
    );
    const c = new RealGithubClient({ fetch, token: "t" });
    expect(await c.listMergedPullsSince("acme/app", SINCE)).toEqual([
      { id: 1, number: 10, mergedAt: "2026-12-10T10:00:00.000Z" },
    ]);
    const u = new URL(fetch.mock.calls[0][0]);
    expect(u.searchParams.get("state")).toBe("closed");
    expect(u.searchParams.get("sort")).toBe("updated");
  });

  it("paginates, but never past MAX_PAGES", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      number: i + 1,
      merged_at: "2026-12-10T10:00:00Z",
      updated_at: "2026-12-10T10:00:00Z",
    }));
    const fetch = router((u) => (u.pathname.endsWith("/pulls") ? json(full) : undefined));
    const c = new RealGithubClient({ fetch, token: "t" });
    await c.listMergedPullsSince("acme/app", SINCE);
    expect(fetch).toHaveBeenCalledTimes(MAX_PAGES);
  });

  it("deployments: production only (any case), first success status", async () => {
    const fetch = router(
      (u) =>
        u.pathname === "/repos/acme/app/deployments"
          ? json([
              { id: 100, environment: "Production", created_at: "2026-12-12T10:00:00Z" },
              { id: 101, environment: "Preview", created_at: "2026-12-11T10:00:00Z" },
              { id: 102, environment: "prod-eu", production_environment: true, created_at: "2026-12-10T10:00:00Z" },
              { id: 103, environment: "production", created_at: "2026-11-01T10:00:00Z" },
            ])
          : undefined,
      (u) =>
        u.pathname === "/repos/acme/app/deployments/100/statuses"
          ? json([
              { state: "success", created_at: "2026-12-12T10:05:00Z" },
              { state: "in_progress", created_at: "2026-12-12T10:01:00Z" },
            ])
          : undefined,
      (u) =>
        u.pathname === "/repos/acme/app/deployments/102/statuses" ? json([{ state: "failure", created_at: "2026-12-10T10:02:00Z" }]) : undefined,
    );
    const c = new RealGithubClient({ fetch, token: "t" });
    expect(await c.listProductionDeploymentsSince("acme/app", SINCE)).toEqual([
      { id: 100, createdAt: "2026-12-12T10:00:00.000Z", environment: "Production", succeededAt: "2026-12-12T10:05:00.000Z" },
      { id: 102, createdAt: "2026-12-10T10:00:00.000Z", environment: "prod-eu", succeededAt: null },
    ]);
    // Never asked for the preview deployment's statuses.
    expect(fetch.mock.calls.some((c) => String(c[0]).includes("/deployments/101/"))).toBe(false);
  });

  it("closed issues: excludes pull requests and ones closed before since", async () => {
    const fetch = router((u) =>
      u.pathname === "/repos/acme/app/issues"
        ? json([
            { id: 1, number: 1, closed_at: "2026-12-03T10:00:00Z" },
            { id: 2, number: 2, closed_at: "2026-12-04T10:00:00Z", pull_request: { url: "x" } },
            { id: 3, number: 3, closed_at: "2026-11-04T10:00:00Z" },
          ])
        : undefined,
    );
    const c = new RealGithubClient({ fetch, token: "t" });
    expect(await c.listClosedIssuesSince("acme/app", SINCE)).toEqual([
      { id: 1, number: 1, closedAt: "2026-12-03T10:00:00.000Z" },
    ]);
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get("since")).toBe(SINCE.toISOString());
  });

  it("403 with remaining 0 is rate_limited with the reset time", async () => {
    const fetch = vi.fn(async () =>
      json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1798000000" }),
    );
    const c = new RealGithubClient({ fetch, token: "t" });
    await expect(c.listInstallationRepos()).rejects.toMatchObject({
      kind: "rate_limited",
      resetAt: new Date(1798000000 * 1000),
    });
  });

  it("429 with retry-after is rate_limited", async () => {
    const now = new Date("2026-12-20T00:00:00Z");
    const c = new RealGithubClient({ fetch: async () => json({}, 429, { "retry-after": "60" }), token: "t", now: () => now });
    await expect(c.listInstallationRepos()).rejects.toMatchObject({
      kind: "rate_limited",
      resetAt: new Date(now.getTime() + 60_000),
    });
  });

  it("404 is not_found, plain 403 is unauthorized, 500 is http", async () => {
    for (const [status, kind] of [[404, "not_found"], [403, "unauthorized"], [500, "http"]] as const) {
      const c = new RealGithubClient({ fetch: async () => json({}, status), token: "t" });
      await expect(c.listMergedPullsSince("acme/app", SINCE)).rejects.toMatchObject({ kind, status });
    }
  });

  it("a bad repo name never reaches fetch", async () => {
    const fetch = vi.fn();
    const c = new RealGithubClient({ fetch, token: "t" });
    await expect(c.listClosedIssuesSince("acme/app/contents", SINCE)).rejects.toThrow(GithubPathRefused);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("FakeGithubClient", () => {
  it("applies the same filters and records calls", async () => {
    const c: GithubClient = new FakeGithubClient([{ id: 1, fullName: "acme/app", private: false }], {
      "acme/app": {
        pulls: [
          { id: 1, number: 1, mergedAt: "2026-12-02T00:00:00Z" },
          { id: 2, number: 2, mergedAt: "2026-11-02T00:00:00Z" },
        ],
        deployments: [
          { id: 9, createdAt: "2026-12-02T00:00:00Z", environment: "staging", succeededAt: "2026-12-02T00:00:00Z" },
          { id: 8, createdAt: "2026-12-02T00:00:00Z", environment: "production", succeededAt: "2026-12-02T00:01:00Z" },
        ],
        issues: [{ id: 5, number: 5, closedAt: "2026-12-03T00:00:00Z" }],
      },
    });
    expect(await c.listInstallationRepos()).toHaveLength(1);
    expect((await c.listMergedPullsSince("acme/app", SINCE)).map((p) => p.id)).toEqual([1]);
    expect((await c.listProductionDeploymentsSince("acme/app", SINCE)).map((d) => d.id)).toEqual([8]);
    expect(await c.listClosedIssuesSince("other/repo", SINCE)).toEqual([]);
    expect((c as FakeGithubClient).calls).toEqual(["repos", "pulls:acme/app", "deployments:acme/app", "issues:other/repo"]);
  });
});
