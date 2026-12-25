import { mcpHandler } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";

// Built per request so SITE_URL is read at call time.
const handle = (req: Request) => mcpHandler()(req);

export { handle as GET, handle as POST, handle as DELETE };
