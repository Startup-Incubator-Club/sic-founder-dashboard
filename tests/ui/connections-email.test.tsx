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

import ConnectionsPage from "@/app/(founder)/(gated)/connections/page";
import {
  createEmailAddressAction,
  disconnectEmailAction,
  dismissEmailConfirmationAction,
  rotateEmailAddressAction,
} from "@/app/(founder)/(gated)/connections/email-actions";
import { EmailForwardingCard, ShowAddressOnce } from "@/app/(founder)/(gated)/connections/EmailForm";
import { ctxFromClient } from "@/lib/data/ctx";
import { parseRecipient } from "@/lib/intake/email/address";
import { EMAIL_CONSENT_V1, EMAIL_CONSENT_VERSION, EMAIL_OTHERS_NOTICE } from "@/lib/intake/email/consent";
import { teamForToken } from "@/lib/intake/email/receive";
import { getCtx } from "@/lib/supabase/server";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";
import { makeTeam, type TeamSetup } from "../intake/granolaFixtures";

const DOMAIN = "in.sic.example";
const admin = adminClient();
const html = (el: unknown) => renderToStaticMarkup(el as ReactElement);
let team: TeamSetup;

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const tokenOf = (address: string) => parseRecipient([address], DOMAIN)!;

async function create(): Promise<string> {
  const r = await createEmailAddressAction({}, form({ consent: EMAIL_CONSENT_VERSION }));
  if (!r.ok || !r.address) throw new Error(r.message);
  return r.address;
}

