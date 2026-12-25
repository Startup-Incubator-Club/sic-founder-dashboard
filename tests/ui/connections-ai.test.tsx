import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { revokeAiAppAction } from "@/app/(founder)/(gated)/connections/ai-actions";
import { ConnectAi } from "@/app/(founder)/(gated)/connections/ConnectAi";
import type { Ctx } from "@/lib/data/ctx";
import { getCtx } from "@/lib/supabase/server";

const CLIENT = "6f1c2d3e-0000-4000-8000-000000000001";
const oauth = { listGrants: vi.fn(), revokeGrant: vi.fn() };
const ctxAs = (role: Ctx["role"]) => ({ userId: "u1", role, db: { auth: { oauth } } }) as unknown as Ctx;
const html = async (ctx = ctxAs("founder")) => renderToStaticMarkup((await ConnectAi({ ctx })) as ReactElement);
const form = (clientId: string) => {
  const f = new FormData();
  f.set("client_id", clientId);
  return f;
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SITE_URL", "https://hub.example");
  oauth.listGrants.mockResolvedValue({ data: [], error: null });
  oauth.revokeGrant.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("Connect your AI", () => {
  it("shows the connector URL built from SITE_URL and the claude mcp add command", async () => {
    const page = await html();
    expect(page).toContain("https://hub.example/api/mcp");
    expect(page).toContain("claude mcp add --transport http sic https://hub.example/api/mcp");
    expect(page).toContain("Settings → Connectors → Add custom connector");
    expect(page).toContain("No AI apps are connected.");
  });

  it("lists connected apps with a Revoke button each", async () => {
    oauth.listGrants.mockResolvedValue({
      data: [{ client: { id: CLIENT, name: "Claude", uri: "", logo_uri: "" }, scopes: [], granted_at: "2026-12-20T18:00:00Z" }],
      error: null,
    });
    const page = await html();
    expect(page).toContain("Claude");
    expect(page).toContain(`value="${CLIENT}"`);
    expect(page).toContain(">Revoke<");
  });

  it("still renders the steps if the grant list cannot be read", async () => {
    oauth.listGrants.mockResolvedValue({ data: null, error: { message: "oauth server off" } });
    const page = await html();
    expect(page).toContain("https://hub.example/api/mcp");
    expect(page).toContain("could not load");
  });

  it("revoke calls revokeGrant for that app", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    await revokeAiAppAction(form(CLIENT));
    expect(oauth.revokeGrant).toHaveBeenCalledWith({ clientId: CLIENT });
  });

  it("revoke refuses a bad id, staff and signed-out callers", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    await expect(revokeAiAppAction(form("x' or 1=1"))).rejects.toThrow();
    vi.mocked(getCtx).mockResolvedValue(ctxAs("staff"));
    await expect(revokeAiAppAction(form(CLIENT))).rejects.toThrow("REDIRECT:/staff");
    vi.mocked(getCtx).mockResolvedValue(null);
    await expect(revokeAiAppAction(form(CLIENT))).rejects.toThrow("REDIRECT:/login");
    expect(oauth.revokeGrant).not.toHaveBeenCalled();
  });
});
