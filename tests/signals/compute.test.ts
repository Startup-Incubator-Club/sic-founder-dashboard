import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Decision, Experiment, Interview, MetricRow, SpendEntry, TeamData } from "@/lib/data/types";
import * as labels from "@/lib/signals/labels";
import { computeSignals, GATE_SOON_DAYS, reasonText, type Signal } from "@/lib/signals/compute";
import { riskOf, STALLED_AFTER_DAYS } from "@/lib/staff/risk";

const DAY = 86_400_000;
const BANNED = /\b(ready|passed|cleared)\b/i;

const interview = (i: number, held_on: string, notes: string | null = "raw notes"): Interview => ({
  id: `i${i}`,
  team_id: "t1",
  held_on,
  person: `Person ${i}`,
  notes,
  quotes: null,
  assumption: null,
});

const experiment = (id: string, created_at: string, over: Partial<Experiment> = {}): Experiment => ({
  id,
  team_id: "t1",
  hypothesis: "h",
  test: "t",
  success_bar: null,
  status: "done",
  result: null,
  data: "some data",
  created_at,
  ...over,
});

const decision = (id: string, experiment_id: string | null, created_at: string): Decision => ({
  id,
  team_id: "t1",
  experiment_id,
  outcome: "persist",
  reason: null,
  advice_followed: null,
  created_at,
});

const metric = (id: string, period_start: string): MetricRow => ({
  id,
  team_id: "t1",
  metric: "weekly use",
  stage: "use",
  value: 3,
  period_start,
  source: "typed",
});

const spend = (id: string): SpendEntry => ({
  id,
  team_id: "t1",
  amount_cents: 100,
  what: "hosting",
  outcome_bought: null,
});

const empty = (tier = 1, over: Partial<TeamData["team"]> = {}): TeamData => ({
  team: { id: "t1", name: "Alpha", tier, llc_formed: false, showcase_notes: null, ...over },
  interviews: [],
  experiments: [],
  metrics: [],
  decisions: [],
  spend: [],
});

/** Tier 1 team with every Tier 2 item met, all activity on `day`. */
const tier2Complete = (day: string): TeamData => ({
  ...empty(1, { llc_formed: true }),
  interviews: Array.from({ length: 10 }, (_, i) => interview(i, day)),
  experiments: [experiment("e1", `${day}T12:00:00Z`), experiment("e2", `${day}T12:00:00Z`)],
  decisions: [decision("d1", "e1", `${day}T12:00:00Z`), decision("d2", "e2", `${day}T12:00:00Z`)],
});

/** Tier 1 team with 1 of 3 Tier 2 items met (LLC only), one recent interview without notes. */
const tier2OneOfThree = (day: string): TeamData => ({
  ...empty(1, { llc_formed: true }),
  interviews: [interview(1, day, null)],
});

const find = <T extends Signal["trigger"]>(signals: Signal[], trigger: T) =>
  signals.find((s) => s.trigger === trigger) as Extract<Signal, { trigger: T }> | undefined;