beforeEach(async () => {
  vi.stubEnv("INBOUND_EMAIL_MODE", "fake");
  vi.stubEnv("INBOUND_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("VERCEL", "");
  await resetDb();
  team = await makeTeam("Email UI Team");
  vi.mocked(getCtx).mockResolvedValue(team.ctx);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("email consent text", () => {
  it("is versioned and says what to forward, what is dropped, who reads it and who sees confirmed entries", () => {
    expect(EMAIL_CONSENT_VERSION).toBe("email-v1");
    expect(EMAIL_CONSENT_V1).toContain(EMAIL_OTHERS_NOTICE);
    const all = EMAIL_CONSENT_V1.join(" ");
    expect(all).toMatch(/customers/);
    expect(all).toMatch(/receipts/);
    expect(all).toMatch(/Everything else is dropped/);
    expect(all).toMatch(/AI provider/);
    expect(all).toMatch(/Only your team sees drafts/);
    expect(all).toMatch(/SIC staff, the Keshif partner and reviewers/);
    expect(EMAIL_OTHERS_NOTICE).toMatch(/other people's sensitive information/);
  });
});

describe("/connections Email forwarding card", { timeout: 60_000 }, () => {
  it("off: not available, no create button", async () => {
    vi.stubEnv("INBOUND_EMAIL_MODE", "");
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("<h2>Email forwarding</h2>");
    expect(page).toContain("Email forwarding is not switched on for the pilot.");
    expect(page).not.toContain("Create my address");
  });

  it("not set up: the consent text and the create button", async () => {
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("Not set up.");
    expect(page).toContain("Create my address");
    expect(page).toContain(`value="${EMAIL_CONSENT_VERSION}"`);
  });

  it("the address is shown once: in the action's answer, never on the page, and only its hash is stored", async () => {
    const r = await createEmailAddressAction({}, form({ consent: EMAIL_CONSENT_VERSION }));
    expect(r).toMatchObject({ ok: true, message: "Here is your address." });
    const address = r.address!;
    expect(address).toMatch(/^t-[a-z2-7]{32}@in\.sic\.example$/);
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("<strong>On.</strong>");
    expect(page).toContain("Rotate address");
    expect(page).toContain("Turn off email forwarding");
    expect(page).not.toContain(tokenOf(address));
    const { data } = await admin.from("inbound_addresses").select("token_hash");
    expect(JSON.stringify(data)).not.toContain(tokenOf(address));
    // A second create is refused and returns no address.
    const again = await createEmailAddressAction({}, form({ consent: EMAIL_CONSENT_VERSION }));
    expect(again).toMatchObject({ ok: false });
    expect(again.address).toBeUndefined();
  });

  it("the once-only panel shows the address with a copy button and the warning", () => {
    const out = html(<ShowAddressOnce address={`t-${"a".repeat(32)}@${DOMAIN}`} />);
    expect(out).toContain(`t-${"a".repeat(32)}@${DOMAIN}`);
    expect(out).toContain("Copy address");
    expect(out).toContain("only time it is shown");
  });

  it("the create form lists every consent line", () => {
    const out = html(
      <EmailForwardingCard live={false} on consent={EMAIL_CONSENT_V1} consentVersion={EMAIL_CONSENT_VERSION} details={null} />,
    );
    for (const line of EMAIL_CONSENT_V1) expect(out).toContain(line.replace(/'/g, "&#x27;"));
  });

  it("create needs the consent tick", async () => {
    const r = await createEmailAddressAction({}, form({}));
    expect(r).toMatchObject({ ok: false, message: "Tick the box to agree before creating your address." });
    expect((await admin.from("inbound_addresses").select("id")).data).toEqual([]);
  });

  it("rotate needs the tick, returns a new address once, and the old one stops matching", async () => {
    const first = await create();
    expect(await rotateEmailAddressAction({}, form({}))).toMatchObject({ ok: false, message: "Tick the box to confirm." });
    const r = await rotateEmailAddressAction({}, form({ confirm: "yes" }));
    expect(r.ok).toBe(true);
    expect(r.address).toBeDefined();
    expect(r.address).not.toBe(first);
    expect(await teamForToken(admin, tokenOf(first))).toBeNull();
    expect(await teamForToken(admin, tokenOf(r.address!))).toBe(team.teamId);
    const page = html(await ConnectionsPage({}));
    expect(page).not.toContain(tokenOf(r.address!));
    expect(page).toContain("Address rotated");
  });

  it("disconnect revokes the address, deletes pending email drafts and confirmations", async () => {
    const address = await create();
    await admin.from("intake_drafts").insert({
      team_id: team.teamId,
      kind: "spend",
      source: "email",
      source_item_id: "email-1",
      proposed: { amount_cents: 100, what: "x", outcome_bought: null },
      quotes: ["Amount paid: $1.00"],
    });
    await admin.from("inbound_confirmations").insert({ team_id: team.teamId, confirmation_code: "123456789", authenticated: false });
    expect(await disconnectEmailAction({}, form({}))).toMatchObject({ ok: false });
    const r = await disconnectEmailAction({}, form({ confirm: "yes" }));
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/1 unconfirmed draft from email deleted/);
    expect(await teamForToken(admin, tokenOf(address))).toBeNull();
    expect((await admin.from("intake_drafts").select("id").eq("team_id", team.teamId)).data).toEqual([]);
    expect((await admin.from("inbound_confirmations").select("id").eq("team_id", team.teamId)).data).toEqual([]);
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("Not set up.");
    // Turning it on again works and gives a fresh address.
    expect(tokenOf(await create())).not.toBe(tokenOf(address));
  });

  it("shows a Gmail confirmation: code always, link only when authenticated; Done removes it", async () => {
    await create();
    const link = "https://mail-settings.google.com/mail/vf-abc-123";
    const ins = await admin
      .from("inbound_confirmations")
      .insert([
        { team_id: team.teamId, confirmation_code: "123456789", confirm_url: link, requester: "a@gmail.com", authenticated: true },
        { team_id: team.teamId, confirmation_code: "555666777", requester: "b@gmail.com", authenticated: false },
      ])
      .select("id, confirmation_code");
    expect(ins.error).toBeNull();
    const page = html(await ConnectionsPage({}));
    expect(page).toContain("123456789");
    expect(page).toContain("555666777");
    expect(page).toContain(`href="${link}"`);
    expect(page.match(/Confirm in Gmail/g)).toHaveLength(1);
    expect(page).toContain("could not verify this message came from Google");
    // The requesting Gmail address is shown prominently with the warning, on every confirmation.
    expect(page).toContain('<strong class="address">a@gmail.com</strong>');
    expect(page).toContain('<strong class="address">b@gmail.com</strong>');
    expect(page.match(/Only confirm if this is your own Gmail address\./g)).toHaveLength(2);

    const id = ins.data!.find((c) => c.confirmation_code === "123456789")!.id;
    expect((await dismissEmailConfirmationAction({}, form({ id }))).ok).toBe(true);
    expect(html(await ConnectionsPage({}))).not.toContain("123456789");
    expect((await dismissEmailConfirmationAction({}, form({ id: "nope" }))).ok).toBe(false);
  });

  it("another team's confirmations and status are not shown, and cannot be dismissed", async () => {
    const other = await makeTeam("Other");
    const ins = await admin
      .from("inbound_confirmations")
      .insert({ team_id: other.teamId, confirmation_code: "999888777", authenticated: false })
      .select("id")
      .single();
    await create();
    const page = html(await ConnectionsPage({}));
    expect(page).not.toContain("999888777");
    await dismissEmailConfirmationAction({}, form({ id: ins.data!.id }));
    expect((await admin.from("inbound_confirmations").select("id").eq("team_id", other.teamId)).data).toHaveLength(1);
  });

  it("staff calling the actions are redirected and nothing is stored", async () => {
    const staff = await createTestUser("staff", { teamId: team.teamId });
    vi.mocked(getCtx).mockResolvedValue(await ctxFromClient(await asUser(staff.id)));
    await expect(createEmailAddressAction({}, form({ consent: EMAIL_CONSENT_VERSION }))).rejects.toThrow("REDIRECT:/staff");
    await expect(rotateEmailAddressAction({}, form({ confirm: "yes" }))).rejects.toThrow("REDIRECT:/staff");
    expect((await admin.from("inbound_addresses").select("id")).data).toEqual([]);
  });

  it("a founder who has not accepted the consent screen cannot create an address", async () => {
    await admin.from("profiles").update({ consented_at: null }).eq("id", team.founderId);
    const r = await createEmailAddressAction({}, form({ consent: EMAIL_CONSENT_VERSION }));
    expect(r.ok).toBe(false);
    expect((await admin.from("inbound_addresses").select("id")).data).toEqual([]);
  });

  it("INBOUND_EMAIL_DOMAIN unset: create fails closed and stores nothing", async () => {
    vi.stubEnv("INBOUND_EMAIL_DOMAIN", "");
    const r = await createEmailAddressAction({}, form({ consent: EMAIL_CONSENT_VERSION }));
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(/not set up to receive email/);
    expect((await admin.from("inbound_addresses").select("id")).data).toEqual([]);
  });
});
