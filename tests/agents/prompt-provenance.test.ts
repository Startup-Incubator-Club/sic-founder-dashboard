import { describe, expect, it } from "vitest";
import { buildAdvisorUserPrompt, formatRows } from "@/lib/agents/prompt";
import type { TeamData } from "@/lib/data/types";

// Migration 0014 adds provenance columns to the evidence rows. formatRows lists columns
// explicitly, so none of them reaches an advisor or shadow prompt: above all import_ref
// (an opaque source item id) and draft_id. Metrics already print `source`, so an imported
// metric shows as integration:<source>, which the design accepts.

const PROV = {
  import_source: "granola" as const,
  import_ref: "REF-granola-note-abc123",
  draft_id: "DRAFT-0000-1111",
  import_edited: true,
  imported_at: "2027-02-02T00:00:00Z",
  import_changed_at: "2027-02-03T00:00:00Z",
};

const data: TeamData = {
  team: { id: "t", name: "Alpha", tier: 1, llc_formed: true, showcase_notes: null },
  interviews: [
    { id: "i1", team_id: "t", held_on: "2027-02-01", person: "P", notes: "n", quotes: null, assumption: null, ...PROV },
  ],
  experiments: [
    {
      id: "e1",
      team_id: "t",
      hypothesis: "h",
      test: null,
      success_bar: null,
      status: "open",
      result: null,
      data: null,
      created_at: "2027-02-01T00:00:00Z",
      ...PROV,
    },
  ],
  metrics: [
    {
      id: "m1",
      team_id: "t",
      metric: "signups",
      stage: "acquisition",
      value: 5,
      period_start: "2027-02-01",
      source: "integration:granola",
      ...PROV,
    },
  ],
  decisions: [],
  spend: [{ id: "s1", team_id: "t", amount_cents: 100, what: "w", outcome_bought: null, ...PROV }],
};

describe("advisor prompts and provenance", () => {
  it("formatRows never includes import_ref, draft_id or the other provenance columns", () => {
    const text = buildAdvisorUserPrompt(data);
    expect(text).not.toContain(PROV.import_ref);
    expect(text).not.toContain(PROV.draft_id);
    expect(text).not.toMatch(/import_|imported_at|draft/);
  });

  it("formatRows output is unchanged by provenance (byte-identical to the typed rows)", () => {
    const typed: TeamData = {
      ...data,
      interviews: data.interviews.map(({ id, team_id, held_on, person, notes, quotes, assumption }) => ({
        id, team_id, held_on, person, notes, quotes, assumption,
      })),
      experiments: data.experiments.map((e) => {
        const { import_source, import_ref, draft_id, import_edited, imported_at, import_changed_at, ...rest } = e;
        void [import_source, import_ref, draft_id, import_edited, imported_at, import_changed_at];
        return rest;
      }),
    };
    expect(formatRows(data)).toBe(formatRows(typed));
    expect(formatRows(data)).toContain("source: integration:granola");
  });
});