describe("checklist_complete", () => {
  const now = new Date("2027-02-01T20:00:00Z"); // Feb 1 Pacific; Tier 2 gate day 2027-03-04

  it("checklist_complete fires when the next tier's checklist is complete and no submission is open", () => {
    const s = computeSignals(tier2Complete("2027-01-30"), now, false);
    expect(find(s, "checklist_complete")).toEqual({
      trigger: "checklist_complete",
      facts: { tier: 2, met: 3, total: 3, days_to_gate: 31 },
    });
  });

  it("checklist_complete does not fire while a submission is open", () => {
    const s = computeSignals(tier2Complete("2027-01-30"), now, true);
    expect(find(s, "checklist_complete")).toBeUndefined();
  });

  it("checklist_complete returns after a sprint-again decision", () => {
    // A decided submission is no longer open; the tier is unchanged, so the signal comes back.
    const data = tier2Complete("2027-01-30");
    expect(find(computeSignals(data, now, true), "checklist_complete")).toBeUndefined();
    expect(find(computeSignals(data, now, false), "checklist_complete")).toBeDefined();
    expect(data.team.tier).toBe(1);
  });

  it("tier 5 checklist_complete has days_to_gate null and no gate_soon is ever produced for tier 5", () => {
    const data = { ...empty(4, { showcase_notes: "We will demo." }), interviews: [interview(1, "2027-05-30")] };
    const at = new Date("2027-06-01T20:00:00Z");
    const s = computeSignals(data, at, false);
    expect(find(s, "checklist_complete")).toEqual({
      trigger: "checklist_complete",
      facts: { tier: 5, met: 1, total: 1, days_to_gate: null },
    });
    // Without showcase notes the checklist is incomplete, and still no gate_soon at any date.
    const incomplete = { ...data, team: { ...data.team, showcase_notes: null } };
    for (let d = 0; d < 120; d += 3) {
      const t = new Date(Date.parse("2027-02-01T20:00:00Z") + d * DAY);
      expect(find(computeSignals(incomplete, t, false), "gate_soon")).toBeUndefined();
    }
  });

  it("a team at tier 5 gets no checklist signals", () => {
    const fresh = { ...empty(5, { showcase_notes: "x" }), interviews: [interview(1, "2027-05-30")] };
    const s1 = computeSignals(fresh, new Date("2027-06-01T20:00:00Z"), false);
    expect(s1).toEqual([]);
    const old = { ...empty(5), interviews: [interview(1, "2027-04-01")] };
    const s2 = computeSignals(old, new Date("2027-06-01T20:00:00Z"), false);
    expect(s2.map((s) => s.trigger)).toEqual(["stalled"]);
  });
});

describe("stalled", () => {
  const base = Date.parse("2027-02-01T00:00:00Z");
  const fixtures: { name: string; data: TeamData; now: Date }[] = [
    { name: "no rows", data: empty(), now: new Date(base + 40 * DAY) },
    {
      name: "13 days",
      data: { ...empty(), interviews: [interview(1, "2027-02-01")] },
      now: new Date(base + 13 * DAY),
    },
    {
      name: "exactly 14 days",
      data: { ...empty(), interviews: [interview(1, "2027-02-01")] },
      now: new Date(base + 14 * DAY),
    },
    {
      name: "14 days + 1 ms",
      data: { ...empty(), interviews: [interview(1, "2027-02-01")] },
      now: new Date(base + 14 * DAY + 1),
    },
    {
      name: "30 days",
      data: { ...empty(), metrics: [metric("m1", "2027-02-01")] },
      now: new Date(base + 30 * DAY),
    },
    {
      name: "spend-only recent activity",
      data: { ...empty(), interviews: [interview(1, "2027-02-01")], spend: [spend("s1")] },
      now: new Date(base + 20 * DAY),
    },
    {
      name: "thin data with old rows",
      data: {
        ...empty(),
        interviews: [interview(1, "2027-01-01"), interview(2, "2027-01-03")],
        decisions: [decision("d1", null, "2027-01-05T00:00:00Z")],
      },
      now: new Date(base + 25 * DAY),
    },
    {
      name: "healthy and recent",
      data: {
        ...empty(),
        interviews: Array.from({ length: 6 }, (_, i) => interview(i, "2027-02-01")),
        experiments: [experiment("e1", "2027-02-02T00:00:00Z")],
      },
      now: new Date(base + 5 * DAY),
    },
  ];

  it("stalled matches riskOf exactly", () => {
    for (const f of fixtures) {
      const stalled = find(computeSignals(f.data, f.now, false), "stalled") !== undefined;
      expect(stalled, f.name).toBe(riskOf(f.data, f.now) === "stalled");
    }
    // Sanity: the fixture table covers both outcomes.
    expect(fixtures.some((f) => riskOf(f.data, f.now) === "stalled")).toBe(true);
    expect(fixtures.some((f) => riskOf(f.data, f.now) !== "stalled")).toBe(true);
  });

  it("stalled counts any part of a day as a day", () => {
    const data = { ...empty(), interviews: [interview(1, "2027-02-01")] };
    // 16.5 days after the newest entry.
    const s = computeSignals(data, new Date("2027-02-17T12:00:00Z"), false);
    expect(find(s, "stalled")).toEqual({ trigger: "stalled", facts: { days_since_last_entry: 17 } });
    const whole = computeSignals(data, new Date("2027-02-17T00:00:00Z"), false);
    expect(find(whole, "stalled")).toEqual({ trigger: "stalled", facts: { days_since_last_entry: 16 } });
  });

  it("the shown day count is never STALLED_AFTER_DAYS or less while stalled (edge of the rule)", () => {
    const data = { ...empty(), interviews: [interview(1, "2027-02-01")] };
    for (const extra of [1, 60_000, 0.3 * DAY, 0.99 * DAY, DAY, 1.5 * DAY]) {
      const at = new Date(base + STALLED_AFTER_DAYS * DAY + extra);
      expect(riskOf(data, at), String(extra)).toBe("stalled");
      const st = find(computeSignals(data, at, false), "stalled");
      expect(st!.facts.days_since_last_entry, String(extra)).toBeGreaterThan(STALLED_AFTER_DAYS);
      const text = labels.FOUNDER_TEXT.stalled(st!.facts);
      expect(text).toContain(`after ${STALLED_AFTER_DAYS}`);
      expect(text).not.toMatch(new RegExp(`^${STALLED_AFTER_DAYS} days`));
    }
    // Exactly 14 days is not stalled at all.
    expect(find(computeSignals(data, new Date(base + STALLED_AFTER_DAYS * DAY), false), "stalled")).toBeUndefined();
  });

  it("spend does not count as activity", () => {
    const data = {
      ...empty(),
      interviews: [interview(1, "2027-01-01"), interview(2, "2027-01-02")],
      spend: [spend("s1"), spend("s2")],
    };
    const s = computeSignals(data, new Date("2027-02-01T20:00:00Z"), false);
    expect(find(s, "stalled")).toBeDefined();
  });

  it("a team with no rows is never stalled", () => {
    for (const d of [0, 15, 60, 200]) {
      const s = computeSignals(empty(), new Date(base + d * DAY), false);
      expect(find(s, "stalled")).toBeUndefined();
    }
  });
});

