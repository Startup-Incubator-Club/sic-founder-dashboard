// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import AccessPage from "@/app/(founder)/access/page";
import GatedLayout from "@/app/(founder)/(gated)/layout";
import ConsentPage from "@/app/consent/page";
import FounderLayout from "@/app/(founder)/layout";
import { acceptConsent } from "@/lib/consent";
import { getCtx } from "@/lib/supabase/server";

const admin = adminClient();
afterEach(cleanup);

let teamId: string;
beforeEach(async () => {
  await resetDb();
  teamId = (await admin.from("teams").insert({ name: "Alpha" }).select("id").single()).data!.id;
});

const layoutAs = async (id: string) => {
  vi.mocked(getCtx).mockResolvedValue(await ctxFromClient(await asUser(id)));
  await FounderLayout({ children: null });
  return GatedLayout({ children: null });
};

describe("consent", () => {
  it("unconsented user is redirected to /consent from home", async () => {
    const f = await createTestUser("founder", { teamId });
    await expect(layoutAs(f.id)).rejects.toThrow("REDIRECT:/consent");
  });

  it("a consented founder gets the layout; acceptConsent sets it once", async () => {
    const f = await createTestUser("founder", { teamId });
    await acceptConsent(f.id);
    const first = (await admin.from("profiles").select("consented_at").eq("id", f.id).single()).data!.consented_at;
    expect(first).not.toBeNull();
    await acceptConsent(f.id);
    const second = (await admin.from("profiles").select("consented_at").eq("id", f.id).single()).data!.consented_at;
    expect(second).toBe(first);
    await expect(layoutAs(f.id)).resolves.toBeDefined();
  });

  it("an unconsented founder can render /access", async () => {
    const f = await createTestUser("founder", { teamId });
    const ctx = await ctxFromClient(await asUser(f.id));
    vi.mocked(getCtx).mockResolvedValue(ctx);
    await expect(FounderLayout({ children: null })).resolves.toBeDefined();
    await expect(AccessPage()).resolves.toBeDefined();
  });

  it("staff are not gated by consent", async () => {
    const s = await createTestUser("staff");
    await expect(layoutAs(s.id)).rejects.toThrow("REDIRECT:/staff");
  });

  it("a founder cannot set their own consented_at", async () => {
    const f = await createTestUser("founder", { teamId });
    const db = await asUser(f.id);
    await db.from("profiles").update({ consented_at: new Date().toISOString() }).eq("id", f.id);
    const row = (await admin.from("profiles").select("consented_at").eq("id", f.id).single()).data!;
    expect(row.consented_at).toBeNull();
  });

  it("consent page contains the three statements above", () => {
    render(<ConsentPage />);
    expect(screen.getByText("SIC and Keshif can see everything you log.")).toBeTruthy();
    expect(screen.getByText("Leaving data out can stop a gate from clearing.")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toContain(
      "Staff reads of your data are logged and you can see them.",
    );
    expect(screen.getByRole("link", { name: /you can see them/i }).getAttribute("href")).toBe("/access");
    expect(screen.getByText("Don't enter tax or immigration information.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I understand" })).toBeTruthy();
  });

  it("consent page says the hub runs no AI, and mentions no advisor or AI agent", () => {
    const { container } = render(<ConsentPage />);
    expect(screen.getByText("The hub runs no AI on your data.")).toBeTruthy();
    expect(container.textContent).not.toMatch(/advisor|AI agent/i);
  });

  it("consent page says what a connected AI app can do", () => {
    render(<ConsentPage />);
    expect(
      screen.getByText(
        "If you connect an AI app, it can read, change and delete your team's data, submit for a gate and ask SIC for a meeting, as you. You choose the app and you check its work.",
      ),
    ).toBeTruthy();
  });

  it("consent page says where recordings go and who reads transcripts", () => {
    render(<ConsentPage />);
    expect(
      screen.getByText(
        "Recordings are sent to Deepgram, using your team's own Deepgram account, to be turned into text. The audio is deleted once the transcript is saved. Only founders on your team can read transcripts.",
      ),
    ).toBeTruthy();
  });
});
