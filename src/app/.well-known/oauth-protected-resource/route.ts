import { protectedResourceMetadata } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS" };

export function GET() {
  return Response.json(protectedResourceMetadata(), { headers: { ...CORS, "cache-control": "max-age=3600" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