describe("gate_soon", () => {
  it(`gate_soon fires within ${GATE_SOON_DAYS} Pacific days with items missing`, () => {
    expect(GATE_SOON_DAYS).toBe(14);
    const s = computeSignals(tier2OneOfThree("2027-02-20"), new Date("2027-02-23T08:00:00Z"), false);
    expect(find(s, "gate_soon")).toEqual({
      trigger: "gate_soon",
      facts: { tier: 2, days_to_gate: 9, missing: 2, total: 3 },
    });
  });

  it("gate_soon boundaries", () => {
    // Tier 2 gate day is 2027-03-04. Times are 20:00 UTC, midday in San Diego.
    const at = (day: string) => computeSignals(tier2OneOfThree("2027-02-15"), new Date(`${day}T20:00:00Z`), false);
    expect(find(at("2027-02-18"), "gate_soon")?.facts.days_to_gate).toBe(14);
    expect(find(at("2027-02-17"), "gate_soon")).toBeUndefined();
    expect(find(at("2027-03-04"), "gate_soon")?.facts.days_to_gate).toBe(0);
    expect(find(at("2027-03-05"), "gate_soon")).toBeUndefined();
  });

  it("gate_soon uses Pacific dates, not UTC", () => {
    // 07:30 UTC on Feb 19 is still Feb 18 in San Diego: 14 days to Mar 4, so it fires.
    const s = computeSignals(tier2OneOfThree("2027-02-15"), new Date("2027-02-19T07:30:00Z"), false);
    expect(find(s, "gate_soon")?.facts.days_to_gate).toBe(14);
  });

  it("gate_soon and checklist_complete never both fire", () => {
    const datas = [tier2Complete("2027-02-10"), tier2OneOfThree("2027-02-10"), empty(), empty(2), empty(3)];
    for (const data of datas) {
      for (let d = 0; d < 130; d += 1) {
        const now = new Date(Date.parse("2027-01-20T20:00:00Z") + d * DAY);
        for (const open of [false, true]) {
          const triggers = computeSignals(data, now, open).map((s) => s.trigger);
          expect(triggers.includes("gate_soon") && triggers.includes("checklist_complete")).toBe(false);
          // One signal per trigger at most.
          expect(new Set(triggers).size).toBe(triggers.length);
        }
      }
    }
  });

  it("gateDays argument is honoured", () => {
    const gateDays = { 2: "2027-01-10", 3: "2027-04-15", 4: "2027-05-27" } as const;
    const now = new Date("2027-01-05T20:00:00Z");
    const s = computeSignals(tier2OneOfThree("2027-01-04"), now, false, gateDays);
    expect(find(s, "gate_soon")?.facts.days_to_gate).toBe(5);
    // With the default gate days (Mar 4) the same moment is far outside the window.
    expect(find(computeSignals(tier2OneOfThree("2027-01-04"), now, false), "gate_soon")).toBeUndefined();
    // checklist_complete also reports the custom day.
    const c = computeSignals(tier2Complete("2027-01-04"), now, false, gateDays);
    expect(find(c, "checklist_complete")?.facts.days_to_gate).toBe(5);
  });
});

