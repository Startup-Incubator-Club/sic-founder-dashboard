import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as metadata } from "@/app/.well-known/oauth-protected-resource/route";
import { POST } from "@/app/api/mcp/route";
import { adminClient, asToken, createTestUser, oauthTokenFor, resetDb } from "../db/helpers";

const SITE = "https://hub.example";
const admin = adminClient();

function rpc(body: unknown, token?: string): Request {
  return new Request(`${SITE}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** The JSON-RPC result, whether the server answered with JSON or one SSE event. */
async function result(res: Response): Promise<{ result?: Record<string, unknown>; error?: unknown }> {
  const text = await res.text();
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const line = text.split("\n").find((l) => l.startsWith("data: "));
    return JSON.parse(line!.slice(6));
  }
  return JSON.parse(text);
}

const callTool = (name: string, token: string, args: Record<string, unknown> = {}) =>
  POST(rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }, token));

beforeEach(async () => {
  vi.stubEnv("SITE_URL", SITE);
  await resetDb();
});
afterEach(() => vi.unstubAllEnvs());

describe("/api/mcp", { timeout: 60_000 }, () => {
  it("401 with WWW-Authenticate when no token", async () => {
    const res = await POST(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${SITE}/.well-known/oauth-protected-resource"`);
  });

  it("401 for a token that is not valid", async () => {
    const res = await POST(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "nope"));
    expect(res.status).toBe(401);
  });

  it("metadata route names the Supabase auth server", async () => {
    const res = metadata();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      resource: `${SITE}/api/mcp`,
      authorization_servers: [`${process.env.SUPABASE_URL}/auth/v1`],
    });
  });

  it("a founder lists the tools and reads their overview", async () => {
    const team = (await admin.from("teams").insert({ name: "Team A" }).select("id").single()).data!.id;
    const f = await createTestUser("founder", { teamId: team });
    const token = await oauthTokenFor(f.id);
    const list = await result(await POST(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token)));
    expect((list.result!.tools as { name: string }[]).length).toBe(25);
    const r = await result(await callTool("get_overview", token));
    const content = r.result!.content as { text: string }[];
    expect(JSON.parse(content[0].text).team).toEqual({ name: "Team A", tier: 1 });
  });

  it("a staff connector token is told to use the dashboard", async () => {
    const s = await createTestUser("staff");
    const r = await result(await callTool("list_interviews", await oauthTokenFor(s.id)));
    expect(r.result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "The AI connector is for founders. Staff use the dashboard." }],
    });
  });

  it("the 61st call in a minute is refused", async () => {
    const team = (await admin.from("teams").insert({ name: "Team A" }).select("id").single()).data!.id;
    const f = await createTestUser("founder", { teamId: team });
    const token = await oauthTokenFor(f.id);
    const db = asToken(token);
    for (let i = 0; i < 60; i++) await db.rpc("mcp_take_call");
    const r = await result(await callTool("get_overview", token));
    expect(r.result).toMatchObject({ isError: true, content: [{ type: "text", text: "Too many calls; try again in a minute." }] });
  });
});

describe("the connector's code", () => {
  it("never uses the service role", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const files = [
      ...readdirSync("src/lib/mcp").map((f) => `src/lib/mcp/${f}`),
      "src/app/api/mcp/route.ts",
      "src/app/.well-known/oauth-protected-resource/route.ts",
    ];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/adminClient|supabase\/admin|SERVICE_ROLE/);
    }
  });
});
