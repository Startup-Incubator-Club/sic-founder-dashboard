import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("@/lib/consent", () => ({ hasConsented: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import ConsentPage from "@/app/oauth/consent/page";
import { approveAction, denyAction } from "@/app/oauth/consent/actions";
import { hasConsented } from "@/lib/consent";
import type { Ctx } from "@/lib/data/ctx";
import { getCtx } from "@/lib/supabase/server";

const ID = "auth_abc-123";
const oauth = {
  getAuthorizationDetails: vi.fn(),
  approveAuthorization: vi.fn(),
  denyAuthorization: vi.fn(),
};
const ctxAs = (role: Ctx["role"]) => ({ userId: "u1", role, db: { auth: { oauth } } }) as unknown as Ctx;
const page = async (id: string | null = ID) =>
  renderToStaticMarkup((await ConsentPage({ searchParams: Promise.resolve(id ? { authorization_id: id } : {}) })) as ReactElement);
const form = (id = ID) => {
  const f = new FormData();
  f.set("authorization_id", id);
  return f;
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(hasConsented).mockResolvedValue(true);
  oauth.getAuthorizationDetails.mockResolvedValue({
    data: { authorization_id: ID, redirect_uri: "https://claude.ai/cb", client: { id: "c", name: "Claude", uri: "", logo_uri: "" }, user: { id: "u1", email: "f@x" }, scope: "openid" },
    error: null,
  });
  oauth.approveAuthorization.mockResolvedValue({ data: { redirect_url: "https://claude.ai/cb?code=xyz" }, error: null });
  oauth.denyAuthorization.mockResolvedValue({ data: { redirect_url: "https://claude.ai/cb?error=access_denied" }, error: null });
});

describe("/oauth/consent", () => {
  it("sends a signed-out visitor to /login with next", async () => {
    vi.mocked(getCtx).mockResolvedValue(null);
    await expect(page()).rejects.toThrow(`REDIRECT:/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${ID}`)}`);
  });

  it("says the link is not valid for a missing or malformed id, and calls nothing", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    expect(await page(null)).toMatch(/not valid/);
    expect(await page("bad id!")).toMatch(/not valid/);
    expect(oauth.getAuthorizationDetails).not.toHaveBeenCalled();
  });

  it.each(["staff", "keshif", "reviewer"] as const)("shows %s the founders-only message and no Approve", async (role) => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs(role));
    const html = await page();
    expect(html).toContain("The AI connector is for founders. Staff use the dashboard.");
    expect(html).not.toContain(">Approve<");
    expect(html).toContain(">Deny<");
    expect(oauth.getAuthorizationDetails).not.toHaveBeenCalled();
  });

  it("shows a founder the client's name, what it can do, and Approve and Deny", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    const html = await page();
    expect(oauth.getAuthorizationDetails).toHaveBeenCalledWith(ID);
    expect(html).toContain("Claude");
    expect(html).toContain(
      "This app will be able to read, change and delete your team&#x27;s data, submit for a gate and ask SIC for a meeting, as you.",
    );
    expect(html).toContain(">Approve<");
    expect(html).toContain(">Deny<");
    expect(html).toContain(`value="${ID}"`);
  });

  const sendsTo = (redirect_uri: string, name = "Claude") =>
    oauth.getAuthorizationDetails.mockResolvedValue({
      data: { authorization_id: ID, redirect_uri, client: { id: "c", name, uri: "", logo_uri: "https://x.example/logo.png" }, user: { id: "u1", email: "f@x" }, scope: "openid" },
      error: null,
    });

  it("shows the founder which site approving sends them to, and no warning for claude.ai", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    const html = await page();
    expect(html).toContain("After you approve, you will be sent to <strong>claude.ai</strong>.");
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("logo.png");
  });

  it("no warning for an AI tool on the founder's own computer (Claude Code signs in through localhost)", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    sendsTo("http://localhost:53122/callback");
    const html = await page();
    expect(html).toContain("<strong>localhost</strong> (your own computer)");
    expect(html).not.toContain('role="alert"');
  });

  it("warns when an app named Claude sends the founder somewhere else", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    sendsTo("https://claude-ai.attacker.example/cb");
    const html = await page();
    expect(html).toContain("<strong>claude-ai.attacker.example</strong>");
    expect(html).toMatch(/role="alert"[^>]*>[^<]*not claude\.ai or your own computer/);
    expect(html).toContain("Anyone can register an app under any name.");
  });

  it("warns when the destination cannot be read", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    sendsTo("not a url");
    const html = await page();
    expect(html).toContain('role="alert"');
  });

  it("a founder who has not accepted the dashboard consent screen cannot approve", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    vi.mocked(hasConsented).mockResolvedValue(false);
    const html = await page();
    expect(html).toContain('href="/consent"');
    expect(html).not.toContain(">Approve<");
    await expect(approveAction(form())).rejects.toThrow("REDIRECT:/consent");
    expect(oauth.approveAuthorization).not.toHaveBeenCalled();
  });

  it("a founder who already approved this app goes straight back to it", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: "https://claude.ai/cb?code=again" }, error: null });
    await expect(page()).rejects.toThrow("REDIRECT:https://claude.ai/cb?code=again");
  });

  it("an expired request says so", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    oauth.getAuthorizationDetails.mockResolvedValue({ data: null, error: { message: "not found" } });
    expect(await page()).toMatch(/expired or is not valid/);
  });
});

describe("approve and deny", () => {
  it("approve calls approveAuthorization with the id and redirects to its URL", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    await expect(approveAction(form())).rejects.toThrow("REDIRECT:https://claude.ai/cb?code=xyz");
    expect(oauth.approveAuthorization).toHaveBeenCalledWith(ID, { skipBrowserRedirect: true });
  });

  it("staff cannot approve", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("staff"));
    await expect(approveAction(form())).rejects.toThrow();
    expect(oauth.approveAuthorization).not.toHaveBeenCalled();
  });

  it("approve refuses a malformed id and a signed-out caller", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("founder"));
    await expect(approveAction(form("x&y=1"))).rejects.toThrow();
    vi.mocked(getCtx).mockResolvedValue(null);
    await expect(approveAction(form())).rejects.toThrow("REDIRECT:/login");
    expect(oauth.approveAuthorization).not.toHaveBeenCalled();
  });

  it("anyone signed in can deny, and goes back to the app", async () => {
    vi.mocked(getCtx).mockResolvedValue(ctxAs("staff"));
    await expect(denyAction(form())).rejects.toThrow("REDIRECT:https://claude.ai/cb?error=access_denied");
    expect(oauth.denyAuthorization).toHaveBeenCalledWith(ID, { skipBrowserRedirect: true });
  });
});
