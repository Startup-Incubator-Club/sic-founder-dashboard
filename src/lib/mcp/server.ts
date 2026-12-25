import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { Ctx } from "@/lib/data/ctx";
import { siteUrl } from "@/lib/invites/links";
import { ctxFromBearer } from "./auth";
import { runTool, TOOLS } from "./tools";

/**
 * The AI connector at /api/mcp: MCP over Streamable HTTP, signed in through Supabase Auth's
 * OAuth server. Every call acts as the signed-in founder through their own RLS-scoped client;
 * this module never uses the service role.
 */

export const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";
export const FOUNDERS_ONLY = "The AI connector is for founders. Staff use the dashboard.";
export const NO_TEAM = "Your account is not on a team yet. Ask SIC staff to add you.";
export const TOO_MANY = "Too many calls; try again in a minute.";

type Caller = { ctx: Ctx; teamId: string } | { refusal: string };

/** Valid token: who is calling (or why they may not). Missing or bad token: undefined, so a 401. */
async function verify(_req: Request, token?: string): Promise<AuthInfo | undefined> {
  if (!token) return undefined;
  const who = await ctxFromBearer(token);
  if (!who.ok && who.reason === "invalid") return undefined;
  let caller: Caller;
  if (!who.ok) {
    caller = { refusal: who.reason === "no_team" ? NO_TEAM : FOUNDERS_ONLY };
  } else {
    const { data: allowed, error } = await who.ctx.db.rpc("mcp_take_call");
    if (error) throw new Error(`Could not count the call: ${error.message}`);
    caller = allowed === true ? { ctx: who.ctx, teamId: who.teamId } : { refusal: TOO_MANY };
  }
  return { token, clientId: "", scopes: [], extra: { caller } };
}

const mcp = createMcpHandler(
  (server) => {
    for (const def of TOOLS) {
      server.registerTool(def.name, { description: def.description, inputSchema: def.input }, async (args, extra) => {
        const caller = extra.http?.authInfo?.extra?.caller as Caller | undefined;
        if (!caller) return { content: [{ type: "text", text: "Sign in again from your AI tool." }], isError: true };
        if ("refusal" in caller) return { content: [{ type: "text", text: caller.refusal }], isError: true };
        return runTool(def, caller.ctx, caller.teamId, args);
      });
    }
  },
  { serverInfo: { name: "sic-founder-dashboard", version: "1.0.0" } },
);

export function mcpHandler(): (req: Request) => Promise<Response> {
  return withMcpAuth(mcp, verify, {
    required: true,
    resourceMetadataPath: RESOURCE_METADATA_PATH,
    resourceUrl: siteUrl(),
  });
}

/** RFC 9728 metadata: where an MCP client signs the founder in. */
export function protectedResourceMetadata() {
  const supabase = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
  return {
    resource: `${siteUrl()}/api/mcp`,
    authorization_servers: [`${supabase}/auth/v1`],
    bearer_methods_supported: ["header"],
  };
}
