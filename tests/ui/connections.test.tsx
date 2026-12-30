import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  usePathname: () => "/connections",
}));

import ConnectionsPage from "@/app/(founder)/(gated)/connections/page";
import FounderLayout from "@/app/(founder)/layout";
import { ctxFromClient } from "@/lib/data/ctx";
import { getCtx } from "@/lib/supabase/server";
import { asUser, createTestUser, resetDb } from "../db/helpers";
import { makeTeam, type TeamSetup } from "../intake/teamFixtures";

const html = (el: unknown) => renderToStaticMarkup(el as ReactElement);
let team: TeamSetup;

beforeEach(async () => {
  await resetDb();
  team = await makeTeam();
  vi.mocked(getCtx).mockResolvedValue(team.ctx);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("/connections page", { timeout: 60_000 }, () => {
  it("has no Granola, email forwarding or inbox left", async () => {
    const page = html(await ConnectionsPage({}));
    expect(page).not.toMatch(/granola|forwarding|inbox/i);
  });

  it("staff are sent to /staff and signed-out visitors to /login", async () => {
    const staff = await createTestUser("staff");
    vi.mocked(getCtx).mockResolvedValue(await ctxFromClient(await asUser(staff.id)));
    await expect(ConnectionsPage({})).rejects.toThrow("REDIRECT:/staff");
    vi.mocked(getCtx).mockResolvedValue(null);
    await expect(ConnectionsPage({})).rejects.toThrow("REDIRECT:/login");
  });

  it("the founder nav links to Connections", async () => {
    const page = html(await FounderLayout({ children: null }));
    expect(page).toContain('href="/connections"');
  });

  it("the founder nav has no Inbox: drafts are gone", async () => {
    const page = html(await FounderLayout({ children: null }));
    expect(page).not.toContain('href="/inbox"');
    expect(page).not.toMatch(/inbox/i);
  });
});
