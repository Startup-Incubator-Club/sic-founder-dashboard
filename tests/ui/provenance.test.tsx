import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewView } from "@/components/staff/ReviewView";
import type { Interview, SpendEntry, TeamData } from "@/lib/data/types";
import { originSummary, provenanceLabel, provenanceShort } from "@/lib/intake/provenance";

// Task 2.6 / B-tests 43: imported rows are labelled in the review room; rows from a
// snapshot frozen before migration 0014 (no provenance keys) read as typed.

const interview = (id: string, extra: Partial<Interview> = {}): Interview => ({
  id,
  team_id: "t",
  held_on: "2027-02-01",
  person: "P",
  notes: "n",
  quotes: null,
  assumption: null,
  ...extra,
});

const spend = (id: string, extra: Partial<SpendEntry> = {}): SpendEntry => ({
  id,
  team_id: "t",
  amount_cents: 1000,
  what: "Hosting",
  outcome_bought: null,
  ...extra,
});

function render(data: Partial<TeamData>) {
  const full: TeamData = {
    team: { id: "t", name: "Alpha", tier: 1, llc_formed: true, showcase_notes: null },
    interviews: [],
    experiments: [],
    metrics: [],
    decisions: [],
    spend: [],
    ...data,
  };
  return renderToStaticMarkup(
    <ReviewView
      teamName="Alpha"
      tier={2}
      submittedAt="2027-02-01T00:00:00Z"
      data={full}
      rubric={[]}
      advisorCards={[]}
      decision={null}
      voteSlot={null}
      recomputeSlot={null}
    />,
  );
}

const IMPORTED = {
  import_source: "granola" as const,
  import_ref: "secret-note-id-123",
  draft_id: "d1",
  import_edited: false,
  imported_at: "2027-02-02T00:00:00Z",
  import_changed_at: null,
};

describe("provenance labels", () => {
  it("a pre-0014 snapshot (no provenance keys) shows no imported label", () => {
    const html = render({ interviews: [interview("a"), interview("b")], spend: [spend("s")] });
    expect(html).not.toMatch(/imported/i);
    expect(html).toContain("Interviews: 2");
    expect(html).toContain("Every entry was typed by the founder.");
    expect(html).toContain("Typed");
  });

  it("an imported Granola row is labelled, with edited and changed notes", () => {
    const html = render({
      interviews: [
        interview("a", IMPORTED),
        interview("b", { ...IMPORTED, import_edited: true }),
        interview("c"),
      ],
      spend: [spend("s", { ...IMPORTED, import_source: "email", import_changed_at: "2027-02-03T00:00:00Z" })],
    });
    expect(html).toContain("Interviews: 3 (2 imported, 1 edited before confirming)");
    expect(html).toContain("Imported (email), changed after confirming");
    expect(html).not.toContain("secret-note-id-123");
  });

  it("labels say who confirmed and how it was entered", () => {
    expect(provenanceLabel({})).toBeNull();
    expect(provenanceLabel({ import_source: null })).toBeNull();
    expect(provenanceLabel(IMPORTED)).toBe("Imported from Granola, confirmed by the founder");
    expect(provenanceLabel({ ...IMPORTED, import_edited: true })).toBe(
      "Imported from Granola, confirmed by the founder, edited before confirming",
    );
    expect(provenanceLabel({ ...IMPORTED, import_source: "chat" })).toBe(
      "Entered through the chat box (AI-drafted from the founder's own text)",
    );
    expect(provenanceShort({ ...IMPORTED, import_source: "github" })).toBe("Imported (GitHub)");
    expect(originSummary([])).toBe("0");
  });
});
