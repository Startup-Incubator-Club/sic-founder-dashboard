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