describe("meeting_requested", () => {
  const now = new Date("2027-02-10T20:00:00Z");
  const data = tier2OneOfThree("2027-02-09");

  it("meeting_requested reports days since asked", () => {
    const s = computeSignals(data, now, false, undefined, "2027-02-09T19:00:00Z");
    expect(find(s, "meeting_requested")).toEqual({
      trigger: "meeting_requested",
      facts: { days_since_asked: 1 },
    });
    const today = computeSignals(data, now, false, undefined, "2027-02-10T19:00:00Z");
    expect(find(today, "meeting_requested")?.facts.days_since_asked).toBe(0);
    expect(find(computeSignals(data, now, false, undefined, null), "meeting_requested")).toBeUndefined();
    expect(find(computeSignals(data, now, false), "meeting_requested")).toBeUndefined();
  });
});

describe("reasonText", () => {
  it("reasonText renders the numbers", () => {
    expect(reasonText({ trigger: "stalled", facts: { days_since_last_entry: 16 } })).toContain(
      "16 days since last entry",
    );
    expect(
      reasonText({ trigger: "gate_soon", facts: { tier: 2, days_to_gate: 9, missing: 2, total: 3 } }),
    ).toContain("gate in 9 days, 2 of 3 items missing");
    expect(
      reasonText({ trigger: "checklist_complete", facts: { tier: 2, met: 3, total: 3, days_to_gate: 74 } }),
    ).toContain("Tier 2 checklist: 3 of 3 items met");
    expect(
      reasonText({ trigger: "checklist_complete", facts: { tier: 5, met: 1, total: 1, days_to_gate: null } }),
    ).toContain("Tier 5 checklist: 1 of 1 items met");
    expect(reasonText({ trigger: "meeting_requested", facts: { days_since_asked: 0 } })).toContain("asked today");
  });
});

