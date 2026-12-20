import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NudgeRow } from "@/lib/data/types";
import { buildDigest, sendDigest } from "@/lib/signals/digest";
import { DIGEST_MAX_RECIPIENTS } from "@/lib/signals/limits";
import { adminClient, createTestUser, resetDb } from "../db/helpers";

const SITE = "https://sic.example";
const NIL = "00000000-0000-0000-0000-000000000000";
const NOTE = "Fake interview: she said the spreadsheet breaks every Friday";

const row = (team_id: string, trigger: NudgeRow["trigger"], over: Partial<NudgeRow> = {}): NudgeRow => ({
  id: `${team_id}-${trigger}`,
  team_id,
  trigger,
  state: "open",
  facts: {},
  snoozed_until: null,
  booking_released_at: null,
  requested_by: null,
  acted_by: null,
  acted_at: null,
  created_at: "2027-02-01T14:00:00Z",
  updated_at: "2027-02-01T14:00:00Z",
  resolved_at: null,
  resolved_reason: null,
  ...over,
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("buildDigest (pure)", () => {
  beforeEach(() => {
    vi.stubEnv("SITE_URL", SITE);
  });

  const names = { "team-s": "Stalled Labs", "team-c": "Strong Co", "team-l": "Late Bloom Co" };

  it("buildDigest lists team names and trigger labels with one /staff link", () => {
    const d = buildDigest(
      [
        row("team-s", "stalled", { facts: { days_since_last_entry: 16 } }),
        row("team-c", "checklist_complete", { facts: { tier: 2, met: 3, total: 3, days_to_gate: 31 } }),
        row("team-l", "meeting_requested", { facts: {} }),
      ],
      names,
    )!;
    expect(d).not.toBeNull();
    expect(d.subject).toBe("SIC: 3 teams on the meeting list");
    expect(d.text).toContain("Stalled Labs: stalled");
    expect(d.text).toContain("Strong Co: checklist complete");
    expect(d.text).toContain("Late Bloom Co: asked for a meeting");
    expect(d.text).toContain(`${SITE}/staff`);
    expect(d.text.split(`${SITE}/`).length - 1).toBe(1);
    expect(d.text).not.toContain("/staff/founder/");
    expect(d.text).not.toMatch(/https?:\/\/(?!sic\.example\/staff\b)/);
  });

  it("the digest carries no numbers from facts and no founder text", () => {
    const d = buildDigest(
      [
        row("team-s", "stalled", { facts: { days_since_last_entry: 16 } }),
        row("team-c", "gate_soon", { facts: { tier: 2, days_to_gate: 9, missing: 2, total: 3 } }),
      ],
      names,
    )!;
    expect(d.text).not.toContain("16");
    expect(d.text).not.toMatch(/\d/);
    expect(d.text).not.toContain(NOTE);
    // The only number anywhere is the team count in the subject.
    expect(d.subject.match(/\d+/g)).toEqual(["2"]);
    expect(d.subject).toBe("SIC: 2 teams on the meeting list");
  });

  it("only open nudges are listed", () => {
    const d = buildDigest(
      [
        row("team-s", "stalled"),
        row("team-c", "checklist_complete", { state: "acknowledged" }),
        row("team-l", "gate_soon", { state: "snoozed", snoozed_until: "2027-02-08T00:00:00Z" }),
        row("team-l", "meeting_requested", { state: "booked" }),
      ],
      names,
    )!;
    expect(d.text).toContain("Stalled Labs");
    expect(d.text).not.toContain("Strong Co");
    expect(d.text).not.toContain("Late Bloom Co");
    expect(d.subject).toBe("SIC: 1 team on the meeting list");
  });

  it("buildDigest returns null when there are no open nudges", () => {
    expect(buildDigest([], names)).toBeNull();
    expect(buildDigest([row("team-s", "stalled", { state: "acknowledged" })], names)).toBeNull();
  });
});

describe("sendDigest (local DB, fake or stubbed email)", () => {
  const admin = adminClient();
  let teamS: string;
  let teamC: string;
  let teamQ: string;
  let staffIds: string[] = [];
  let staffEmails: string[] = [];
  let keshifEmail: string;
  let reviewerEmail: string;
  const now = new Date("2027-02-10T14:00:00Z"); // 6 AM Pacific

  beforeAll(async () => {
    await resetDb();
    const mk = async (name: string) =>
      (await admin.from("teams").insert({ name }).select("id").single()).data!.id as string;
    teamS = await mk("Stalled Labs");
    teamC = await mk("Strong Co");
    teamQ = await mk("Quiet Co");
    await admin
      .from("interviews")
      .insert({ team_id: teamS, held_on: "2027-01-20", person: "P (fake)", notes: NOTE, quotes: NOTE });
    staffIds = [];
    staffEmails = [];
    for (let i = 0; i < 7; i++) {
      const u = await createTestUser("staff", { name: `Staff ${i}` });
      staffIds.push(u.id);
      staffEmails.push(u.email);
    }
    keshifEmail = (await createTestUser("keshif")).email;
    reviewerEmail = (await createTestUser("reviewer")).email;
  }, 60_000);

  beforeEach(async () => {
    vi.stubEnv("SITE_URL", SITE);
    await admin.from("nudges").delete().neq("id", NIL);
    await admin.from("nudge_digests").delete().gte("sent_on", "1900-01-01");
    await admin.from("audit_log").delete().neq("id", NIL);
    const ins = await admin.from("nudges").insert([
      { team_id: teamS, trigger: "stalled", facts: { days_since_last_entry: 16 }, state: "open" },
      { team_id: teamC, trigger: "checklist_complete", facts: { tier: 2, met: 3, total: 3, days_to_gate: 22 }, state: "open" },
      { team_id: teamQ, trigger: "stalled", facts: { days_since_last_entry: 40 }, state: "acknowledged" },
    ]);
    expect(ins.error).toBeNull();
  });

  const realFetch = globalThis.fetch;
  const urlOf = (input: unknown) => (input instanceof Request ? input.url : String(input));
  /** Stubs only Resend; Supabase calls go through (the Supabase client uses global fetch too). */
  const stubResend = (status: () => number) =>
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      urlOf(input).startsWith("https://api.resend.com/")
        ? Promise.resolve(new Response("{}", { status: status() }))
        : realFetch(input, init),
    );
  const resendCalls = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.filter((c) => urlOf(c[0]).startsWith("https://api.resend.com/"));

  const fakeSends = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("[email:fake]"));

  it("fake mode logs instead of sending", async () => {
    vi.stubEnv("EMAIL_MODE", "");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await sendDigest(now);
    expect(res).toEqual({ sent: DIGEST_MAX_RECIPIENTS, recipients: DIGEST_MAX_RECIPIENTS, failed: 0 });
    expect(resendCalls(fetchSpy)).toEqual([]);
    expect(fakeSends(log).length).toBe(DIGEST_MAX_RECIPIENTS);
  });

  it("recipients are staff profiles only, capped at DIGEST_MAX_RECIPIENTS", async () => {
    expect(DIGEST_MAX_RECIPIENTS).toBe(5);
    vi.stubEnv("EMAIL_MODE", "");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await sendDigest(now);
    const sends = fakeSends(log);
    expect(sends).toHaveLength(5);
    const to = sends.map((l) => /to=(\S+)/.exec(l)![1]);
    expect(new Set(to).size).toBe(5);
    for (const t of to) expect(staffEmails).toContain(t);
    // The cap keeps staff in name order (then email), not database order: Staff 0 to 4.
    expect(to).toEqual(staffEmails.slice(0, 5));
    expect(to).not.toContain(keshifEmail);
    expect(to).not.toContain(reviewerEmail);
    const capLines = err.mock.calls.map((c) => c.join(" ")).filter((l) => /cap/i.test(l));
    expect(capLines).toHaveLength(1);
  });

  it("the sent digest carries no numbers from facts and no founder text", async () => {
    vi.stubEnv("EMAIL_MODE", "");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await sendDigest(now);
    const first = log.mock.calls.map((c) => c.join(" ")).find((l) => l.includes("[email:fake]"))!;
    const body = first.slice(first.indexOf("\n") + 1);
    expect(first).toContain("subject=SIC: 2 teams on the meeting list");
    expect(body).toContain("Stalled Labs: stalled");
    expect(body).toContain("Strong Co: checklist complete");
    expect(body).not.toContain("Quiet Co");
    expect(body).not.toMatch(/\d/);
    expect(body).not.toContain(NOTE);
    expect(body).not.toContain("spreadsheet");
    expect(body).not.toContain(teamS);
    expect(body).toContain(`${SITE}/staff`);
  });

  it("each send writes a meeting_digest audit row per recipient and team", async () => {
    vi.stubEnv("EMAIL_MODE", "");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await sendDigest(now);
    const to = fakeSends(log).map((l) => /to=(\S+)/.exec(l)![1]);
    const recipientIds = to.map((e) => staffIds[staffEmails.indexOf(e)]);
    const { data } = await admin.from("audit_log").select("reader_id, team_id, what");
    const got = (data ?? []).map((r) => `${r.reader_id}|${r.team_id}|${r.what}`).sort();
    const want = recipientIds.flatMap((r) => [teamS, teamC].map((t) => `${r}|${t}|meeting_digest`)).sort();
    expect(got).toEqual(want);
    // The acknowledged-only team was not named, so it has no row.
    expect((data ?? []).some((r) => r.team_id === teamQ)).toBe(false);
  });

  it("digest goes once per Pacific day", async () => {
    vi.stubEnv("EMAIL_MODE", "");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await sendDigest(now);
    // Later the same Pacific day (23:30 PST = 07:30 UTC next day).
    expect(await sendDigest(new Date("2027-02-11T07:30:00Z"))).toEqual({ skipped: "already_sent" });
    expect(fakeSends(log)).toHaveLength(5);
    const { data } = await admin.from("nudge_digests").select("sent_on");
    expect(data).toEqual([{ sent_on: "2027-02-10" }]);
    // Next Pacific day sends again.
    expect(await sendDigest(new Date("2027-02-11T14:00:00Z"))).toEqual({ sent: 5, recipients: 5, failed: 0 });
  });

  it("digest is skipped when nothing is open", async () => {
    vi.stubEnv("EMAIL_MODE", "");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await admin.from("nudges").update({ state: "acknowledged" }).eq("state", "open");
    expect(await sendDigest(now)).toEqual({ skipped: "none_open" });
    expect(fakeSends(log)).toEqual([]);
    expect((await admin.from("nudge_digests").select("sent_on")).data).toEqual([]);
    expect((await admin.from("audit_log").select("id")).data).toEqual([]);
  });

  it("all sends failing releases the day's claim", async () => {
    vi.stubEnv("EMAIL_MODE", "real");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "SIC <no-reply@example.com>");
    let status = 500;
    const fetchSpy = stubResend(() => status);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await sendDigest(now);
    expect(res).toEqual({ sent: 0, recipients: 5, failed: 5 });
    expect(resendCalls(fetchSpy)).toHaveLength(5);
    expect((await admin.from("nudge_digests").select("sent_on")).data).toEqual([]);
    expect((await admin.from("audit_log").select("id")).data).toEqual([]);

    // A rerun with a working provider sends.
    status = 200;
    expect(await sendDigest(now)).toEqual({ sent: 5, recipients: 5, failed: 0 });
    for (const call of resendCalls(fetchSpy).slice(5)) {
      const body = JSON.parse((call[1] as RequestInit).body as string) as { to: string; text: string };
      expect(staffEmails).toContain(body.to);
      expect(body.text).not.toMatch(/\d/);
    }
  });

  /** Fails Supabase's POST to audit_log; everything else goes through. */
  const failAuditInsert = (resend: () => number = () => 200) =>
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = urlOf(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (url.includes("/rest/v1/audit_log") && method === "POST") {
        return Promise.resolve(
          new Response(JSON.stringify({ code: "XX000", message: "audit insert refused (test)" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.startsWith("https://api.resend.com/")) return Promise.resolve(new Response("{}", { status: resend() }));
      return realFetch(input, init);
    });

  it("audit rows are written before any email goes out", async () => {
    vi.stubEnv("EMAIL_MODE", "real");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "SIC <no-reply@example.com>");
    let auditRowsAtFirstSend = -1;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (urlOf(input).startsWith("https://api.resend.com/")) {
        if (auditRowsAtFirstSend < 0) {
          const { data } = await admin.from("audit_log").select("id").eq("what", "meeting_digest");
          auditRowsAtFirstSend = (data ?? []).length;
        }
        return new Response("{}", { status: 200 });
      }
      return realFetch(input, init);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendDigest(now)).toEqual({ sent: 5, recipients: 5, failed: 0 });
    expect(auditRowsAtFirstSend).toBe(5 * 2);
  });

  it("when the audit insert fails, no email is sent and the claim is released", async () => {
    vi.stubEnv("EMAIL_MODE", "real");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "SIC <no-reply@example.com>");
    const fetchSpy = failAuditInsert();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(sendDigest(now)).rejects.toThrow(/audit/);
    expect(resendCalls(fetchSpy)).toEqual([]);
    vi.mocked(globalThis.fetch).mockRestore();
    expect((await admin.from("nudge_digests").select("sent_on")).data).toEqual([]);
    expect((await admin.from("audit_log").select("id")).data).toEqual([]);

    // With the audit insert working again, a rerun the same day sends.
    const spy = stubResend(() => 200);
    expect(await sendDigest(now)).toEqual({ sent: 5, recipients: 5, failed: 0 });
    expect(resendCalls(spy)).toHaveLength(5);
  });

  it("a partial failure reports failed, keeps the claim and keeps every audit row", async () => {
    vi.stubEnv("EMAIL_MODE", "real");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "SIC <no-reply@example.com>");
    // Two staff only: the first send fails, the second goes through.
    const keep = staffIds.slice(0, 2);
    await admin.from("profiles").update({ role: "keshif" }).in("id", staffIds.slice(2));
    try {
      let n = 0;
      const fetchSpy = stubResend(() => (n++ === 0 ? 500 : 200));
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await sendDigest(now)).toEqual({ sent: 1, recipients: 2, failed: 1 });
      expect(resendCalls(fetchSpy)).toHaveLength(2);
      expect((await admin.from("nudge_digests").select("sent_on")).data).toEqual([{ sent_on: "2027-02-10" }]);
      const { data } = await admin.from("audit_log").select("reader_id, team_id");
      const got = (data ?? []).map((r) => `${r.reader_id}|${r.team_id}`).sort();
      expect(got).toEqual(keep.flatMap((r) => [teamS, teamC].map((t) => `${r}|${t}`)).sort());
      expect(err.mock.calls.map((c) => c.join(" ")).some((l) => /1 of 2/.test(l))).toBe(true);
      // Final for the day: a rerun sends nothing.
      expect(await sendDigest(now)).toEqual({ skipped: "already_sent" });
    } finally {
      await admin.from("profiles").update({ role: "staff" }).in("id", staffIds.slice(2));
    }
  });
});
