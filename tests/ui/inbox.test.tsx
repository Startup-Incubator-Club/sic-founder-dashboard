// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingDraft } from "@/lib/intake/drafts";
import type { IntakeRunRow } from "@/lib/data/types";

// The inbox client component, with the server actions mocked: what the founder sees and what
// each button sends. The actions themselves are tested against the DB in tests/intake/inbox-actions.test.ts.

vi.mock("@/app/(founder)/(gated)/inbox/actions", () => ({
  confirmDraftAction: vi.fn(),
  confirmSelectedAction: vi.fn(),
  discardSelectedAction: vi.fn(),
}));
// inboxView pulls in inbox.ts, which imports the consent module (server only). Not used here.
vi.mock("@/lib/consent", () => ({ hasConsented: vi.fn() }));

import {
  confirmDraftAction,
  confirmSelectedAction,
  discardSelectedAction,
} from "@/app/(founder)/(gated)/inbox/actions";
import { InboxList } from "@/app/(founder)/(gated)/inbox/InboxList";
import { toDraftView, toRunView } from "@/lib/intake/inboxView";

const BANNED = /\b(ready|passed|cleared)\b/i;
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const pending = (n: number, over: Partial<PendingDraft>): PendingDraft => ({
  id: ID(n),
  kind: "interview",
  source: "chat",
  ordinal: 0,
  quotes: ["She spends 3 hours a week on invoices"],
  flags: [],
  created_at: "2026-12-20T17:41:00Z",
  proposed: { held_on: "2026-12-18", person: "Dana", notes: "Invoices by hand", quotes: null, assumption: null },
  existing: null,
  ...over,
});

const interview = pending(1, {});
const metric = pending(2, {
  kind: "metric",
  proposed: { metric: "signups", stage: "acquisition", value: 55, period_start: "2026-12-14" },
  quotes: ["55 signups this week"],
  existing: { id: ID(99), value: 50, source: "typed", import_source: null },
});
const spend = pending(3, { kind: "spend", proposed: { amount_cents: 2500, what: "Ads", outcome_bought: null }, quotes: ["$25 on ads"] });
const views = [interview, metric, spend].map(toDraftView);

beforeEach(() => {
  vi.mocked(confirmDraftAction).mockReset();
  vi.mocked(confirmSelectedAction).mockReset();
  vi.mocked(discardSelectedAction).mockReset();
});
afterEach(cleanup);

