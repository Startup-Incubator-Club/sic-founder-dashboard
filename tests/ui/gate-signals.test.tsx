import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCohort, type SeedResult } from "../../scripts/seed";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { pacificToday } from "@/lib/dates";
import { submitForGate } from "@/lib/gates/submit";
import { adminClient, asUser, createTestUser } from "../db/helpers";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
// The home page keeps the cohort medians in Next's cache, which only exists in a running server.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import GatePage from "@/app/(founder)/(gated)/gate/page";
import { requestMeetingAction } from "@/app/(founder)/(gated)/gate/meeting-actions";
import HomePage from "@/app/(founder)/(gated)/page";
import StaffHome from "@/app/staff/page";
import { accessWhat } from "@/lib/data/accessLog";
import { ASK_COOLDOWN, shortDate } from "@/lib/signals/labels";
import { syncAllTeams } from "@/lib/signals/sync";
import { getCtx, serverClient } from "@/lib/supabase/server";

const ELIGIBLE = "Checklist complete. You are eligible for committee review. Submitting is your call.";
const BANNED = /\b(ready|passed|cleared)\b/i;
const NIL = "00000000-0000-0000-0000-000000000000";

const admin = adminClient();
const as = vi.mocked(getCtx);
let seed: SeedResult;
const now = new Date();

