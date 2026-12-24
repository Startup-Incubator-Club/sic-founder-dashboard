import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCohort, type SeedResult } from "../../scripts/seed";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import type { TeamData } from "@/lib/data/types";
import { submitForGate } from "@/lib/gates/submit";
import { adminClient, asUser } from "../db/helpers";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import { castVoteAction, recomputeResult } from "@/app/staff/review/[submissionId]/actions";
import ReviewPage from "@/app/staff/review/[submissionId]/page";
import FounderDetailPage from "@/app/staff/founder/[teamId]/page";
import StaffLayout from "@/app/staff/layout";
import StaffHome from "@/app/staff/page";
import { ReviewView } from "@/components/staff/ReviewView";
import { STANDING_QUESTIONS, SPEND_QUESTION } from "@/lib/gates/questions";
import { nudgeAction } from "@/app/staff/meeting-actions";
import { syncAllTeams } from "@/lib/signals/sync";
import { cohortRows } from "@/lib/staff/cohort";
import { reviewAdvisorCards } from "@/lib/staff/reviewCards";
import { getCtx } from "@/lib/supabase/server";

const admin = adminClient();
const as = vi.mocked(getCtx);

let seed: SeedResult;
const now = new Date();
const ctxFor = async (id: string): Promise<Ctx> => ctxFromClient(await asUser(id));
const auditWhat = async (teamId: string, reader?: string) => {
  let q = admin.from("audit_log").select("what, reader_id").eq("team_id", teamId);
  if (reader) q = q.eq("reader_id", reader);
  return ((await q).data ?? []).map((r) => r.what as string);
};

beforeAll(async () => {
  seed = await seedCohort({ now });
}, 120_000);

beforeEach(async () => {
  await admin.from("audit_log").delete().neq("id", "00000000-0000-0000-0000-000000000000");
  as.mockReset();
});

describe("cohortRows", () => {
  it("cohortRows flags the stalled team as stalled and the thin team as thin_data", async () => {
    const ctx = await ctxFor(seed.users.staffUser);
    const rows = await cohortRows(ctx, now);
    const by = Object.fromEntries(rows.map((r) => [r.teamId, r]));
    expect(rows).toHaveLength(6);
    expect(by[seed.teams.stalled].risk).toBe("stalled");
    expect(by[seed.teams.thin].risk).toBe("thin_data");
    expect(by[seed.teams.new].risk).toBe("thin_data");
    expect(by[seed.teams.strong].risk).toBe("ok");
    expect(by[seed.teams.strong].missing).toEqual([]);
    expect(by[seed.teams.strong].nextGate).toMatch(/2027/);
    expect(by[seed.teams.new].missing).toContain("Interviews with raw notes");
    expect(by[seed.teams.late].pace).toBeGreaterThan(0);
  });

  it("cohortRows leaves out a team the reviewer is conflicted on, and audits each read", async () => {
    const ctx = await ctxFor(seed.users.conflictedReviewer);
    const rows = await cohortRows(ctx, now);
    expect(rows.map((r) => r.teamId)).not.toContain(seed.teams.strong);
    expect(rows).toHaveLength(5);
    expect(await auditWhat(seed.teams.stalled, seed.users.conflictedReviewer)).toEqual(["cohort_summary"]);
    expect(await auditWhat(seed.teams.strong)).toEqual([]);
  });
});

describe("staff pages are closed to founders", () => {
  it("a founder cannot load /founder/[teamId] for any team (redirect)", async () => {
    as.mockResolvedValue(await ctxFor(seed.users.strong));
    for (const teamId of Object.values(seed.teams)) {
      await expect(
        FounderDetailPage({ params: Promise.resolve({ teamId }) }),
      ).rejects.toThrow("REDIRECT:/");
    }
    await expect(StaffLayout({ children: null })).rejects.toThrow("REDIRECT:/");
    await expect(StaffHome()).rejects.toThrow("REDIRECT:/");
    expect(await auditWhat(seed.teams.stalled)).toEqual([]);
  });

  it("sends a visitor with no session to /login", async () => {
    as.mockResolvedValue(null);
    await expect(StaffLayout({ children: null })).rejects.toThrow("REDIRECT:/login");
    await expect(
      FounderDetailPage({ params: Promise.resolve({ teamId: seed.teams.strong }) }),
    ).rejects.toThrow("REDIRECT:/login");
  });
});