describe("inbox list", () => {
  it("shows an empty state with no drafts", () => {
    render(<InboxList drafts={[]} />);
    expect(screen.getByText(/Nothing is waiting for you/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Confirm/ })).toBeNull();
  });

  it("groups by kind, shows the source label, the quotes as text, and editable fields", () => {
    const { container } = render(<InboxList drafts={views} />);
    expect(screen.getByRole("heading", { name: "Interviews (1)" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Metrics (1)" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Spend (1)" })).toBeTruthy();
    expect(screen.getAllByText("Chat box").length).toBe(3);
    const q = container.querySelectorAll("blockquote");
    expect([...q].map((b) => b.textContent)).toContain("She spends 3 hours a week on invoices");
    expect((screen.getByLabelText(/Who did you talk to/) as HTMLInputElement).value).toBe("Dana");
    expect((screen.getByLabelText(/Amount in dollars/) as HTMLInputElement).value).toBe("25.00");
    expect(container.textContent).not.toMatch(BANNED);
  });

  it("a quote with markup is shown as text, never as HTML", () => {
    const evil = toDraftView(pending(5, { quotes: ["<img src=x onerror=alert(1)> said hi"] }));
    const { container } = render(<InboxList drafts={[evil]} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("blockquote")?.textContent).toBe("<img src=x onerror=alert(1)> said hi");
  });

  it("a metric collision shows both values side by side with Keep logged value preselected", () => {
    render(<InboxList drafts={views} />);
    expect(screen.getByText("Already logged: 50 (typed)")).toBeTruthy();
    expect(screen.getByText("Draft: 55 (chat box)")).toBeTruthy();
    const keep = screen.getByLabelText("Keep logged value") as HTMLInputElement;
    const use = screen.getByLabelText("Use draft value") as HTMLInputElement;
    expect(keep.checked).toBe(true);
    expect(use.checked).toBe(false);
  });

  it("the collision card's button says Keep logged value while keep is chosen, and Confirm for Use draft value", async () => {
    vi.mocked(confirmDraftAction).mockResolvedValue({ id: ID(2), ok: true, resolved: true, message: "Kept your logged value. The draft was set aside." });
    render(<InboxList drafts={[views[1]]} />);
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep logged value" })));
    expect(vi.mocked(confirmDraftAction).mock.calls[0][0]).toMatchObject({ id: ID(2), kind: "metric", resolution: "keep_existing" });
    expect(screen.getByText("Kept your logged value. The draft was set aside.")).toBeTruthy();

    cleanup();
    vi.mocked(confirmDraftAction).mockClear();
    render(<InboxList drafts={[views[1]]} />);
    fireEvent.click(screen.getByLabelText("Use draft value"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })));
    expect(vi.mocked(confirmDraftAction).mock.calls[0][0]).toMatchObject({ resolution: "replace" });
  });

  it("a collision found at confirm time shows both values at once, with Keep logged value preselected", async () => {
    const fresh = toDraftView(
      pending(9, { kind: "metric", proposed: { metric: "signups", stage: "acquisition", value: 55, period_start: "2026-12-14" } }),
    );
    expect(fresh.existing).toBeNull();
    vi.mocked(confirmDraftAction).mockResolvedValue({
      id: ID(9),
      ok: false,
      collision: true,
      existing: { value: "50", label: "typed" },
      message: "A value for this metric, stage and period is already logged. Choose which one to keep, then confirm.",
    });
    render(<InboxList drafts={[fresh]} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })));
    expect(screen.getByText("Already logged: 50 (typed)")).toBeTruthy();
    expect(screen.getByText("Draft: 55 (chat box)")).toBeTruthy();
    expect(screen.queryByText(/reload the inbox/)).toBeNull();
    expect((screen.getByLabelText("Keep logged value") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Keep logged value" })).toBeTruthy();
  });

  it("a date filled in by code is never silent: the card says so", () => {
    const flagged = toDraftView(pending(10, { flags: ["held_on_not_in_source", "held_on_from_item_date"] }));
    render(<InboxList drafts={[flagged, toDraftView(pending(11, {}))]} />);
    expect(screen.getAllByText("Date filled in from when you sent this — check it.")).toHaveLength(1);
    const granola = toDraftView(pending(12, { source: "granola", flags: ["held_on_from_item_date"] }));
    expect(granola.warnings).toEqual(["Date filled in from the item's own date — check it."]);
    expect(toDraftView(pending(13, { flags: ["held_on_missing"] })).warnings[0]).toMatch(/left blank/);
    // An imported item has no "your text" to point at: its own date was unusable.
    expect(toDraftView(pending(14, { source: "granola", flags: ["held_on_missing"] })).warnings).toEqual([
      "Date left blank: the item had no date between 2026-01-01 and tomorrow. Fill it in.",
    ]);
    expect(toDraftView(pending(15, { flags: ["held_on_missing"] })).warnings).toEqual([
      "Date left blank: no date we could check was written in your text. Fill it in.",
    ]);
  });

  it("the quotes caption says they are normalised, not word for word", () => {
    render(<InboxList drafts={[views[0]]} />);
    expect(screen.getByText("Quoted from the source (spacing and quote marks normalised)")).toBeTruthy();
    expect(screen.queryByText(/Word for word/)).toBeNull();
  });

  it("sends the edited fields, and shows field errors on the card", async () => {
    vi.mocked(confirmDraftAction).mockResolvedValue({
      id: ID(1),
      ok: false,
      message: "Please fix the highlighted fields.",
      fieldErrors: { notes: "notes are required" },
    });
    render(<InboxList drafts={[views[0]]} />);
    fireEvent.change(screen.getByLabelText(/What did you learn/), { target: { value: "" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })));
    const sent = vi.mocked(confirmDraftAction).mock.calls[0][0] as { fields: Record<string, string> };
    expect(sent.fields.notes).toBe("");
    expect(sent.fields.person).toBe("Dana");
    expect(sent).not.toHaveProperty("resolution");
    expect(screen.getByText("notes are required")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Please fix the highlighted fields.");
  });

  it("bulk confirm sends the selected cards and shows each result inline", async () => {
    vi.mocked(confirmSelectedAction).mockResolvedValue({
      ok: false,
      message: "1 of 2 handled. 1 needs a look: see the message on each card.",
      items: [
        { id: ID(1), ok: true, resolved: true, confirmed: true, message: "Saved to your log. Imported from chat, confirmed by you." },
        { id: ID(3), ok: false, message: "Please fix the highlighted fields.", fieldErrors: { amount: "amount must be dollars" } },
      ],
    });
    render(<InboxList drafts={views} />);
    const cards = screen.getAllByRole("article");
    fireEvent.click(within(cards[0]).getByLabelText("Select"));
    fireEvent.click(within(cards[2]).getByLabelText("Select"));
    expect(screen.getByRole("button", { name: "Confirm selected (2)" })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm selected (2)" })));
    const sent = vi.mocked(confirmSelectedAction).mock.calls[0][0] as { items: { id: string }[] };
    expect(sent.items.map((i) => i.id)).toEqual([ID(1), ID(3)]);
    expect(screen.getByText("Saved to your log. Imported from chat, confirmed by you.")).toBeTruthy();
    expect(screen.getByText("amount must be dollars")).toBeTruthy();
    expect(screen.getByText(/1 of 2 handled/)).toBeTruthy();
    // The confirmed card drops out of the selection; the failed one stays selectable.
    expect(screen.getByRole("button", { name: "Confirm selected (1)" })).toBeTruthy();
  });

  it("select all, then discard selected, marks every card", async () => {
    vi.mocked(discardSelectedAction).mockResolvedValue({
      ok: true,
      message: "Discarded 3 of 3.",
      items: views.map((v) => ({ id: v.id, ok: true, resolved: true, message: "Discarded. Nothing was logged." })),
    });
    render(<InboxList drafts={views} />);
    fireEvent.click(screen.getByLabelText("Select all (3)"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Discard selected (3)" })));
    expect(vi.mocked(discardSelectedAction).mock.calls[0][0]).toEqual({ ids: views.map((v) => v.id) });
    expect(screen.getAllByText("Discarded. Nothing was logged.")).toHaveLength(3);
    expect(screen.getByText("Discarded 3 of 3.")).toBeTruthy();
  });

  it("more than 50 selected disables the bulk buttons", () => {
    const many = Array.from({ length: 51 }, (_, i) => toDraftView(pending(100 + i, {})));
    render(<InboxList drafts={many} />);
    fireEvent.click(screen.getByLabelText("Select all (51)"));
    expect((screen.getByRole("button", { name: "Confirm selected (51)" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Select at most 50 at a time.")).toBeTruthy();
  });
});

const runBase = (): IntakeRunRow => ({
  id: "r",
  team_id: "t",
  source: "chat",
  started_at: "2026-12-20T17:41:00Z",
  finished_at: null,
  status: "ok",
  items_read: 1,
  drafts_made: 0,
  dropped: 0,
  sort_reserved: 0,
  extract_reserved: 1,
  sort_calls: 0,
  extract_calls: 1,
  error_code: null,
});

describe("recent runs (sync log) lines", () => {
  it("a reserved run is Running, and after 10 minutes without a finish, Did not finish", () => {
    const started = "2026-12-20T17:41:00Z";
    const at = (min: number) => new Date(Date.parse(started) + min * 60_000);
    const r = { ...runBase(), status: "running" as const, drafts_made: 0, started_at: started };
    expect(toRunView(r, at(2)).status).toBe("Running");
    expect(toRunView(r, at(11)).status).toBe("Did not finish");
  });

  const run = (over: Partial<IntakeRunRow>): IntakeRunRow => ({
    id: "r",
    team_id: "t",
    source: "chat",
    started_at: "2026-12-20T17:41:00Z",
    finished_at: null,
    status: "ok",
    items_read: 1,
    drafts_made: 2,
    dropped: 1,
    sort_reserved: 0,
    extract_reserved: 1,
    sort_calls: 0,
    extract_calls: 1,
    error_code: null,
    ...over,
  });

  it("says when, the source, items read, drafts made and dropped, in Pacific time", () => {
    expect(toRunView(run({}))).toMatchObject({
      when: "Dec 20, 9:41 AM",
      source: "Chat box",
      itemsRead: 1,
      draftsMade: 2,
      dropped: 1,
      status: "Drafted",
      note: null,
    });
  });

  it("explains capped and failed runs in plain words", () => {
    expect(toRunView(run({ status: "capped", drafts_made: 0, error_code: "cap" }))).toMatchObject({
      status: "Over today's limit",
      note: "over today's limit; resets at midnight Pacific",
    });
    expect(toRunView(run({ status: "capped", drafts_made: 0, error_code: "cap_team" })).note).toMatch(/your team's limit/);
    expect(toRunView(run({ status: "capped", drafts_made: 0, error_code: "cap_global" })).note).toMatch(/hub's limit/);
    expect(toRunView(run({ status: "error", drafts_made: 0, error_code: "llm_timeout", source: "paste" }))).toMatchObject({
      status: "Failed",
      source: "Paste-in",
      note: "the drafting step failed",
    });
  });
});
