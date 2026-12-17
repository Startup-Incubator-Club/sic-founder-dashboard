import { resolve } from "node:path";
import {
  TEST_PASSWORD,
  addToCommittee,
  adminClient,
  createTestUser,
  resetDb,
} from "../tests/db/helpers";

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

export type SeedResult = {
  users: Record<string, string>;
  teams: Record<string, string>;
};

/** Throws unless the target is local, or --allow-remote was passed. */
export function assertLocalTarget(
  url: string | undefined,
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): void {
  if (!url) throw new Error("seed: SUPABASE_URL is not set");
  if (argv.includes("--allow-remote")) {
    // The default password lives in the public repo: never put it on a hosted project.
    if (!env.SEED_PASSWORD) {
      throw new Error("seed: --allow-remote needs SEED_PASSWORD set; the built-in test password is never used remotely.");
    }
    return;
  }
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error(`seed: SUPABASE_URL is not a valid URL: ${url}`);
  }
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(
      `seed: refusing to seed non-local SUPABASE_URL (${host}). Pass --allow-remote to override.`,
    );
  }
}

type Metric = { stage: "acquisition" | "onboarding" | "use" | "repeat"; value: number };

export async function seedCohort(opts: { now?: Date } = {}): Promise<SeedResult> {
  const now = opts.now ?? new Date();
  const start = new Date(now.getTime() - 56 * DAY);
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  const afterStart = (days: number) => new Date(start.getTime() + days * DAY);

  await resetDb();
  const admin = adminClient();
  const password = process.env.SEED_PASSWORD || TEST_PASSWORD;

  const teamDefs: Record<string, { name: string; llc: boolean; tier: number }> = {
    // tier = highest tier cleared (1 = admitted). strong has the evidence to submit for Tier 2.
    strong: { name: "Strong Co", llc: true, tier: 1 },
    stalled: { name: "Stalled Labs", llc: false, tier: 1 },
    thin: { name: "Thin Data Inc", llc: false, tier: 1 },
    messy: { name: "Messy Metrics LLC", llc: false, tier: 1 },
    new: { name: "Newbie Works", llc: false, tier: 1 },
    late: { name: "Late Bloom Co", llc: false, tier: 1 },
  };

  const teams: Record<string, string> = {};
  const users: Record<string, string> = {};
  for (const [key, def] of Object.entries(teamDefs)) {
    const { data, error } = await admin
      .from("teams")
      .insert({ name: def.name, llc_formed: def.llc, tier: def.tier })
      .select("id")
      .single();
    if (error || !data) throw new Error(`seed team ${key}: ${error?.message}`);
    teams[key] = data.id;
    const u = await createTestUser("founder", {
      name: `Fake Founder (${def.name})`,
      email: `${key}@example.com`,
      teamId: data.id,
      password,
    });
    users[key] = u.id;
    // Everyone has accepted consent except `new`, which keeps the consent page demo-able.
    if (key !== "new") {
      const c = await admin.from("profiles").update({ consented_at: now.toISOString() }).eq("id", u.id);
      if (c.error) throw new Error(`seed consent ${key}: ${c.error.message}`);
    }
  }

  const others = [
    ["staffUser", "staff", "Fake Staff"],
    ["keshifUser", "keshif", "Fake Keshif Partner"],
    ["reviewerUser", "reviewer", "Fake Reviewer"],
    ["conflictedReviewer", "reviewer", "Fake Conflicted Reviewer"],
  ] as const;
  for (const [key, role, name] of others) {
    const u = await createTestUser(role, {
      name,
      email: `${key.toLowerCase()}@example.com`,
      password,
    });
    users[key] = u.id;
  }
  const conflict = await admin
    .from("conflicts")
    .insert({ reviewer_id: users.conflictedReviewer, team_id: teams.strong });
  if (conflict.error) throw new Error(`seed conflict: ${conflict.error.message}`);
  // The gate committee: Keshif partner, SIC lead, one rotating reviewer. conflictedReviewer
  // stays off it.
  for (const key of ["staffUser", "keshifUser", "reviewerUser"]) {
    await addToCommittee(users[key]);
  }

  async function insert(table: string, rows: object[]) {
    if (rows.length === 0) return [];
    const { data, error } = await admin.from(table).insert(rows).select();
    if (error) throw new Error(`seed ${table}: ${error.message}`);
    return data;
  }

  const interviews = (team: string, dates: Date[], who: string) =>
    insert(
      "interviews",
      dates.map((d, i) => ({
        team_id: teams[team],
        held_on: iso(d),
        person: `${who} ${i + 1} (fake)`,
        notes: `Fake interview ${i + 1}: talked through how they handle the problem today and what they have tried.`,
        quotes: `"We just muddle through with spreadsheets." (fake quote ${i + 1})`,
        assumption: `Assumption ${i + 1}: this is a weekly pain, not a yearly one.`,
      })),
    );

  const metrics = (team: string, periods: { at: Date; rows: Metric[] }[], source = "typed") =>
    insert(
      "metric_points",
      periods.flatMap((p) =>
        p.rows.map((r) => ({
          team_id: teams[team],
          metric: `weekly ${r.stage}`,
          stage: r.stage,
          value: r.value,
          period_start: iso(p.at),
          source,
        })),
      ),
    );

  const funnel = (a: number, o: number, u: number, r: number): Metric[] => [
    { stage: "acquisition", value: a },
    { stage: "onboarding", value: o },
    { stage: "use", value: u },
    { stage: "repeat", value: r },
  ];

  // strong: 12 interviews, 3 done experiments each with a decision, healthy funnel.
  await interviews("strong", Array.from({ length: 12 }, (_, i) => afterStart(2 + i * 4)), "Pat Strong-Interviewee");
  const strongExps = await insert(
    "experiments",
    [
      { n: 1, h: "Landlords will pay $20/mo for rent reminders", day: 12, res: "Passed the bar: 9 of 40 signed up.", out: "persist" },
      { n: 2, h: "A text-message onboarding beats email", day: 28, res: "Text onboarding converted 62% vs 31% email.", out: "persist" },
      { n: 3, h: "Property managers want a bulk import", day: 44, res: "Only 2 of 15 asked for it; deprioritise.", out: "pivot" },
    ].map((e) => ({
      team_id: teams.strong,
      hypothesis: e.h,
      test: "Landing page plus 40 targeted outreach messages.",
      success_bar: "At least 20% of contacted people take the next step.",
      status: "done",
      result: e.res,
      data: `Contacted 40 fake prospects, ${e.n * 3 + 6} responded, see results above.`,
      created_at: afterStart(e.day).toISOString(),
    })),
  );
  await insert(
    "decisions",
    strongExps.map((e, i) => ({
      team_id: teams.strong,
      experiment_id: e.id,
      outcome: i === 2 ? "pivot" : "persist",
      reason: `Decision after experiment ${i + 1}: the numbers were clear enough to act on.`,
      advice_followed: (["followed", "partly", "none_shown"] as const)[i],
      created_at: afterStart(14 + i * 16).toISOString(),
    })),
  );
  const strongPeriods = Array.from({ length: 8 }, (_, w) => ({
    at: afterStart(w * 7),
    rows: funnel(40 + w * 6, 30 + w * 5, 20 + w * 4, 10 + w * 3),
  }));
  await metrics("strong", strongPeriods.slice(0, 6));
  await metrics("strong", strongPeriods.slice(6), "csv");
  await insert("spend_entries", [
    { team_id: teams.strong, amount_cents: 12900, what: "Landing page hosting and domain", outcome_bought: "Ran the 40-person outreach test" },
    { team_id: teams.strong, amount_cents: 45000, what: "SMS provider credits", outcome_bought: "Text onboarding experiment" },
    { team_id: teams.strong, amount_cents: 8000, what: "Interview gift cards", outcome_bought: "Four extra customer interviews" },
  ]);

  // stalled: everything inside the first 3 weeks, then nothing.
  await interviews("stalled", [2, 5, 9, 15].map(afterStart), "Sam Stalled-Interviewee");
  await metrics("stalled", [0, 7, 14].map((d, i) => ({
    at: afterStart(d),
    rows: funnel(15 - i * 4, 8 - i * 2, 4 - i, 1),
  })));

  // thin: 3 interviews, one experiment with n = 4 and tiny numbers.
  await interviews("thin", [10, 20, 33].map(afterStart), "Terry Thin-Interviewee");
  await insert("experiments", [{
    team_id: teams.thin,
    hypothesis: "Coffee shops will pre-order inventory through an app",
    test: "Showed a prototype to a handful of shop owners.",
    success_bar: "Most say they would use it.",
    status: "done",
    result: "3 of 4 said yes.",
    data: "n = 4 shop owners shown the prototype; 3 positive.",
    created_at: afterStart(36).toISOString(),
  }]);
  await metrics("thin", [{ at: afterStart(48), rows: funnel(4, 3, 2, 1) }]);

  // messy: onboarded and used exceed acquired in the same period.
  await interviews("messy", [6, 18, 30, 42, 50].map(afterStart), "Morgan Messy-Interviewee");
  await metrics("messy", [
    { at: afterStart(14), rows: funnel(20, 35, 50, 5) },
    { at: afterStart(21), rows: funnel(18, 30, 12, 40) },
    { at: afterStart(28), rows: funnel(25, 22, 30, 8) },
    { at: afterStart(35), rows: funnel(10, 28, 6, 2) },
  ]);

  // late: all data in the last two weeks.
  await interviews("late", [12, 9, 6, 3].map(ago), "Lee Late-Interviewee");
  await insert("experiments", [{
    team_id: teams.late,
    hypothesis: "Dog walkers want same-day booking",
    test: "Posted in two local groups with a booking form.",
    success_bar: "10 bookings in a week.",
    status: "open",
    created_at: ago(5).toISOString(),
  }]);
  await metrics("late", [
    { at: ago(13), rows: funnel(30, 18, 10, 4) },
    { at: ago(6), rows: funnel(36, 24, 14, 6) },
  ]);

  return { users, teams };
}

async function main(): Promise<void> {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // no .env.local: rely on the real environment
  }
  try {
    assertLocalTarget(process.env.SUPABASE_URL, process.argv.slice(2));
    const result = await seedCohort();
    console.log("Seeded cohort. Logins (password from SEED_PASSWORD, default is the local test password):");
    for (const key of Object.keys(result.users)) console.log(`  ${key.toLowerCase()}@example.com`);
    console.log("Teams:", result.teams);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}

// Only run the CLI when executed directly (npm run seed), not when imported by tests.
if (process.argv[1] && resolve(process.argv[1]) === resolve(process.cwd(), "scripts", "seed.ts")) {
  void main();
}