describe("guard rails", () => {
  const allFixtures = (): Signal[] => {
    const out: Signal[] = [];
    const datas = [tier2Complete("2027-02-10"), tier2OneOfThree("2027-02-10"), empty(), empty(4, { showcase_notes: "x" })];
    for (const data of datas) {
      for (let d = 0; d < 130; d += 2) {
        const now = new Date(Date.parse("2027-01-20T20:00:00Z") + d * DAY);
        out.push(...computeSignals(data, now, false, undefined, "2027-01-19T10:00:00Z"));
      }
    }
    return out;
  };

  it("facts are numbers only", () => {
    const signals = allFixtures();
    const triggers = new Set(signals.map((s) => s.trigger));
    expect(triggers).toEqual(new Set(["checklist_complete", "stalled", "gate_soon", "meeting_requested"]));
    for (const s of signals) {
      for (const v of Object.values(s.facts)) {
        expect(v === null || (typeof v === "number" && Number.isFinite(v)), `${s.trigger}: ${String(v)}`).toBe(true);
      }
    }
  });

  it("wording: no label says ready, passed or cleared", () => {
    // Every string reachable from the label module, including what its functions return.
    const samples = allFixtures();
    const strings: string[] = [];
    const walk = (v: unknown, depth = 0): void => {
      if (depth > 4) return;
      if (typeof v === "string") strings.push(v);
      else if (typeof v === "function") {
        for (const s of samples) {
          for (const arg of [s, s.facts, s.trigger]) {
            try {
              walk((v as (a: unknown) => unknown)(arg), depth + 1);
            } catch {
              /* a function that takes another shape */
            }
          }
        }
      } else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
    };
    walk(labels);
    for (const s of samples) strings.push(reasonText(s));
    expect(strings.length).toBeGreaterThan(8);
    for (const s of strings) expect(s, s).not.toMatch(BANNED);
    expect(Object.keys(labels)).toEqual(expect.arrayContaining(["TRIGGER_LABEL", "FOUNDER_TEXT", "STATE_TEXT"]));
  });

  const signalFiles = () => {
    const dir = join(process.cwd(), "src/lib/signals");
    return readdirSync(dir)
      .filter((f) => /\.(ts|tsx)$/.test(f))
      .map((f) => ({ f, src: readFileSync(join(dir, f), "utf8") }));
  };
  const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

  /** Every file in src/ reachable from `entry` by static, dynamic or re-export imports. */
  const reachable = (entry: string): Map<string, string[]> => {
    const src = join(process.cwd(), "src");
    const exts = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];
    const resolveSpec = (from: string, spec: string): string | null => {
      let base: string;
      if (spec.startsWith("@/")) base = join(src, spec.slice(2));
      else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
      else return null; // a package
      for (const e of exts) if (existsSync(base + e) && /\.tsx?$/.test(base + e)) return base + e;
      throw new Error(`unresolved import ${spec} in ${from}`);
    };
    const seen = new Map<string, string[]>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      const code = stripComments(readFileSync(file, "utf8"));
      const specs = [
        ...code.matchAll(/(?:import|export)\s[^"'`;]*?from\s*["']([^"']+)["']/g),
        ...code.matchAll(/import\s*["']([^"']+)["']/g),
        ...code.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g),
        ...code.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g),
      ].map((m) => m[1]);
      seen.set(file, specs);
      for (const spec of specs) {
        const next = resolveSpec(file, spec);
        if (next) walk(next);
      }
    };
    walk(join(src, entry));
    return seen;
  };
  const rel = (f: string) => relative(process.cwd(), f);

  it("signals never import agent code", () => {
    const files = signalFiles();
    expect(files.map((x) => x.f)).toContain("compute.ts");
    for (const { f, src } of files) {
      expect(src, f).not.toMatch(/from\s+["']@\/lib\/agents/);
      expect(src, f).not.toMatch(/import\(\s*["']@\/lib\/agents/);
      expect(src, f).not.toMatch(/from\s+["'](\.\.\/)+agents/);
      expect(src, f).not.toMatch(/require\(\s*["'][^"']*agents/);
    }
  });

  it("compute.ts is pure: nothing it reaches, transitively, touches agents, the database or env", () => {
    const graph = reachable("lib/signals/compute.ts");
    const files = [...graph.keys()].map(rel);
    // The walk really follows imports: labels.ts, risk.ts and the checklist are reached.
    expect(files).toEqual(
      expect.arrayContaining(["src/lib/signals/labels.ts", "src/lib/staff/risk.ts", "src/lib/gates/checklist.ts"]),
    );
    expect(files).not.toContain("src/lib/staff/cohort.ts");
    for (const [file, specs] of graph) {
      for (const spec of specs) {
        expect(spec, rel(file)).not.toMatch(/^@\/lib\/agents(\/|$)/);
        expect(spec, rel(file)).not.toMatch(/^@\/lib\/supabase(\/|$)/);
        expect(spec, rel(file)).not.toMatch(/^@\/lib\/data\/teamData$/);
        expect(spec, rel(file)).not.toMatch(/^@supabase\//);
      }
      const resolved = specs.map((sp) => (sp.startsWith(".") ? rel(resolve(dirname(file), sp)) : sp));
      for (const r of resolved) {
        expect(r, rel(file)).not.toMatch(/lib\/(agents|supabase)\b/);
        expect(r, rel(file)).not.toMatch(/lib\/data\/teamData\b/);
      }
    }
    for (const file of graph.keys()) {
      const code = stripComments(readFileSync(file, "utf8"));
      expect(code, rel(file)).not.toMatch(/\badminClient\b/);
      expect(code, rel(file)).not.toMatch(/process\.env|fetch\(/);
    }
  });

  it("the guard catches a reach through another module (cohort.ts reaches the database)", () => {
    const files = [...reachable("lib/staff/cohort.ts").keys()].map(rel);
    expect(files).toContain("src/lib/data/teamData.ts");
    expect(files).toContain("src/lib/supabase/admin.ts");
  });

  it("no string literal in src/lib/signals says ready, passed or cleared", () => {
    for (const { f, src } of signalFiles()) {
      const literals = stripComments(src).match(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g) ?? [];
      for (const lit of literals) expect(lit, `${f}: ${lit}`).not.toMatch(BANNED);
    }
  });
});