describe("audit of staff reads", () => {
  it("opening founder detail as staff writes an audit row", async () => {
    as.mockResolvedValue(await ctxFor(seed.users.staffUser));
    await FounderDetailPage({ params: Promise.resolve({ teamId: seed.teams.stalled }) });
    expect(await auditWhat(seed.teams.stalled, seed.users.staffUser)).toEqual(["team_data"]);
  });

  it("founder detail is a 404 for a team the viewer cannot see, with no audit row", async () => {
    as.mockResolvedValue(await ctxFor(seed.users.conflictedReviewer));
    await expect(
      FounderDetailPage({ params: Promise.resolve({ teamId: seed.teams.strong }) }),
    ).rejects.toThrow("NOT_FOUND");
    expect(await auditWhat(seed.teams.strong)).toEqual([]);
  });

  it("the overview writes cohort_summary rows", async () => {
    as.mockResolvedValue(await ctxFor(seed.users.keshifUser));
    await StaffHome();
    expect(await auditWhat(seed.teams.thin, seed.users.keshifUser)).toEqual(["cohort_summary"]);
  });
});

describe("Needs a meeting (signals)", () => {
  // Runs before the review room below submits the strong team for Tier 2: order matters.
  const NIL = "00000000-0000-0000-0000-000000000000";
  const BANNED = /\b(ready|passed|cleared)\b/i;
  const meetingList = (page: string) =>
    /<section><h2>Needs a meeting<\/h2>[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
  const staffHtml = async (id: string) => {
    as.mockResolvedValue(await ctxFor(id));
    return renderToStaticMarkup(await StaffHome());
  };
  const active = async (team: string, trigger: string) =>
    (
      await admin
        .from("nudges")
        .select("*")
        .eq("team_id", team)
        .eq("trigger", trigger)
        .neq("state", "resolved")
    ).data ?? [];

  beforeEach(async () => {
    await admin.from("nudges").delete().neq("id", NIL);
  });

  it("cohortRows returns live signals per team", async () => {
    const rows = await cohortRows(await ctxFor(seed.users.staffUser), now);
    const by = Object.fromEntries(rows.map((r) => [r.teamId, r]));
    expect(by[seed.teams.stalled].signals.map((s) => s.trigger)).toContain("stalled");
    expect(by[seed.teams.strong].signals.map((s) => s.trigger)).toContain("checklist_complete");
    expect(by[seed.teams.strong].signals.map((s) => s.trigger)).not.toContain("stalled");
    expect(by[seed.teams.new].signals.map((s) => s.trigger)).not.toContain("stalled");
    for (const r of rows) expect(r.nudges).toEqual([]);
  });

  it("/staff shows the Needs a meeting list to staff with reason numbers and buttons", async () => {
    await syncAllTeams(now);
    for (const who of [seed.users.staffUser, seed.users.keshifUser]) {
      const list = meetingList(await staffHtml(who));
      expect(list).toContain("Needs a meeting");
      expect(list).toContain("Stalled Labs");
      expect(list).toMatch(/\d+ days? since last entry/);
      expect(list).toContain("Strong Co");
      expect(list).toMatch(/Tier 2 checklist: 3 of 3 items met/);
      expect(list).toContain("Acknowledge");
      expect(list).toContain("Snooze 7 days");
      expect(list).toContain("Booked");
      expect(list).not.toMatch(BANNED);
      // Default release mode is auto: no release button.
      expect(list).not.toContain("Release booking link");
    }
  });

  it("the Release booking link button shows only in staff release mode, on checklist_complete", async () => {
    vi.stubEnv("KESHIF_BOOKING_RELEASE", "staff");
    try {
      await syncAllTeams(now);
      const list = meetingList(await staffHtml(seed.users.staffUser));
      expect(list.match(/Release booking link/g)).toHaveLength(1);
      const strongCard = /Strong Co[\s\S]*?<\/article>/.exec(list)?.[0] ?? "";
      expect(strongCard).toContain("Release booking link");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("/staff hides the meeting list from reviewers", async () => {
    await syncAllTeams(now);
    for (const who of [seed.users.reviewerUser, seed.users.conflictedReviewer]) {
      const page = await staffHtml(who);
      expect(page).not.toContain("Needs a meeting");
      expect(page).not.toContain("Snooze 7 days");
    }
  });

  it("the meeting list writes no extra audit rows beyond cohort_summary", async () => {
    await syncAllTeams(now);
    await staffHtml(seed.users.staffUser);
    for (const team of Object.values(seed.teams)) {
      expect(await auditWhat(team, seed.users.staffUser)).toEqual(["cohort_summary"]);
    }
  });

  it("a live signal without a row shows as new since 6 AM, without buttons", async () => {
    const list = meetingList(await staffHtml(seed.users.staffUser));
    expect(list).toContain("Stalled Labs");
    expect(list).toContain("New since this morning&#x27;s 6 AM check");
    expect(list).not.toContain("<form");
    expect(list).not.toContain("Acknowledge");
  });

  it("a nudge whose condition cleared since the cron is hidden", async () => {
    await syncAllTeams(now);
    expect(await active(seed.teams.stalled, "stalled")).toHaveLength(1);
    const fresh = await admin
      .from("interviews")
      .insert({ team_id: seed.teams.stalled, held_on: now.toISOString().slice(0, 10), person: "Fresh (fake)", notes: "n" })
      .select("id")
      .single();
    expect(fresh.error).toBeNull();
    try {
      const list = meetingList(await staffHtml(seed.users.staffUser));
      expect(list).not.toMatch(/Stalled Labs[^<]*<\/strong><\/a>: stalled/);
      expect(list).not.toMatch(/Stalled Labs[\s\S]{0,200}since last entry/);
      // The row is still there until the next cron.
      expect(await active(seed.teams.stalled, "stalled")).toHaveLength(1);
    } finally {
      await admin.from("interviews").delete().eq("id", fresh.data!.id);
    }
  });

  it("founders cannot load the meeting list", async () => {
    as.mockResolvedValue(await ctxFor(seed.users.stalled));
    await expect(StaffHome()).rejects.toThrow("REDIRECT:/");
  });

  describe("nudgeAction", () => {
    const form = (fields: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) f.set(k, v);
      return f;
    };

    it("nudgeAction validates input and uses the session", async () => {
      await syncAllTeams(now);
      const [n] = await active(seed.teams.stalled, "stalled");
      as.mockResolvedValue(await ctxFor(seed.users.staffUser));
      expect((await nudgeAction({}, form({ nudgeId: "not-a-uuid", action: "acknowledge" }))).ok).toBe(false);
      expect((await nudgeAction({}, form({ nudgeId: n.id, action: "resolve" }))).ok).toBe(false);
      expect((await nudgeAction({}, form({ nudgeId: n.id }))).ok).toBe(false);
      expect((await active(seed.teams.stalled, "stalled"))[0].state).toBe("open");

      as.mockResolvedValue(await ctxFor(seed.users.stalled));
      await expect(nudgeAction({}, form({ nudgeId: n.id, action: "acknowledge" }))).rejects.toThrow("REDIRECT:/");
      as.mockResolvedValue(null);
      await expect(nudgeAction({}, form({ nudgeId: n.id, action: "acknowledge" }))).rejects.toThrow(
        "REDIRECT:/login",
      );
      // A reviewer reaches the database, which refuses.
      as.mockResolvedValue(await ctxFor(seed.users.reviewerUser));
      expect((await nudgeAction({}, form({ nudgeId: n.id, action: "acknowledge" }))).ok).toBe(false);
      expect((await active(seed.teams.stalled, "stalled"))[0].state).toBe("open");

      as.mockResolvedValue(await ctxFor(seed.users.staffUser));
      expect((await nudgeAction({}, form({ nudgeId: n.id, action: "acknowledge" }))).ok).toBe(true);
      expect((await active(seed.teams.stalled, "stalled"))[0]).toMatchObject({
        state: "acknowledged",
        acted_by: seed.users.staffUser,
      });
    });

    it("nudgeAction ignores any team or user id in the form", async () => {
      await syncAllTeams(now);
      const [n] = await active(seed.teams.stalled, "stalled");
      as.mockResolvedValue(await ctxFor(seed.users.keshifUser));
      const res = await nudgeAction(
        {},
        form({
          nudgeId: n.id,
          action: "snooze",
          teamId: seed.teams.strong,
          userId: seed.users.staffUser,
          acted_by: seed.users.staffUser,
          days: "365",
        }),
      );
      expect(res.ok).toBe(true);
      const after = (await active(seed.teams.stalled, "stalled"))[0];
      expect(after.state).toBe("snoozed");
      expect(after.acted_by).toBe(seed.users.keshifUser);
      expect(Date.parse(after.snoozed_until) - Date.now()).toBeLessThan(7 * 86_400_000 + 5 * 60_000);
      expect(Date.parse(after.snoozed_until) - Date.now()).toBeGreaterThan(7 * 86_400_000 - 5 * 60_000);
      // The strong team's nudges are untouched.
      for (const x of (await admin.from("nudges").select("state").eq("team_id", seed.teams.strong)).data ?? []) {
        expect(x.state).toBe("open");
      }
    });
  });
});

describe("review room", () => {
  let submissionId: string;
  beforeAll(async () => {
    submissionId = (
      await submitForGate(await ctxFor(seed.users.strong), seed.teams.strong, 2)
    ).submissionId;
  });

  const votes = async () =>
    (await admin.from("gate_votes").select("id").eq("submission_id", submissionId)).data ?? [];
  const form = (over: Record<string, string>) => {
    const f = new FormData();
    f.set("submissionId", submissionId);
    f.set("value", "pass");
    f.set("reasons", "Clear evidence of demand.");
    for (const [k, v] of Object.entries(over)) f.set(k, v);
    return f;
  };

  it("review room lists the four standing questions", () => {
    const data: TeamData = {
      team: { id: "t", name: "Alpha", tier: 1, llc_formed: true, showcase_notes: null },
      interviews: [],
      experiments: [],
      metrics: [],
      decisions: [],
      spend: [{ id: "s", team_id: "t", amount_cents: 12900, what: "Hosting", outcome_bought: "A test" }],
    };
    const html = renderToStaticMarkup(
      <ReviewView
        teamName="Alpha"
        tier={2}
        submittedAt="2027-02-01T00:00:00Z"
        data={data}
        rubric={[{ key: "llc", label: "LLC formed", have: 1, need: 1, met: true }]}
        advisorCards={[]}
        decision={null}
        voteSlot={null}
        recomputeSlot={null}
      />,
    );
    expect(STANDING_QUESTIONS).toEqual([
      "After you deliver, who still has to do the work, the customer or you?",
      "Is the customer paying for access or for a finished result?",
      "Would they still get the value if they never logged in?",
      "When the result is wrong, who is accountable?",
    ]);
    for (const q of STANDING_QUESTIONS) expect(html).toContain(q);
    expect(html).toContain(SPEND_QUESTION);
    expect(SPEND_QUESTION).toBe("How has the founder spent their money so far, and what did it buy?");
    expect(html).toContain("$129.00");
  });

  describe("agent advice is sealed until a decision exists", () => {
    const frozen = (): TeamData => ({
      team: { id: "t", name: "Alpha", tier: 1, llc_formed: true, showcase_notes: null },
      interviews: [],
      experiments: [],
      metrics: [],
      decisions: [
        { id: "d1", team_id: "t", experiment_id: null, outcome: "persist", reason: null, advice_followed: "ignored", created_at: "2027-01-01T00:00:00Z" },
      ],
      spend: [],
    });
    const render = (decision: { result: "pass" | "sprint_again"; decidedAt: string } | null) =>
      renderToStaticMarkup(
        <ReviewView
          teamName="Alpha"
          tier={2}
          submittedAt="2027-02-01T00:00:00Z"
          data={frozen()}
          rubric={[]}
          advisorCards={[{ id: "c1", agent: "data_quality", claim: "SECRET-CLAIM-77", reasoning: "r", confidence: "low", cites: [] }]}
          decision={decision}
          voteSlot={null}
          recomputeSlot={null}
        />,
      );

    it("the loader gives no cards before a decision and the cards after", async () => {
      const ctx = await ctxFor(seed.users.staffUser);
      const sub = (await admin.from("gate_submissions").select("created_at").eq("id", submissionId).single()).data!;
      const ins = await admin.from("advisor_cards").insert({
        team_id: seed.teams.strong,
        batch_id: "00000000-0000-0000-0000-0000000000bb",
        agent: "data_quality",
        claim: "SEALED-CARD-CLAIM",
        reasoning: "r",
        confidence: "low",
        created_at: new Date(new Date(sub.created_at).getTime() - 60_000).toISOString(),
      });
      expect(ins.error).toBeNull();
      const snap = (await admin.from("gate_submissions").select("snapshot").eq("id", submissionId).single()).data!
        .snapshot as TeamData;
      const before = await reviewAdvisorCards(ctx, seed.teams.strong, sub.created_at, snap, false);
      expect(before).toEqual([]);
      const after = await reviewAdvisorCards(ctx, seed.teams.strong, sub.created_at, snap, true);
      expect(after.map((c) => c.claim)).toContain("SEALED-CARD-CLAIM");
    });

    it("the view hides cards and says why before a decision, and shows them after", () => {
      const before = render(null);
      expect(before).not.toContain("SECRET-CLAIM-77");
      expect(before).toContain("Agent advice is hidden until the committee decides.");
      expect(before).toContain("did not follow the advice");
      const after = render({ result: "pass", decidedAt: "2027-02-02T00:00:00Z" });
      expect(after).toContain("SECRET-CLAIM-77");
      expect(after).not.toContain("Agent advice is hidden");
    });
  });

  it("review room vote requires reasons", async () => {
    as.mockResolvedValue(await ctxFor(seed.users.staffUser));
    const empty = await castVoteAction({}, form({ reasons: "   " }));
    expect(empty.ok).toBe(false);
    expect(empty.message).toMatch(/reason/i);
    expect(await votes()).toHaveLength(0);
  });

  it("opening the review room as staff audits gate_snapshot, and the vote path shows readable errors", async () => {
    as.mockResolvedValue(await ctxFor(seed.users.staffUser));
    await ReviewPage({ params: Promise.resolve({ submissionId }) });
    expect(await auditWhat(seed.teams.strong, seed.users.staffUser)).toEqual(["gate_snapshot"]);

    const ok = await castVoteAction({}, form({}));
    expect(ok.ok).toBe(true);
    expect(await votes()).toHaveLength(1);
    const again = await castVoteAction({}, form({}));
    expect(again).toMatchObject({ ok: false, message: "You have already voted on this submission." });

    as.mockResolvedValue(await ctxFor(seed.users.conflictedReviewer));
    const conflicted = await castVoteAction({}, form({}));
    expect(conflicted.ok).toBe(false);
    expect(conflicted.message).toMatch(/not on the gate committee|cannot vote/);
    await expect(ReviewPage({ params: Promise.resolve({ submissionId }) })).rejects.toThrow("NOT_FOUND");
  });

  it("only staff can recompute the result, and doing it twice is safe", async () => {
    as.mockResolvedValue(await ctxFor(seed.users.keshifUser));
    const denied = await recomputeResult({}, form({}));
    expect(denied.ok).toBe(false);

    as.mockResolvedValue(await ctxFor(seed.users.staffUser));
    expect((await recomputeResult({}, form({}))).ok).toBe(true);
    expect((await recomputeResult({}, form({}))).ok).toBe(true);
    const dec = await admin.from("gate_decisions").select("id").eq("submission_id", submissionId);
    expect(dec.data?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