const ctxFor = async (id: string): Promise<Ctx> => ctxFromClient(await asUser(id));
const signIn = async (id: string) => {
  const ctx = await ctxFor(id);
  as.mockResolvedValue(ctx);
  vi.mocked(serverClient).mockResolvedValue(ctx.db as never);
  return ctx;
};
const html = (el: unknown) => renderToStaticMarkup(el as ReactElement);
const gateHtml = async (founder: string) => {
  await signIn(founder);
  return html(await GatePage());
};
const founderSignals = (page: string) =>
  /<section><h2>What SIC sees about your team<\/h2>[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
const meetingList = (page: string) =>
  /<section><h2>Needs a meeting<\/h2>[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
const nudges = async (team: string) =>
  (await admin.from("nudges").select("*").eq("team_id", team).neq("state", "resolved")).data ?? [];

beforeAll(async () => {
  seed = await seedCohort({ now });
}, 120_000);

beforeEach(async () => {
  as.mockReset();
  vi.mocked(serverClient).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await admin.from("nudges").delete().neq("id", NIL);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("founder /gate prompt and booking link", () => {
  it("/gate shows the exact eligibility text when the checklist is complete and nothing is pending", async () => {
    const page = await gateHtml(seed.users.strong);
    expect(page).toContain(ELIGIBLE);
    expect(page).toContain("Ask SIC for a meeting");
    // A team whose checklist is not complete gets no prompt, but still the Ask button.
    const stalled = await gateHtml(seed.users.stalled);
    expect(stalled).not.toContain(ELIGIBLE);
    expect(stalled).toContain("Ask SIC for a meeting");
  });

  it("/gate shows the booking link with prefill in auto mode", async () => {
    vi.stubEnv("KESHIF_BOOKING_URL", "https://calendly.com/k/30");
    vi.stubEnv("KESHIF_BOOKING_RELEASE", "");
    const page = await gateHtml(seed.users.strong);
    const a = /<a[^>]*href="(https:\/\/calendly\.com\/k\/30[^"]*)"[^>]*>/.exec(page);
    expect(a, "booking link").not.toBeNull();
    const href = a![1].replace(/&amp;/g, "&");
    expect(href).toContain("name=");
    expect(href).toContain("email=strong%40example.com");
    expect(a![0]).toContain('rel="noopener noreferrer"');
    expect(a![0]).toContain('target="_blank"');
    // Not shown to a team whose checklist is incomplete.
    expect(await gateHtml(seed.users.stalled)).not.toContain("calendly.com/k/30");
  });

  it("/gate hides the booking link in staff mode until released", async () => {
    vi.stubEnv("KESHIF_BOOKING_URL", "https://calendly.com/k/30");
    vi.stubEnv("KESHIF_BOOKING_RELEASE", "staff");
    expect(await gateHtml(seed.users.strong)).not.toContain("calendly.com/k/30");

    await syncAllTeams(now);
    const cc = (await nudges(seed.teams.strong)).find((n) => n.trigger === "checklist_complete");
    expect(cc, "the cron opened checklist_complete for the strong team").toBeDefined();
    expect(await gateHtml(seed.users.strong)).not.toContain("calendly.com/k/30");

    const staff = await ctxFor(seed.users.staffUser);
    const r = await staff.db.rpc("act_on_nudge", { nudge: cc!.id, action: "release_booking" });
    expect(r.error).toBeNull();
    expect(await gateHtml(seed.users.strong)).toContain("calendly.com/k/30");
  });

  it("/gate shows no booking link when KESHIF_BOOKING_URL is unset", async () => {
    vi.stubEnv("KESHIF_BOOKING_URL", "");
    const page = await gateHtml(seed.users.strong);
    expect(page).toContain(ELIGIBLE);
    expect(page).not.toContain("Book time with the Keshif partner");
    vi.stubEnv("KESHIF_BOOKING_URL", "http://calendly.com/k/30");
    expect(await gateHtml(seed.users.strong)).not.toContain("Book time with the Keshif partner");
  });

  it("a non-calendar host gets the plain link without the founder's details", async () => {
    vi.stubEnv("KESHIF_BOOKING_URL", "https://book.example.com/keshif");
    const page = await gateHtml(seed.users.strong);
    expect(page).toContain('href="https://book.example.com/keshif"');
    expect(page).not.toContain("strong%40example.com");
  });
});

describe("Ask SIC for a meeting", () => {
  it("requestMeetingAction creates one meeting_requested nudge for the session's team", async () => {
    await signIn(seed.users.stalled);
    const form = new FormData();
    form.set("teamId", seed.teams.strong);
    form.set("userId", seed.users.strong);
    const first = await requestMeetingAction({}, form);
    expect(first.ok).toBe(true);
    expect(first.message).toMatch(/^Sent\./);
    const mine = (await nudges(seed.teams.stalled)).filter((n) => n.trigger === "meeting_requested");
    expect(mine).toHaveLength(1);
    expect(mine[0].requested_by).toBe(seed.users.stalled);
    expect((await nudges(seed.teams.strong)).filter((n) => n.trigger === "meeting_requested")).toEqual([]);

    const second = await requestMeetingAction({}, form);
    expect(second.ok).toBe(true);
    expect(second.message).toMatch(/^You already asked on [A-Z][a-z]{2} \d{1,2}\. SIC staff have it\.$/);
    expect((await nudges(seed.teams.stalled)).filter((n) => n.trigger === "meeting_requested")).toHaveLength(1);

    // The founder sees their own request on /gate.
    expect(founderSignals(await gateHtml(seed.users.stalled))).toContain("You asked for a meeting today.");
  });

  it("an open request from days ago is reported with its date, not as 'the last 24 hours'", async () => {
    const asked = new Date(now.getTime() - 5 * 86_400_000);
    const ins = await admin
      .from("nudges")
      .insert({
        team_id: seed.teams.stalled,
        trigger: "meeting_requested",
        requested_by: seed.users.stalled,
        created_at: asked.toISOString(),
      })
      .select("id")
      .single();
    expect(ins.error).toBeNull();
    await signIn(seed.users.stalled);
    const res = await requestMeetingAction({}, new FormData());
    expect(res.ok).toBe(true);
    expect(res.message).toBe(`You already asked on ${shortDate(asked.toISOString())}. SIC staff have it.`);
    expect(res.message).not.toMatch(/24 hours/);
    const mine = (await nudges(seed.teams.stalled)).filter((n) => n.trigger === "meeting_requested");
    expect(mine.map((n) => n.id)).toEqual([ins.data!.id]);
  });

  it("a request closed less than 24 hours ago gets the cooldown text", async () => {
    await signIn(seed.users.stalled);
    expect((await requestMeetingAction({}, new FormData())).message).toMatch(/^Sent\./);
    const [req] = (await nudges(seed.teams.stalled)).filter((n) => n.trigger === "meeting_requested");
    const staff = await ctxFor(seed.users.staffUser);
    expect((await staff.db.rpc("act_on_nudge", { nudge: req.id, action: "booked" })).error).toBeNull();

    await signIn(seed.users.stalled);
    const res = await requestMeetingAction({}, new FormData());
    expect(res.ok).toBe(true);
    expect(res.message).toBe(ASK_COOLDOWN);
    expect(res.message).not.toMatch(/already asked on/);
    expect((await nudges(seed.teams.stalled)).filter((n) => n.trigger === "meeting_requested")).toEqual([]);
  });

  it("requestMeetingAction redirects staff and anonymous callers", async () => {
    for (const who of [seed.users.staffUser, seed.users.keshifUser, seed.users.reviewerUser]) {
      await signIn(who);
      await expect(requestMeetingAction({}, new FormData())).rejects.toThrow("REDIRECT:/staff");
    }
    as.mockResolvedValue(null);
    await expect(requestMeetingAction({}, new FormData())).rejects.toThrow("REDIRECT:/login");
    expect((await admin.from("nudges").select("id")).data).toEqual([]);
  });

  it("a founder who has not accepted consent cannot open a request", async () => {
    // `new` has not consented in the seed; the database refuses even without the gated layout.
    await signIn(seed.users.new);
    const res = await requestMeetingAction({}, new FormData());
    expect(res.ok).toBe(false);
    expect(await nudges(seed.teams.new)).toEqual([]);
  });
});

describe("founder visibility", () => {
  it("founders see the same signals and numbers staff see", async () => {
    const gate = founderSignals(await gateHtml(seed.users.stalled));
    const founderDays = /(\d+) days? since your last entry/.exec(gate)?.[1];
    expect(founderDays, "stalled signal on /gate").toBeDefined();

    await signIn(seed.users.staffUser);
    const list = meetingList(html(await StaffHome()));
    const staffDays = /Stalled Labs[\s\S]*?(\d+) days? since last entry/.exec(list)?.[1];
    expect(staffDays, "stalled signal on /staff").toBeDefined();
    expect(founderDays).toBe(staffDays);
  });

  it("founder home shows a one-line notice only when a signal exists", async () => {
    await signIn(seed.users.stalled);
    const stalled = html(await HomePage());
    // No nudge row yet (beforeEach deleted them): the live signal joins the list at 6 AM.
    expect(stalled).toMatch(/Goes on SIC&#x27;s list at 6 AM: [^<]*stalled[^<]*\. See Gate\./);
    expect(stalled).toContain('href="/gate"');

    // A fresh, healthy team past every gate day window: tier 4, so the next tier (5) has no
    // gate day, its checklist is incomplete, and it logged today. No signal on any date.
    const team = (
      await admin.from("teams").insert({ name: "Healthy Fixture", tier: 4 }).select("id").single()
    ).data!.id as string;
    const f = await createTestUser("founder", { teamId: team });
    await admin.from("profiles").update({ consented_at: now.toISOString() }).eq("id", f.id);
    await admin
      .from("interviews")
      .insert({ team_id: team, held_on: pacificToday(now), person: "P (fake)", notes: "n" });
    try {
      await signIn(f.id);
      const healthy = html(await HomePage());
      expect(healthy).not.toContain("See Gate.");
      expect(founderSignals(await gateHtml(f.id))).toContain(
        "SIC is not being told anything about your team right now.",
      );
    } finally {
      await admin.from("teams").delete().eq("id", team);
    }
  });

  it("the home notice does not claim SIC was told about a signal with no nudge row yet", async () => {
    // beforeEach deleted every nudge: the stalled signal is live only, as on /gate.
    await signIn(seed.users.stalled);
    const notice = /<p class="notice" role="status">[\s\S]*?<\/p>/.exec(html(await HomePage()))?.[0] ?? "";
    expect(notice).toContain("Goes on SIC&#x27;s list at 6 AM: stalled.");
    expect(notice).not.toMatch(/has been told|On SIC&#x27;s list about your team/);
    expect(founderSignals(await gateHtml(seed.users.stalled))).toContain("Goes on SIC&#x27;s list at 6 AM");

    // After the cron writes the row, the notice says it is on the list.
    await syncAllTeams(now);
    await signIn(seed.users.stalled);
    const after = /<p class="notice" role="status">[\s\S]*?<\/p>/.exec(html(await HomePage()))?.[0] ?? "";
    expect(after).toContain("On SIC&#x27;s list about your team: stalled.");
    expect(after).not.toContain("6 AM");
  });

  it("/gate still renders the checklist and submit form when the nudge reads fail", async () => {
    const realFetch = globalThis.fetch;
    const urlOf = (input: unknown) => (input instanceof Request ? input.url : String(input));
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      /\/rest\/v1\/nudges\b/.test(urlOf(input))
        ? Promise.resolve(
            new Response(JSON.stringify({ code: "XX000", message: "nudges down (test)" }), {
              status: 500,
              headers: { "content-type": "application/json" },
            }),
          )
        : realFetch(input, init),
    );
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    let page = "";
    try {
      page = await gateHtml(seed.users.strong);
    } finally {
      vi.mocked(globalThis.fetch).mockRestore();
    }
    expect(page).toContain("<h2>Checklist</h2>");
    expect(page).toContain("<h2>Ask for review</h2>");
    expect(page).toContain(ELIGIBLE);
    expect(founderSignals(page)).toContain("could not be loaded");
    expect(founderSignals(page)).not.toContain("SIC is not being told anything");
    expect(err.mock.calls.flat().join(" ")).toMatch(/signals failed/);
    // The submit form is on the page (the submit action itself reads no nudges).
    expect(page).toContain("Submit for Tier 2 review");
    expect(page).not.toMatch(/<button type="submit" disabled="">Submit for Tier 2/);
  });

  it("/access labels", () => {
    expect(accessWhat("meeting_digest")).toBe("Was named in the daily meeting email");
    expect(accessWhat("cohort_summary")).toBe("Saw the team in the cohort overview and meeting list");
  });

  it("wording on rendered pages", async () => {
    await signIn(seed.users.strong);
    await requestMeetingAction({}, new FormData());
    await syncAllTeams(now);
    for (const founder of [seed.users.strong, seed.users.stalled, seed.users.thin, seed.users.late]) {
      const section = founderSignals(await gateHtml(founder));
      expect(section).not.toBe("");
      expect(section).not.toMatch(BANNED);
    }
    const strongGate = await gateHtml(seed.users.strong);
    const prompt = /<div class="card gate-eligible">[\s\S]*?Checklist complete\.[\s\S]*?<\/div>/.exec(strongGate)?.[0] ?? "";
    expect(prompt).not.toBe("");
    expect(prompt).not.toMatch(BANNED);

    await signIn(seed.users.staffUser);
    const list = meetingList(html(await StaffHome()));
    expect(list).toContain("Strong Co");
    expect(list).not.toMatch(BANNED);
  });
});

describe("after a submission", () => {
  it("/gate hides the prompt while a submission is waiting", async () => {
    vi.stubEnv("KESHIF_BOOKING_URL", "https://calendly.com/k/30");
    await submitForGate(await ctxFor(seed.users.strong), seed.teams.strong, 2);
    const page = await gateHtml(seed.users.strong);
    expect(page).not.toContain(ELIGIBLE);
    expect(page).not.toContain("calendly.com/k/30");
    expect(founderSignals(page)).not.toContain("checklist complete");
    // The Ask button stays (S5: always shown).
    expect(page).toContain("Ask SIC for a meeting");
  });
});
