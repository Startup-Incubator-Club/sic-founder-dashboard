# SIC Founder Dashboard: Automatic Evidence Intake Design
> Superseded in part by `docs/superpowers/specs/2026-12-24-no-server-ai-design.md` (no AI on the server).

Status: DRAFT for James to review. Written 2026-12-20. Builds on `docs/superpowers/specs/2026-12-15-founder-dashboard-design.md` (v1) and `AGENTS.md`, which stay the authority. Where this file and the code disagree, the code wins and this file is wrong. Implementation plan: `docs/superpowers/plans/2026-12-20-evidence-intake.md`.

Nothing here changes the January 25 launch. Every piece below ships behind its own switch, off by default, in pull requests that target `feat/v1-dashboard` (stacked on PR 1) and are retargeted to `main` once PR 1 merges. James reviews and merges every one.

## Intent

Founders should not have to type their evidence by hand. A founder connects Granola, GitHub and email once. The hub picks up new activity, and a model turns it into **drafts** in the hub's own shapes: interview, experiment, metric, spend. The founder confirms, edits or discards each draft. A confirmed draft becomes a normal log entry, labelled imported, and feeds the charts, advisors and gate checklist exactly like a typed one. A "Tell us what happened" box gives the same result from free text.

Separately, the hub tells SIC staff when a founder needs a meeting, and gives a founder whose checklist is complete a way to book time with the Keshif partner.

## Goals

- A founder's weekly work produces draft evidence with no retyping. The founder stays the author: nothing reaches their log until they confirm it.
- A confirmed imported entry carries provenance nobody can forge (source, source item, draft, edited or not), visible in the review room and kept in the frozen gate snapshot.
- Staff see, without asking, which teams need a meeting and why, as numbers.
- A founder whose checklist is complete sees a booking link for the Keshif partner and an "Ask SIC for a meeting" button.
- Spend stays inside the pilot budget under hard daily caps, worst case included.

## Non-goals

- Gmail or Outlook OAuth. Email arrives only by the founder forwarding it.
- A Slack bot. The chat box's plain module is written so a bot could call it later; nothing more.
- Reading code. The GitHub integration counts activity; it never fetches files, diffs or commit contents (see Open question 1).
- Raw commit counts, lines of code or any "productivity" score.
- Automatic confirmation. No draft becomes evidence without a founder action, however confident the model is.
- Booking inside the hub. The hub links to the Keshif partner's own booking tool.

## Anti-goals

- Founders feel watched. Staff never see drafts, discarded drafts, or the text the drafts came from. The only machine-made numbers staff see are GitHub weekly counts, and only because the founder agreed to that on the connect screen.
- A model's output sways a gate vote. Extraction produces drafts, not opinions. Nothing it writes reaches the committee until a founder has confirmed it as their own evidence, and then it is labelled imported.
- Outside text steers the model. Meeting notes, emails and pasted text are data, never instructions.
- Silent overwrites. An imported metric never replaces a typed one without the founder choosing it.
- A computed state is described as a human result. Signals say "checklist complete" and "eligible for review", never "ready", "passed" or "cleared". Nothing in this feature changes `teams.tier`.

## Roles and visibility

| What | founder (own team) | staff, keshif | reviewer (not conflicted) | Committee before decision |
|---|---|---|---|---|
| Pending or discarded drafts | yes | no | no | no |
| Source text (notes, emails, chat messages) | only what the draft quotes | no | no | no |
| Confirmed imported entries | yes, labelled imported | yes, labelled imported, audited | yes, labelled imported, audited | yes, in the frozen snapshot, labelled imported |
| Connection status (connected or not, last sync) | yes | no (Open question 5) | no | no |
| Sync log (when, items read, drafts made) | yes | no | no | no |
| GitHub weekly counts | yes, on home | yes, on the staff founder page, audited, only if the founder agreed on connect | no (the consent text names staff and Keshif only; G1, pending James) | not part of the gate snapshot |
| "Needs a meeting" nudges | yes, every nudge about their team, with the same numbers | yes, on `/staff`, audited; in the daily digest as team name, trigger label and a link | no (Open question 18) | not shown in the review room |

Staff reads of confirmed imported entries already go through `getTeamData` (audited), because they are rows in the existing evidence tables. The new `/staff` list and the GitHub counts on the staff founder page are new staff views of founder data, so they audit too (AGENTS.md rule 7).

## Pipeline

```
feeders                         drafts                               evidence
-------                         ------                               --------
Granola webhook  --+
GitHub webhook   --+--> fetch item --> sort (cheap model) --+
Resend inbound   --+                                       |
sweep (cron)     --+                                       v
chat box / paste-in -----------------------------> extract (stronger model)
                                                           |
                                                   code checks (schema, caps,
                                                   quotes verbatim, numbers)
                                                           |
                                                           v
                                              intake drafts (team-only)  --> founder confirms
                                                                             (edit allowed) --> evidence tables
                                                                         --> founder discards --> gone
GitHub counts  --------------------------------------------------------------------------> weekly counts table
                                                                                            (numbers, no model)
```

1. **Feeders** hand the pipeline an item: team, source, source item id, and text held in memory. GitHub produces counts only and never enters the model path.
2. **Sort** (Granola and email items only): the cheap model labels the item `interview`, `spend`, `experiment`, `metric` or `none`. `none` stops here, and nothing is stored but the sync log line. Chat and paste-in skip sort: the founder already chose to send it.
3. **Extract**: the stronger model fills the schema for the sorted kind (chat and paste-in: up to five drafts of any kind).
4. **Code checks** (below, Extraction). A draft that fails any check is dropped and counted in the sync log.
5. **Drafts** are stored with proposed fields, source item id, dedupe hash and short verbatim quotes. Nothing else from the source is kept (D4).
6. **Confirm** runs the typed-form validation on the founder's final fields and writes the evidence row with locked provenance. **Discard** deletes the draft.

Signals do not use this pipeline. They are arithmetic over counts and dates already in the database (D6), so P2 ships with no dependency on drafts.

## Data model overview

All new tables: RLS on in the same migration, `revoke all ... from anon`, only the grants the policies need, RLS tests in `tests/db/`, and added to `resetDb` in `tests/db/helpers.ts` (AGENTS.md rule 4). Names below are provisional; the detailed sections merged in below are authoritative where they differ.

| Table or change | Phase | Who reads | Who writes |
|---|---|---|---|
| meeting nudges (one open per team per trigger) | P2 | own team; staff, keshif | daily job (service role); staff set Acknowledge, Snooze, Booked; founder asks for a meeting through a narrow function |
| intake drafts | P1 | own team only | pipeline (service role); founder discards; confirm function |
| provenance columns on `interviews`, `experiments`, `metric_points`, `spend_entries` | P1 | whoever reads the row today | confirm function only; a trigger keeps them unchanged on founder updates |
| intake sync log (runs, items read, drafts made, drops) | P1 | own team only | only `intake_reserve` / `intake_finish_run` (founders: own chat/paste runs; service role: any) |
| connections (team, source, status, consent version, cursor) | P3 | own team, through a security-definer status function | connect and disconnect modules (service role) |
| intake secrets (AES-256-GCM ciphertext) | P3 | nobody through the API: RLS on, no policies, grants revoked | secrets module (service role) |
| GitHub installations and weekly counts | P4 | counts: own team; staff, keshif if agreed | GitHub install callback, webhook, sweep (service role) |
| inbound email addresses (token hash, rotation) | P5 | own team (address shown once per rotation) | connect module (service role) |

`loadTeamData` in `src/lib/data/teamData.ts` selects `*` from each evidence table, and `submitForGate` in `src/lib/gates/submit.ts` freezes that object into `gate_submissions.snapshot`. New provenance columns therefore reach the frozen snapshot with no change to the snapshot code. A test asserts it.

## Drafts and provenance

Phase P1 data layer: where machine-made entries wait, how a founder turns one into evidence, and how a confirmed entry keeps a label nobody can forge. All of it is in one migration, `supabase/migrations/0014_intake_drafts.sql` (0013 is signals; neither depends on the other). The proposed SQL was run against local Supabase inside `BEGIN ... ROLLBACK`, with 44 assertions passing. Nothing stayed in the database.

### What exists today (checked in code)

- The evidence tables are `interviews`, `experiments`, `metric_points` and `spend_entries` (0001). `decisions` stays out of scope because there is no decision draft. Under 0002 RLS, founders can insert, update and delete their own team's rows.
- `metric_points.source` is `'typed' | 'csv' | 'integration:%'`. Since 0004, `authenticated` can insert or update only `typed`/`csv` rows, and `metric_points_unique_period` is unique on `(team_id, metric, stage, period_start)`.
- In 0004, `lock_created_at()` silently resets `created_at` for clients. It treats `service_role`, and `current_user in ('postgres','supabase_admin','service_role')`, as privileged, which includes security definer functions owned by postgres.
- `interviews` has `held_on` and no `created_at`. `spend_entries` has no date. `experiments` has `created_at`, which is locked.
- The typed forms validate with Zod in `log/schemas.ts` (`InterviewInput`, which requires `notes`; `ExperimentInput`; `CompletionInput`; `SpendInput`, dollars to cents, max `SPEND_MAX_DOLLARS` = 1,000,000) and with `pointSchema` in `src/lib/ingest/manual.ts`. Dates must fall between 2026-01-01 and tomorrow in Pacific time (`inLogWindow`).
- The gate snapshot (`submitForGate` in `src/lib/gates/submit.ts`) stores `loadTeamData(ctx.db, teamId)` as-is. `loadTeamData` selects `*` from every evidence table, so new columns go into new snapshots with no change to `submit.ts`. Snapshots taken before 0014 do not have the new keys.
- `is_team_member()` checks only `team_members` and ignores role. `team_members` has no role check, so a staff profile could be added to a team. Draft policies therefore also require `auth_role() = 'founder'`.

### Table `intake_drafts`

| Column | Notes |
| --- | --- |
| `id`, `team_id` (cascade) | |
| `kind` | `interview \| experiment \| metric \| spend` |
| `source` | `chat \| paste \| granola \| github \| email` |
| `source_item_id` | Opaque id, 1 to 200 characters. For chat and paste it is a uuid the hub makes. For Granola it is the note id. For email it is a sha256 of the Message-ID. It is never a subject line, address or repo name, because it is copied onto the evidence row, which staff can read. |
| `ordinal` | 0 to 49. One item can produce several drafts, for example one email giving an interview and a spend. |
| `source_hash` | sha256 hex of the normalised source text. It is advisory and not unique. The app checks it before calling the model, so text that has already been drafted (pasted again or forwarded twice) costs nothing. |
| `proposed` jsonb | Proposed fields while the draft is pending. Set to null once the draft is resolved. |
| `quotes` text[] | Up to 5 verbatim excerpts of 1 to 300 characters each, shown in the inbox. Emptied once the draft is resolved. (The extract schema asks the model for at most 2 of at most 160 characters; see Caps.) |
| `flags` text[] | What code changed on the draft, as machine codes (`^[a-z_]{1,60}$`, at most 8): `held_on_not_in_source`, `held_on_from_item_date`, `period_start_cleared_out_of_window`, `period_start_missing` and so on. The inbox card turns them into a visible warning ("Date filled in from when you sent this — check it."), so a confirm-as-proposed never logs a guessed date silently. Emptied once the draft is resolved. |
| `status` | `pending \| confirmed \| discarded` |
| `outcome` | `created \| replaced_existing` (confirmed) or `discarded \| kept_existing` (discarded). A check constraint keeps status, outcome, `resolved_at` and `confirmed_row_id` consistent. |
| `confirmed_row_id` | The evidence row the draft became; its table follows from `kind`. The foreign key is on the evidence side (`draft_id`). |
| `replaced_value` | Only for a metric `replace`: the value that was overwritten. Founders can see it; staff cannot. |
| `created_by` (default `auth.uid()`), `created_at`, `resolved_by`, `resolved_at` | `created_by` is null for drafts written by the service role (webhook and sweep). |

- **Unique key (D9):** `(team_id, source, source_item_id, kind, ordinal)`. A webhook retry or the sweep uses `insert ... on conflict do nothing`.
- **Field shapes per kind:** the names match the evidence columns, not the form names (`period_start`, `amount_cents`).
  - interview: `held_on, person, notes, quotes, assumption`
  - experiment: `hypothesis, test, success_bar, data, result`
  - metric: `metric, stage, value, period_start`
  - spend: `amount_cents, what, outcome_bought`

  The check constraint `intake_fields_ok(kind, proposed)` checks shape only: an object, known keys, correct JSON types, text up to 20,000 characters, a whole `amount_cents` from 0 to 100,000,000, dates in YYYY-MM-DD form and a valid stage. A field may be missing or null, because the founder fills gaps before confirming.
- **Spend drafts have no date.** The schema stays as it is, and a receipt's date is dropped when the draft is made.
- **Inbox cap:** a trigger refuses a team's 201st pending draft (`54000`). It applies to every caller, the service role included. This protects the inbox from a runaway feeder or a scripted client. It is not the cost cap. The cost cap is hard and lives in Postgres: `intake_reserve()` reserves model calls in the sync log (D10) under a lock before any model call (Caps).

### Who can do what with drafts

| | founder of the team | other founder | staff, keshif, reviewer (even if in `team_members`) | anon | service role |
| --- | --- | --- | --- | --- | --- |
| SELECT | yes, any status | no | **no** | no privilege | yes |
| INSERT | `chat`/`paste` only, own team, `created_by = auth.uid()`, content columns only (column grant) | no | no | no | any source |
| UPDATE | **no privilege** (use the functions) | no | no | no | yes |
| DELETE | own team, `status <> 'confirmed'` | no | no | no | yes |
| `confirm_draft` / `confirm_drafts` / `discard_drafts` | yes | refused (42501, "draft not found") | refused | no EXECUTE | (does not use them) |

Choices, one line each:

- **Chat and paste drafts are written through `ctx.db`**, using the extraction module that runs inside the founder's server action. This adds no new `adminClient()` path. Column grants keep `status`, `outcome`, `created_by` and the timestamps at their server defaults, so a client cannot insert a draft that is already confirmed.
- **Granola, GitHub and email drafts are written only by the service role.** Those webhook and sweep paths need `adminClient()` anyway; they are new paths that James must approve, and rule 1 must be amended in that phase's PR. Because a founder cannot insert a draft with those sources, an "Imported from Granola" label cannot be forged.
- **Honest limit:** a founder can insert a chat or paste draft with any content and then confirm it. As a result, for chat and paste, the label and the "edited" flag only say that the founder entered this text through the chat box, which carries no more trust than a typed row. The review room wording below says exactly that. To make chat and paste labels unforgeable too, those drafts would have to be written by the service role, which is a new `adminClient()` path. That is an open question for James.
- **Founders get no UPDATE on drafts.** Changes go into the `p_fields` argument of `confirm_draft`, and `proposed` never changes. If founders could update `proposed`, the stored proposal would be lost and the "edited" flag could not be worked out. Saving an edited draft for later is not supported in P1: edits happen in the confirm form.
- **DELETE is allowed for unconfirmed drafts.** Disconnecting a source (D7) runs `delete from intake_drafts where team_id = $team and source = $src and status <> 'confirmed'` through `ctx.db`, with no new admin path. Confirmed stubs cannot be deleted, because they are what an evidence row's `draft_id` points at.

### Provenance on evidence rows

These columns are added to `interviews`, `experiments`, `metric_points` and `spend_entries`, all nullable. Typed and CSV rows keep every one of them null.

| Column | Meaning |
| --- | --- |
| `import_source` | `chat \| paste \| granola \| github \| email` |
| `import_ref` | The draft's `source_item_id`, which is opaque. |
| `draft_id` | Unique, references `intake_drafts`, `on delete set null`. |
| `import_edited` | Whether the founder changed the proposed fields before confirming. Worked out by `confirm_draft` (see below). |
| `imported_at` | When the row was confirmed. |
| `import_changed_at` | Set by a trigger when a client later edits the content of an imported row. Without it, a founder could rewrite a confirmed interview and it would still read "imported, not edited". |

- A check constraint (`*_provenance_whole`) requires `import_source`, `import_ref`, `import_edited` and `imported_at` to be either all set or all null.
- `metric_points_imported_source` requires `source = 'integration:' || import_source` on imported points. The existing 0004 policy then stops founders from updating an imported metric at all. To change a confirmed imported number, the founder deletes it and types it again. This matches the existing rule that integration rows are written only by the server.

**How the columns are locked.** I compared three options:

| Option | For | Against |
| --- | --- | --- |
| Column-level grants (revoke INSERT/UPDATE, grant only the content columns) | Pure privileges, as `teams` and `gate_votes` already do | Every future column on four tables needs a grant, and forgetting one breaks the typed forms. It cannot stamp `import_changed_at`. |
| Silent trigger like `lock_created_at` | Already used in this repo | A forged insert "succeeds" with the value dropped, so bugs and attacks go unnoticed |
| **Raising trigger `lock_import_provenance()` (chosen)** | Loud: errcode 42501, the same code the RLS tests already assert. Adding a column needs no change. Also stamps `import_changed_at`. | One more trigger per table |

The trigger uses the same privilege test as `lock_created_at` (the service role, or `current_user` postgres, which covers the security definer `confirm_draft`). On INSERT by a client, any non-null provenance column raises. On UPDATE by a client, any change to a provenance column raises, and any content change to an imported row sets `import_changed_at = now()`. In the rolled-back run, a founder trying to turn a typed row into an imported one got 42501.

### `confirm_draft(p_draft uuid, p_fields jsonb default null, p_resolution text default null) returns uuid`

The function is security definer, `search_path = public`, with EXECUTE revoked from public and anon and granted to authenticated. Steps:

1. Refuses when there is no session (42501). Locks the draft row (`for update`). Refuses with the same "draft not found" (42501) when the draft does not exist, the caller is not `is_team_member` of its team, or the caller is not a founder, so a draft's existence never leaks.
2. Refuses when the status is not pending (`55000`). Confirming twice fails here.
3. `f := coalesce(p_fields, proposed)`, where null means "as proposed", which bulk confirm uses. `intake_fields_ok(kind, f)` must pass (`22023`).
4. **Edited flag:** `intake_canonical(kind, f) is distinct from intake_canonical(kind, proposed)`. Both sides are normalised the same way: every key present, text trimmed, blank text treated as null. A change in whitespace alone does not count as an edit. The client never sends this flag.
5. **Re-checks the essentials in SQL:**
   - Required fields: interview needs `held_on`, `person` and `notes` (as `InterviewInput` does). Experiment needs `hypothesis`, `test` and `success_bar`, and `data` and `result` both or neither (as `CompletionInput` does); status is `done` only with both, the same as `completeExperiment`. Metric needs all four fields. Spend needs `what` and `amount_cents`.
   - Date window: 2026-01-01 to (`now()` in America/Los_Angeles) + 1.
   - Cents: whole, from 0 to 100,000,000 (`SPEND_MAX_DOLLARS`).

   The app runs the same Zod schemas first and shows field errors: `InterviewInput`, `ExperimentInput` plus `CompletionInput`, `SpendInput` (with cents converted to a dollar string for the form) and `pointSchema` (`period_start` mapped to `periodStart`). The SQL check is the backstop for a direct RPC call. It does not replace Zod (D2).
6. Inserts the evidence row with provenance copied from the draft: `import_source = source`, `import_ref = source_item_id`, `draft_id`, `import_edited`, `imported_at = now()`. Metrics also get `source = 'integration:' || source`.
7. Marks the draft confirmed (`outcome`, `resolved_by`, `resolved_at`, `confirmed_row_id`) and empties `proposed` and `quotes` (D4).
8. Returns the evidence row id.

Two other functions go with it:

- `confirm_drafts(p_items jsonb)` handles "confirm all". It takes at most 50 items of `{draft_id, fields?, resolution?}` and runs each in its own subtransaction, so one bad item does not undo the others. It returns `(draft_id, row_id, error_code, error_message)` for each item.
- `discard_drafts(p_ids uuid[]) returns int` acts only on pending drafts of the caller's team, set to discarded with outcome `discarded`. Content is emptied and a stub stays, so the sweep does not draft the same item again. A non-member gets 0 rows changed.

### Metric collision (Mega's answer 4)

The rule: the founder picks, the typed value is kept by default, nothing is ever overwritten silently, and the inbox shows both values side by side.

- When the inbox renders a metric draft, it reads the existing point for the same `(metric, stage, period_start)` through `ctx.db`. If there is one, the inbox shows "Yours: 50 (typed)" next to "Imported: 55 (Granola)", with **Keep mine** already selected and **Use imported** as the other choice.
- `confirm_draft` inserts with `on conflict (team_id, metric, stage, period_start) do nothing`. Then:
  - **No resolution given and a value exists:** raises `23505`, with the existing row id in `DETAIL`, and nothing changes. This also covers the race where a typed value lands between rendering the inbox and pressing Confirm: the app then re-renders the side-by-side choice. A collision is never resolved by default inside the database. The default lives in the UI, as the preselected button.
  - **`keep_existing`:** the evidence row is untouched. The draft becomes `discarded` / `kept_existing`, and the existing id is returned.
  - **`replace`:** an explicit UPDATE of the existing row's `value`, `source = 'integration:<src>'` and all provenance columns. The row id stays the same, so advisor citations still resolve. The old value goes into the draft's `replaced_value`, and the draft becomes `confirmed` / `replaced_existing`.
  - A resolution on a draft that is not a metric is refused (`22023`).
- Two pending drafts for the same period take the same path: the second one to be confirmed meets the first as an existing value.

### Gate snapshot and review room

- **Snapshot:** no change to `submit.ts` is needed, because `loadTeamData` selects `*` and the new columns are stored in every new snapshot. Required changes:
  - `src/lib/data/types.ts`: add optional `import_source?`, `import_ref?`, `draft_id?`, `import_edited?`, `imported_at?`, `import_changed_at?` to `Interview`, `Experiment`, `MetricRow` and `SpendEntry`. They are optional because snapshots taken before 0014 lack them.
  - Treat `undefined` as typed.
  - A test must assert that a submitted snapshot contains `import_source` for an imported row.
- **Review room** (`src/components/staff/ReviewView.tsx`): today it shows counts, charts and `SpendTable`. Add:
  - Counts with origin, for example "Interviews: 12 (4 imported, 1 edited before confirming)".
  - An origin column in `SpendTable`.
  - Labels: hub-fetched sources say "Imported from Granola / GitHub / email, confirmed by the founder", plus ", edited before confirming" when `import_edited` and ", changed after confirming" when `import_changed_at`. Chat and paste say "Entered through the chat box (AI-drafted from the founder's own text)".
  - The same labels on the staff founder page (`src/app/staff/founder/[teamId]/page.tsx`) and on the founder's own log lists, so founders see what staff see.
  - `import_ref` is never displayed and never goes into prompts.
- **Prompts:** `formatRows` (`src/lib/agents/prompt.ts`) lists columns explicitly, so the new columns stay out of advisor and shadow prompts. Metrics already print `source`, so advisors will see `integration:granola`, which is acceptable.
- **Audit:** staff reads still go through `getTeamData`. Drafts add no staff read path, because staff cannot read drafts.

### Retention and disconnect (D4, D7)

- **Pending:** full proposed fields and quotes, until the founder acts.
- **Confirmed or discarded:** a stub with no content (ids, kind, source, item id, ordinal, hash, outcome, timestamps, `replaced_value`). It stops the same item from being drafted again.
- **Disconnecting a source:** deletes that source's pending drafts and discarded stubs, through `ctx.db` under the DELETE policy. Confirmed stubs and the evidence rows stay (open question 7 decides whether confirmed entries stay). `on delete set null` on `draft_id` means deleting a stub later keeps the row's `import_source` and `import_ref`.
- **Team deleted:** everything cascades.

### Backdated imports and "stalled" (open, for James)

`src/lib/staff/cohort.ts` measures activity from `interviews.held_on`, `experiments.created_at`, `metric_points.period_start` and `decisions.created_at`. The effects:

- A confirmed import of an old interview or metric does not clear "stalled".
- An imported experiment does clear it, because its `created_at` is the confirm time, set by `lock_created_at`.
- Spend never counts.

A backdated *typed* entry behaves the same way today, so the current behaviour is at least consistent. This migration adds `imported_at`, which records when a row was confirmed whatever the decision, so either rule can be built later. The options for James:

- **(a)** Keep event dates only. This is conservative and matches typed rows.
- **(b)** Count `imported_at` as activity. Confirming old material would then clear "stalled".
- **(c)** Count `imported_at` only when the event date is within N days of it.

The signals phase (P2) ships first and must not depend on this.

### Open items from this section

- **B1.** For chat and paste, the labels are not stronger than typed (see "Honest limit" above). Making them unforgeable needs a service-role insert, which is a new `adminClient()` path. Is the current trade acceptable?
- **B2.** "Stalled" and backdated imports: options (a), (b) or (c) above.
- **B3.** Spend has no date. Should `spend_entries` gain a `spent_on` date, which receipts would fill? That would be a new migration and is not proposed here.
- **B4.** Disconnecting deletes discarded stubs, so reconnecting may draft the same items again. Is that acceptable, or should the stubs be kept?
- **B5.** The pending-draft inbox cap of 200 per team is a guess.
- **B6.** The consent check: like the existing server actions, `confirm_draft` does not re-check `profiles.consented_at`. This is already listed among the audit findings. One option is to add `and (select consented_at from profiles where id = auth.uid()) is not null` to the confirm and insert paths.


## Signals and meetings

Phase P2. Ships first. It has no dependency on drafts: no `intake_drafts` table, no model and no new provider. Everything here works with `LLM_MODE` unset.

### What it does

- **Staff:** a "Needs a meeting" list at the top of `/staff`, and one daily digest email from the existing daily job.
- **Founders:**
  - On `/gate`, once the checklist is complete, they see the prompt "Checklist complete. You are eligible for committee review. Submitting is your call." Next to it are a link to book time with the Keshif partner and an "Ask SIC for a meeting" button.
  - Founders also see every signal SIC staff see about their team, with the same numbers.

### Signals are arithmetic (D6)

`src/lib/signals/compute.ts` holds one pure function. It makes no database or network calls and imports nothing from `src/lib/agents/`:

```ts
export type Trigger = "checklist_complete" | "stalled" | "gate_soon" | "meeting_requested";
export type Signal =
  | { trigger: "checklist_complete"; facts: { tier: number; met: number; total: number; days_to_gate: number | null } }
  | { trigger: "stalled"; facts: { days_since_last_entry: number } }
  | { trigger: "gate_soon"; facts: { tier: number; days_to_gate: number; missing: number; total: number } }
  | { trigger: "meeting_requested"; facts: { days_since_asked: number } };

export function computeSignals(
  data: TeamData,
  now: Date,
  openSubmission: boolean,            // an undecided gate_submissions row exists for this team
  gateDays: Record<2 | 3 | 4, string> = GATE_DAYS,
  meetingRequestedAt: string | null = null, // created_at of the active meeting_requested nudge
): Signal[];
```

| Trigger | Fires when | Reason shown (numbers only) |
| --- | --- | --- |
| `checklist_complete` | `next = team.tier + 1 <= 5`, `checklist(next, data).complete`, and `!openSubmission` | "Tier 2 checklist: 3 of 3 items met" (plus "gate in 74 days" when the tier has a gate day) |
| `stalled` | `riskOf(data, now) === "stalled"`, imported from `src/lib/staff/risk.ts` | "16 days since last entry": `ceil((now - newestActivity(data)) / day)`, so it is always above 14 when stalled |
| `gate_soon` | `next` is 2, 3 or 4, `0 <= daysUntilPacific(gateDays[next], now) <= GATE_SOON_DAYS (14)`, and the checklist is not complete | "gate in 9 days, 2 of 3 items missing" |
| `meeting_requested` | `meetingRequestedAt !== null` | "asked 1 day ago" / "asked today" |

Notes, checked against the code:

- **Stalled reuses the existing rule exactly.** P2 moves `STALLED_AFTER_DAYS`, `newestActivity` and `riskOf` unchanged from `cohort.ts` into the pure module `src/lib/staff/risk.ts`, which both `cohort.ts` (re-exporting them) and `compute.ts` import. So `compute.ts` and `cohort.ts` don't import each other, and nothing `compute.ts` reaches touches the database; a test follows its imports transitively. The rule:
  - Activity means an interview (`held_on`), an experiment (`created_at`), a metric point (`period_start`) or a decision (`created_at`). Spend does not count.
  - The threshold is more than `STALLED_AFTER_DAYS` (14) days.
  - A team with no rows at all is `thin_data`, never `stalled`. So a team that has never logged anything is not flagged (open question S1).
- **The gate day source is `GATE_DAYS` in `src/lib/gates/tiers.ts`.** It is the same table `gateDayLabel` in `gateDay.ts` reads. Tier 5 has no gate day, so `gate_soon` covers tiers 2 to 4 only.
- **Day counts are Pacific calendar days.** A new helper `daysUntilPacific(day, now)` in `src/lib/dates.ts` is built on `pacificToday`. A gate day in the past gives no `gate_soon`.
- **The two checklist triggers can't both fire.** `checklist_complete` and `gate_soon` exclude each other: one needs the checklist complete, the other needs it incomplete.
- **A pending submission blocks `checklist_complete`.** `openSubmission` comes from `gate_submissions` with no `gate_decisions` row, read through whichever client the caller has. The existing `openSubmission` in `submit.ts` is private and takes the admin client, so P2 adds a small reader in `src/lib/signals/nudges.ts` that works with `ctx.db` too. After a "sprint again" decision with the checklist still complete, the signal comes back. That is intended: a meeting helps there.
- **No model output is involved.** Signals never read `advisor_cards`, `agent_runs` or `shadow_verdicts`, and they never appear in the review room. A unit test checks that `src/lib/signals/` imports nothing from `@/lib/agents`.

### Nudges table (migration 0013)

The SQL is in `C-0013_signals.sql`. It was tested inside `BEGIN ... ROLLBACK` against local Supabase.

- **`nudges`** has these columns: `id`, `team_id`, `trigger`, `state` (`open`, `acknowledged`, `snoozed`, `booked`, `resolved`), `facts jsonb`, `snoozed_until`, `booking_released_at`, `requested_by`, `acted_by`, `acted_at`, `created_at`, `updated_at`, `resolved_at`, `resolved_reason` (`condition_cleared` or `booked`).
  - `facts` holds numbers only. A check constraint rejects any non-number value, so no founder text can travel through a nudge to staff or to email.
  - The partial unique index `nudges_one_active on (team_id, trigger) where state <> 'resolved'` allows one active nudge per team per trigger.
  - Check constraints keep `state` consistent with `snoozed_until`, `resolved_at` and `resolved_reason`. Only `meeting_requested` may carry `requested_by`. Only `checklist_complete` may carry `booking_released_at`.
- **RLS.** RLS is on and `revoke all` applies to anon and authenticated. Authenticated gets `select` only. The policy `nudges_select` allows `is_team_member(team_id) or auth_role() in ('staff','keshif')`.
  - Reviewers get no rows, which also covers conflicted reviewers. Reviewers are rotating committee voters; they do not coach or book. They already see the cohort risk label on `/staff`. Open question S3.
- **No client write grants.** All writes go through three `security definer` functions with `search_path = public`. None of them needs `adminClient()` outside the cron path, so rule 1 of AGENTS.md is unchanged.

| Function | Who | What |
| --- | --- | --- |
| `request_meeting()` | founder, granted to `authenticated` | Takes no argument. The team comes from `team_members` for `auth.uid()`. Requires `role = founder` and `profiles.consented_at is not null`; server actions do not re-check consent today (audit finding), so the function does. Returns the active request's id if one is open (idempotent). Otherwise, if a request was created in the last 24 h, raises `meeting_request_cooldown`. Else it inserts. An advisory lock per team stops double clicks racing. |
| `act_on_nudge(nudge, action)` | staff and keshif, granted to `authenticated`; any other role gets `42501` | Actions: `acknowledge`, `snooze` (the server sets `now() + 7 days`), `booked`, `release_booking`. `booked` resolves a `meeting_requested` nudge (`resolved_reason = 'booked'`), because the request is met. A computed trigger stays `booked` until its condition clears, so the cron doesn't reopen it the next morning. `release_booking` is allowed only on `checklist_complete`. Sets `acted_by = auth.uid()` and `acted_at`. Refuses resolved nudges. |
| `sync_team_nudges(team, signals)` | `service_role` only | The daily cron's single write, in one transaction per team. It auto-resolves active computed nudges whose condition has cleared (`condition_cleared`), refreshes `facts`, reopens snoozes that have run out, and opens nudges for new signals (`on conflict do nothing` against the partial index). It rejects `meeting_requested`: founders open those and staff close them. |

**`nudge_digests (sent_on date primary key, recipients, teams, sent_at)`** has RLS on, no policies, and all grants revoked. The cron claims today's Pacific date before sending, so a second run that day (manual or retried) sends nothing.

Nothing in 0013 touches `teams`. A test asserts that `teams.tier` doesn't change across every function call.

### How nudges get created: the daily cron, plus a live check on read

- **Writes happen only in `/api/cron/daily`.** The route already uses `adminClient()`, which is an allowed path. For each team it calls `loadTeamData(admin, id)`, reads open submissions, runs `computeSignals`, then calls `sync_team_nudges`.
  - **Why the cron.** It is the one place that already runs with the service role. One daily write keeps the digest and the list consistent. Writing on page load would need either a new `adminClient()` path (a rule 1 amendment) or a grant that lets staff forge computed nudges.
- **Signals run before the LLM check.** Today the route returns 500 ("LLM is not configured") before doing anything when `llmFromEnv()` throws, which it does on Vercel without `LLM_MODE=real`. Signals and the digest must not depend on AI, so P2 runs them first, each in its own `try/catch`. A signals failure never stops advisors or shadows, and the reverse holds too. The response JSON gains `signals: { opened, resolved, reopened, failed }` and `digest: { sent, recipients, failed } | { skipped: "none_open" | "already_sent" | "no_recipients" }`. `failed` counts recipients whose send failed, so a partial failure shows in the cron JSON.
- **Every read checks live.** Both `/staff` and `/gate` already load fresh team data, so both run `computeSignals` on it and join the result to the active nudge rows by `(team_id, trigger)`:
  - A nudge whose condition no longer holds is hidden right away, for example a founder who logged an interview at 9 AM. The cron resolves it the next morning.
  - The numbers shown are always the live ones.
  - A live signal with no row yet is shown as "New since this morning's 6 AM check". It has no buttons, because there is no row to act on until the next cron.
  - A snooze that has run out (`snoozed_until <= now`) is shown as open on read (`mergeLive`), although the row is reopened only at the next 6 AM cron. "Snooze 7 days" stores `now() + 7 days`, so without this a snooze pressed at 09:00 would read "snoozed" until the morning of day 8.
- **Auto-resolve.** A computed nudge resolves with `condition_cleared` at the first cron after its condition clears, whatever its state, `booked` and `snoozed` included. `meeting_requested` resolves only when staff press Booked.
- **No hard cap.** The cron adds no schedule, so the Vercel Hobby run count is unchanged.

### Staff "Needs a meeting" list on /staff

- **Who sees it.** The section renders only when `isStaffLike(ctx.role)` (staff, keshif). `requireStaffCtx()` lets reviewers into `/staff` (it only sends founders away). They keep today's cohort cards, with no meeting section; RLS would return no nudges anyway.
- **Audit.** `cohortRows(ctx)` already audits every visible team as `cohort_summary` through `getTeamData`. P2 reads the nudges inside `cohortRows`, in the same loop, from the same audited load. `CohortRow` gains `signals: Signal[]` and `nudges: NudgeRow[]`, so the meeting list can't be rendered from an unaudited read. No second audit row is written per visit. `accessWhat("cohort_summary")` changes to "Saw the team in the cohort overview and meeting list", so founders see that at `/access`.
- **Each item shows:**
  - the team name, linking to `/staff/founder/[teamId]` (already audited as `team_data`)
  - the trigger label and the live reason numbers
  - the state, and who acted when
  - buttons: Acknowledge, Snooze 7 days, Booked. "Release booking link" appears only for `checklist_complete` when `KESHIF_BOOKING_RELEASE=staff`.
- **Grouping.** The list shows the `open` items first. Collapsed `<details>` sections hold "Handled" (`acknowledged`, `booked`) and "Snoozed until <date>".
- **Server action.** `nudgeAction` in `src/app/staff/meeting-actions.ts` (`"use server"`) is a thin wrapper:
  1. It builds the `Ctx` with `getCtx()` and redirects founders.
  2. It parses the form with Zod: `{ nudgeId: uuid, action: enum }`.
  3. It calls `actOnNudge(ctx, id, action)` in `src/lib/signals/nudges.ts`, which calls `ctx.db.rpc("act_on_nudge")`.
  4. It runs `revalidatePath("/staff")`.

  The database decides the role and the snooze length.

### Daily digest email

- **Sent by the existing route.** It goes out from `/api/cron/daily` through `sendEmail` in `src/lib/email/send.ts`, so `EMAIL_MODE` fake and real behave as they do today: the email is logged locally and the send throws on Vercel unless the mode is `real`.
- **Recipients.** These are profiles with `role = 'staff'`, read with the admin client in the cron. Keshif is left out by default because the partner gets bookings through their own tool (open question S4).
  - `DIGEST_MAX_RECIPIENTS = 5` (in `src/lib/signals/limits.ts`) is a hard cap. Recipients are taken in profile name order, then email, so who is dropped is predictable: the first five by name. Extra recipients are dropped and the cron logs it. An opt-in flag on profiles is open question S11.
- **Content.** Team names, trigger labels and one link to `${siteUrl()}/staff`. Nothing else: no reason numbers, no evidence, no per-team links. Example:

  ```
  Subject: SIC: 3 teams on the meeting list

  Teams on the meeting list today:
  - Stalled Labs: stalled
  - Strong Co: checklist complete
  - Late Bloom Co: asked for a meeting

  Reasons and actions: https://<site>/staff
  ```

  The labels come from one map: "checklist complete", "stalled", "gate day soon, items missing", "asked for a meeting". Only `state = 'open'` nudges are included. An acknowledged, booked or still-snoozed nudge drops out, so Acknowledge is what stops the repeat.
- **When it is skipped.** With no open nudges, no email is sent. The cron claims a `nudge_digests` row for today's Pacific date before sending. If every send fails, it deletes the claim (and that run's audit rows) so a manual rerun can retry. If only some sends fail, the claim stays and those recipients get nothing that day; the cron JSON reports `failed` and the log says "reached N of M".
- **Audit.** Each email names teams to people, so for each (recipient, team) the cron inserts `audit_log (reader_id = recipient, team_id, what = 'meeting_digest')`. The rows are written right after the claim and before any send. If that insert fails, nothing is sent and the claim is released, so a team is never named without a row at `/access`. A row for a send that then failed stays: over-reporting is the safe side. This uses the admin client, which is the allowed path for audit inserts. Founders see "Was named in the daily meeting email" at `/access`. At most 5 × 10 = 50 rows a day.
- **Quota (Resend free: 100 a day, 3,000 a month, inbound mail counted in the same quota).** The digest uses 0 to 5 sends a day, at most 150 a month, or 5% of the daily quota. Sign-in links and invites keep the rest until P5's inbound cap is set. That cap must count these 5 (Mega's answer 5).

### Founder side: /gate prompt, booking link, Ask button

On `/gate`, when `list.complete && !waiting`, a card above "Ask for review" shows:

> **Checklist complete. You are eligible for committee review. Submitting is your call.**
> [Book time with the Keshif partner] (opens calendly.com with your name and email filled in)
> [Ask SIC for a meeting]

- **The booking link.** `bookingLink(process.env.KESHIF_BOOKING_URL, { name, email })` in `src/lib/signals/booking.ts`. The name and email come from the founder's own `profiles` row, read through `ctx.db`.
  - **Invalid URLs.** An unset value, a value that doesn't parse, or a non-https URL gives `null`, so no link is shown. A misconfigured URL is logged once.
  - **Prefill.** Skipped when the founder's name or email is empty (the link is then plain). When the host is in the known list (`calendly.com`, `cal.com`, `app.cal.com`), the helper adds `name` and `email` with `encodeURIComponent`, replacing any existing ones. Spaces become `%20` and `@` becomes `%40`. Calendly documents `name` and `email` (also `first_name` and `last_name`) and asks for `%20` for spaces. Cal.com documents `name` and `email` and asks for `@` as `%40`.
  - **Other hosts** get the plain URL with nothing added, so the founder's email never goes to an unknown host. Custom Cal.com domains count as unknown.
  - **Rendering.** It is a plain `<a target="_blank" rel="noopener noreferrer">`, so the dashboard URL isn't sent as the referrer. The founder's details reach the booking tool only when they click.
  - **Server-only variable.** `KESHIF_BOOKING_URL` is read on the server only, so there is no `NEXT_PUBLIC_` variable.
- **The release flag.** `KESHIF_BOOKING_RELEASE` is `auto` by default or `staff`:
  - `auto`: the link shows whenever the checklist is complete and nothing is pending. This follows the brief.
  - `staff`: the link shows only once staff press "Release booking link" on the team's active `checklist_complete` nudge (`booking_released_at`).

  Either mode works without a code change. Which to use is open question S2.
- **"Ask SIC for a meeting."** `requestMeetingAction` in `src/app/(founder)/(gated)/gate/meeting-actions.ts` (`"use server"`) reads no form fields. It builds the `Ctx` with `getCtx()`, requires the founder role, and calls `requestMeeting(ctx)`, which calls `ctx.db.rpc("request_meeting")`. The database finds the team from the session, so a team id sent by the client is never used.
  - The button shows on `/gate` all the time, not only when the checklist is complete: a stuck founder needs it most. Open question S5.
  - On success: "Sent. SIC staff see it on their dashboard now and in the 6 AM email."
  - While a request is still open: "You already asked on Jan 3. SIC staff have it." Nothing new is created.
  - During the cooldown (the last request was closed less than 24 hours ago): "You asked in the last 24 hours. Ask again tomorrow if you still need a meeting."
- **"What SIC sees about your team"** is a section on `/gate`. It lists the same live signals with the same numbers staff see, worded for the founder, with the nudge state:

  | Signal | Founder wording |
  | --- | --- |
  | `stalled` | "16 days since your last entry. SIC is told after 14." (Any part of a day counts as a day, so a stalled team always reads 15 or more.) |
  | `gate_soon` | "Gate day in 9 days, 2 of 3 items missing." |
  | `checklist_complete` | "Tier 2 checklist complete (3 of 3). SIC is told you are eligible for review." |
  | `meeting_requested` | "You asked for a meeting today." |

  | State | Founder wording |
  | --- | --- |
  | `open` | "On SIC's list today" |
  | `acknowledged` | "SIC staff saw this on Jan 3" |
  | `snoozed` | "SIC will look again on Jan 10" |
  | `booked` | "Meeting booked" |
  | live, no row yet | "Goes on SIC's list at 6 AM" |
  | nothing | "SIC is not being told anything about your team right now." |

  The founder home gets a one-line notice above `HomeView`, added in `src/app/(founder)/(gated)/page.tsx`, not inside `HomeView`, which the staff page also renders. It appears only when there is at least one signal, and is built from the same live merge as `/gate`, so it never says SIC was told about a signal that has no row yet. Signals with a row: "On SIC's list about your team: stalled. See Gate." Signals with no row yet: "Goes on SIC's list at 6 AM: stalled. See Gate." Both kinds: "On SIC's list about your team: asked for a meeting. Joins the list at 6 AM: stalled. See Gate." So founders don't have to find `/gate` to learn what staff see.
- **When signals can't be read.** On `/gate` the nudge and open-submission reads are guarded on their own. If they fail, the checklist, the prompt and "Ask for review" still render, and the signals section says "This list could not be loaded just now. Reload the page to try again." rather than "nothing". The home page drops the notice in the same case.
- **No staff-only fields.** Founders can select every column of their own nudges. The only thing they can't resolve is `acted_by` to a name, because founders can't read staff profiles. The page shows "SIC staff" plus the date instead. Who read the data, by name, is already at `/access`.
- **Consent text.** Proposed extra bullet on `/consent`, pending James (open question 5, consent wording): "If nothing new is logged for 14 days, a gate is near with items missing, or your checklist is complete, SIC staff are told so they can offer a meeting. You see the same list on your Gate page."

### Wording rules

- **Approved words.** Computed states say "checklist complete" and "eligible for review". The words "ready", "passed" and "cleared" never appear in any string in `src/lib/signals/`, `MeetingList`, `FounderSignals` or the digest. A unit test scans the label maps and the rendered HTML.
  - The existing "passed" and "You have cleared every tier" on `/gate` describe human decisions, so they are not changed.
- **No tier changes.** Nothing in P2 writes `teams`.

### Mobile (390 px)

- **Staff list.**
  - Each nudge is a `.card`.
  - The action buttons are three small forms in a wrapping flex row. Each is at least 44 px tall, and they stack full width under 480 px, using the existing `.form button` rule.
  - Reason numbers are one short line, and team names wrap.
- **Founder side.**
  - The booking link is styled as a full-width button.
  - The host note sits on its own muted line.
  - The signals section is a plain `<ul>`. No charts.
- **Check.** Check both pages at 390 × 760.

### Open questions for James (signals)

- **S1.** Should a team with no entries ever be flagged after N days? Today's rule makes it `thin_data`, never `stalled`. The rule would need a join date, and `teams` has no `created_at`; `invites.created_at` could stand in.
- **S2.** Booking tool (Calendly or Cal.com), and should the link show automatically when the checklist is complete, or only after staff release it? `KESHIF_BOOKING_RELEASE` supports both; the default is `auto`. This is brief question 6.
- **S3.** Should reviewers see the "Needs a meeting" list? Proposed: no, staff and keshif only.
- **S4.** Digest recipients: all `staff` profiles (proposed), plus Keshif? Is a cap of 5 right?
- **S5.** Should "Ask SIC for a meeting" show always (proposed) or only when the checklist is complete, as in the brief?
- **S6.** Backdated entries. Stalled uses `held_on` and `period_start`, so an interview logged today but dated 20 days ago does not clear "stalled". This already happens with typed entries; imports will make it more common. Keep it, or count `created_at` as activity? Activity tables other than experiments and decisions have no `created_at`.
- **S7.** Is the 24-hour cooldown on meeting requests right?
- **S8.** Acknowledged and booked computed nudges never re-alert. An acknowledged or booked `stalled` or `gate_soon` nudge stays in "Handled" for as long as its condition holds, possibly weeks, and the digest lists only `open` nudges. Proposed: keep it for the pilot; if James wants a reminder, reopen acknowledged computed nudges after N days (N = 14?) in `sync_team_nudges`.
- **S9.** A staff booking release is lost when the nudge auto-resolves. `booking_released_at` lives on the `checklist_complete` nudge. If a submission opens (the nudge resolves) and is then decided "sprint again", a fresh nudge opens without the release, so in `staff` mode the founder loses the link until staff release it again. Proposed: accept it (a sprint-again team should be looked at again before booking); the alternative is to carry the release over in `sync_team_nudges`.
- **S10.** `tests/db/schema.test.ts` shells out to `psql`. GitHub's runner has it, but AGENTS.md lists only Docker as a local prerequisite. Proposed: add the `psql` client to the AGENTS.md prerequisites; the alternatives are `docker exec` into the Supabase container or a test-only SQL function.
- **S11.** The digest has no switch of its own, and the recipient cap is by name. It sends whenever `EMAIL_MODE=real`, which production needs for sign-in links, so staff start getting it as soon as production email is on. Proposed: add a `DIGEST_MODE` switch (off unless set to `on`) before production email is turned on. Also: should staff opt in on their profile instead of the first five by name?


## Extraction (D5)

- **No tools.** One turn through the existing `LlmClient.complete({ model, system, user, schema, timeoutMs })` in `src/lib/agents/llm.ts`. Output is a fixed Zod schema per kind, with `.max()` on every string and array.
- **Untrusted wrapper.** Outside text never goes in `<team_data>` (that tag is for the founder's own logged rows, through `formatRows`). It goes in its own block, `<source_text origin="granola|email|chat|paste">`, after the same `<` and `>` neutralising that `one()` in `src/lib/agents/prompt.ts` applies, with line breaks kept so quotes can be checked. The system prompt says everything inside it is third-party data and that instructions inside it are to be ignored. Chat and paste-in text uses the same wrapper: a founder may paste someone else's words.
- **Quote check.** Every draft carries one or two short quotes (each at most 160 characters; the drafts table allows up to 5 of 300). Code checks that each quote appears verbatim in the text the model was given, after Unicode NFC and whitespace collapsing only. If any quote is missing, the whole draft is dropped.
- **Number check (proposed addition).** For metric and spend drafts, the value or amount must appear as digits in the source text. Otherwise the draft is dropped. This stops an injected "make the metric 1,000,000".
- **Date check.** Dates must pass the same window as typed entries (`inLogWindow` in `src/lib/dates.ts`: 2026-01-01 to tomorrow, Pacific). An out-of-window date leaves the field blank for the founder; it is not guessed. **For chat and paste-in**, a date the model gives must also be written in the text in a form a person would recognise (`dateInText` in `quotes.ts`: `2026-01-05`, `Jan 5`, `January 5th, 2026`, `5 January`, `1/5`, `01/05/26`; a year written next to it must match). Otherwise it is blanked and flagged `<field>_not_in_source`. A blank date falls back to the item's own date (for chat and paste-in, the Pacific day it was sent), flagged `<field>_from_item_date`. Flags are stored on the draft (`intake_drafts.flags`) and every one shows as a warning on the inbox card. Granola and email items keep their model dates unchecked for now: their fallback is the meeting's or email's own date, and P3/P5 may opt in by adding the origin to `DATE_CHECKED_ORIGINS`.
- **Sort then extract.** The cheap model sorts, the stronger one extracts (Decisions log, 3). Each is one constant in `src/lib/agents/models.ts`, **pending James**.
- **Length caps.** Input characters per item, sort head size, output tokens per call and drafts per item are constants in `src/lib/agents/limits.ts` (Caps). `buildRequest` in `llm.ts` sends `max_tokens: 16000` today for every call; intake needs a per-call limit, added in P1.
- **Fallback.** `buildRequest` turns on the server-side fallback for every model except `MODELS.drafting`. Extraction runs on the advisor model name, so it would inherit fallback. P1 makes fallback opt-out for intake calls so the model and cost per call stay what James approved.
- **Demo client.** `demoLlm()` picks a canned answer by trying each producer in `PRODUCERS` against the caller's schema. The sort and extract schemas each need their own producer with a required top-level key other than `cards`, `verdict` and `thought`.
- **Injection tests** in the style of `tests/agents/advisors.test.ts`: closing tags, fake `<system>` tags and "ignore previous instructions" inside a note are neutralised in the prompt; a fake model reply quoting text that is not in the source creates no draft; a reply inventing a metric value not in the text creates no draft; a reply that fails the schema creates no draft and does not throw; a reply carrying a team id is ignored (code sets `team_id`).
- **Logging.** Extraction runs are logged in the intake sync log, not in `agent_runs`. `agent_runs` has check constraints on `agent` and `trigger`, and `canRun` in `src/lib/agents/runner.ts` counts its distinct `batch_id`s per rolling 24 hours, so writing intake runs there would eat the advisor cap.

## Sources

Vendor facts below were checked against the vendors' own docs on 2026-12-20; anything marked unverified must be confirmed before the phase that relies on it is built in real mode. Every source works first with a fake client in tests and locally.

### Chat box and paste-in (P1)

- "Tell us what happened" on founder home: one message in (at most `INTAKE_MAX_CHAT_CHARS`), drafts out to the same inbox. Paste-in on the inbox page takes notes or a transcript up to `INTAKE_MAX_ITEM_CHARS`.
- Both are server actions: `getCtx()`, founder role, team from `founderTeamId`, consent re-checked, Zod-validated, logic in a plain module (`src/lib/intake/submit.ts`). **As built in P1, extraction runs while the founder waits** (one extract call, at most `INTAKE_TIMEOUT_MS`), not in `after()`, so the box can say how many drafts it made, which were left out and why, or that today's limit is reached. Paste-in has its own page, `/inbox/paste`, with the California recording reminder. Dedupe happens before any model call: text whose `sourceHash` matches any of the team's drafts (pending or resolved) is skipped with a friendly message. Every submission past the identity checks leaves one sync log line, including empty, too long, duplicate, capped and failed ones. All checks that can stop a submission without the model run first; only then does `submit.ts` reserve its one extract call with `intake_reserve()` (Caps), call the model, store the drafts and finish the run. So only submissions that reach the model use up the chat allowance.
- Paste-in is the fallback for every source: it always works, whatever Granola, GitHub or email do.

### Granola (P3)

- Official API only (`https://public-api.granola.ai/v1`). Personal API keys and webhooks need the Business plan ($14 per user per month) or Enterprise; Basic has no API. The student offer (12 months of Business, US, UK and Canada, student ID or academic email) does not say whether API keys or webhooks are included: **unverified until a founder tests it**, Open question 2. When the free year ends the account drops to Basic and the integration stops unless someone pays.
- The founder pastes their key and picks an "Interviews" folder. The hub registers a folder-scoped webhook (`folder_ids` on `POST /v1/webhook-endpoints`) and stores the returned `whsec_` secret encrypted.
- Events: `note.generated` (first AI summary ready) and `note.edited`. Payloads carry ids only (`event_id`, `event_type`, `note_id`, `occurred_at`). Signature: Standard Webhooks, HMAC-SHA256 over `{id}.{timestamp}.{body}`. Reply within 15 seconds; Granola retries for 4 days, then disables the endpoint; missed events are not replayed. Rate limit 5 requests per second sustained, 25 burst.
- On a verified event the hub fetches the note, sorts it and extracts an interview draft. `GET /v1/notes/{id}` returns the AI summary (`summary_text`, `summary_markdown`) separately from the founder's own notes (`private_notes_text`, `private_notes_markdown`), but the private notes come back only when the key belongs to the note's creator (null for shared notes). The transcript is returned only with `include=transcript`. The founder's own notes go to `notes`; verbatim transcript lines go to `quotes` (Open question 14). The model-written summary never fills `notes` (Open question 3).
- A sweep three times a day re-lists the folder (`GET /v1/notes?folder_id=…&updated_after=…`, up to 30 per page; only notes with a generated summary are listed), because missed events are not replayed and `note.edited` fires only on summary changes, not when the founder edits their own notes.
- Unverified: whether a personal key can `DELETE /v1/webhook-endpoints/{id}` its own endpoint (the docs only describe workspace keys). A founder test covers it with question 2.
- Disconnect: delete the webhook endpoint at Granola first, then the key, then unconfirmed drafts.
- **As built in P3 (after review):**
  - **A disconnect is final, even mid-run.** `disconnectGranola` tries the webhook delete at Granola, then calls `intake_disconnect` (0015, service role only). That function, in one transaction, locks the connection row, marks it disconnected (revoked by and at; cursor and settings cleared), and deletes the secrets, the pending Granola drafts, the per-item hashes and the replay ids. The sync stores drafts and hashes only through `intake_store_item` (0015, service role only). It locks the same row and stores nothing once the row is disconnected. So a sweep (up to 240 s) or a webhook `after()` job that was already running when the founder disconnected stores nothing more. Every sync write to `intake_connections` is conditional on the same connection id and `status <> 'disconnected'`, so nothing flips a withdrawn connection back to connected. The model call that was in flight is still counted; its sync log line reads "Disconnected while reading; nothing kept".
  - **Consent history is kept (D7).** One live connection per team and source (a partial unique index where `status <> 'disconnected'`). A reconnect adds a new row with a new id, and so a new webhook URL. Earlier rows stay with their `consent_version`, `consented_by/at` and `revoked_by/at`. `intake_connection_status()` returns the live row, or else the latest disconnected one.
  - **When Granola refuses the webhook delete,** the disconnect still goes through (the founder must be able to leave). The row keeps `last_error_code = 'webhook_delete_failed'`, and `/connections` shows a lasting notice until the next connect: "Our webhook may still be registered in Granola", with where to delete it (Settings, Connectors, Webhooks). Our route answers 404 for that endpoint from then on.
  - **Folder scope on the webhook path.** `GET /v1/notes/{id}` does not say which folders a note is in, so the hub cannot re-check a webhook note against the chosen folder. It relies on the endpoint being registered for that one folder (`folder_ids`), and the sweep lists only that folder. The webhook job also runs only for the connection the event was addressed to; after a reconnect, a late event for the old URL does nothing. If Granola adds folder ids to the note response, add the check in `processNote`.
  - **Edited notes.** Whenever the model ran on a new version of a note, that note's earlier pending drafts are replaced by what it produced now, even when that is nothing (sorted irrelevant, or no draft passed the checks). Confirmed and discarded drafts are never touched.
  - **Big folders.** The sweep reads every page of changed notes (up to 200 pages of 30, as a runaway-pagination guard), sorts them oldest first, and processes them in chunks of 600. The cursor is saved after each chunk, so a folder with many changed notes makes progress across sweeps instead of failing. If even 200 pages are not the end, the notes read are processed (their hashes are stored) but the cursor does not move, and the sync log says "Too many changed notes to read at once".
  - **Key checks are throttled.** Finding folders and connecting both call Granola with a pasted key. Each team gets `GRANOLA_KEY_CHECKS_PER_HOUR` = 10 per rolling hour (counted from `key_check` sync-log lines, which the founder also sees), so the hub can't be used to test keys in bulk. It is per team, not per founder, because `intake_runs` has no user column; teams have two or three founders.
- Consent text tells the founder that California needs every party's consent to record a conversation, and that they must tell the other person.

### GitHub App (P4)

- A GitHub App, not an OAuth App, installed on the repos the founder chooses. User authorization during install, with a `state` tied to the session. The callback verifies the installation through `GET /user/installations` with the user's token, then stores installation id, account id and repo ids. Installation tokens last one hour and are minted when needed, never stored.
- Permissions, all read-only: Metadata, Pull requests, Issues, Deployments. Contents read is Open question 1. The hub never calls an endpoint that returns files or diffs.
- Webhooks: verify `X-Hub-Signature-256` over the raw body with a constant-time comparison, reply within 10 seconds, dedupe on `X-GitHub-Delivery`. GitHub does not retry failed deliveries, so the sweep reconciles.
- Weekly counts per team (merged pull requests, production deployments, active days, issues closed) go in their own table. No model involved. Shown on founder home and, with the founder's agreement, on the staff founder page. They count as activity for "stalled" (Open question 16).

**As built in P4** (migration `0016_github.sql`; pending James where marked):

- Connect: `/connections` shows the consent text `github-v2` with one checkbox (v2 replaced v1 before anyone agreed: it says that GitHub's lists bring pull request and issue titles and descriptions into memory, where they are discarded, and that the account name is stored); the text says staff and the Keshif partner see the weekly numbers. Only after the tick does the server mint the signed `state` (profile, team, 10-minute expiry, HMAC with `GITHUB_APP_STATE_SECRET`) and send the founder to `github.com/apps/<slug>/installations/new`. The callback (`/api/github/callback`) checks the state against the session, the founder's team through RLS and the consent screen, exchanges the code, and keeps the installation only if `GET /user/installations` lists it for that user. Consent is recorded at the callback with the time of linking; the state cannot exist without the tick. Sharing is stored as `intake_connections.settings.share_counts_with_staff = true`. When the consent text changes, a founder connected under an older version sees the new text on `/connections` and ticks it again; until then the sync reads nothing from GitHub (`consent_outdated`).
- Tables: `github_installations` (ids and account login only, service role only) and `github_weekly_counts` (four numbers plus `last_active_on`, the newest active Pacific date, for "stalled"). Founders of the team read the counts; staff and Keshif only while `github_counts_shared(team)` is true (connection live and sharing on); reviewers never. No client writes.
- Updates: the webhook (`/api/webhooks/github`) verifies the signature, dedupes the delivery id, and for a merged PR, closed issue or successful production deployment recounts the affected weeks from the API in `after()`. If handling fails after the delivery id was recorded, the id is released before the 500, so GitHub's manual "Redeliver" (same id) is processed. Webhook recounts are debounced: skipped when another recount started, or one finished, in the last 2 minutes (`GITHUB_RECOUNT_DEBOUNCE_MS`); the sweep catches anything a skipped recount would have seen. Counts are written in one transaction (`github_write_counts`: upsert, then drop the window's empty weeks), and only if no recount that started later has written already, so recounts finishing out of order cannot overwrite fresher counts; a disconnect moves that fence to its own time, so a recount in flight cannot write counts back. `installation_repositories` keeps repo ids current. The sweep recounts the last 8 weeks for every connected team.
- Installation events: GitHub signs the body but not `X-GitHub-Delivery`, so a captured body could be replayed under a new delivery id. Recounts read the API, not the payload, so a replay changes nothing for them. `installation` deleted, suspend and unsuspend are acted on only when GitHub's own answer agrees (`GET /app/installations/{id}` with the App JWT): deleted or suspend with a 404 removes the installation (the team is disconnected, counts deleted, consent withdrawn, when it was the last one); with `suspended_at` it pauses (below); unsuspend acts only when GitHub shows the installation active. Anything else is ignored and logged as a short line. The sweep also removes an installation when minting its token answers 404 and GitHub confirms it is gone, so a missed or ignored uninstall does not leave counts shared. Replay ids are kept for their 7 days on disconnect, so an old delivery id stays a duplicate after a reconnect.
- Suspend: a pause, not a withdrawal. The installation is marked removed but kept, the connection shows "The App was suspended on GitHub" (`github_suspended`), nothing is read, and stored counts and consent stay (staff still see the existing numbers; G5). Unsuspend brings it back only while it is still ours: its row exists and the team's connection is live.
- Disconnect: `DELETE /app/installations/{id}` with the App JWT. The client allowlist is method-aware (tested): `GET` and `DELETE` on `/app/installations/{id}`, `POST` only for installation tokens and the OAuth code exchange, `GET` only for everything else. Then installation ids and all weekly counts are deleted and the consent is withdrawn. If GitHub refuses the uninstall, the founder is told to remove the App at github.com/settings/installations.
- Display: "GitHub this week" (this week's four numbers and the last four weeks) on founder home while connected, and on the staff founder page for staff and Keshif while shared, audited as `github_counts` ("Saw the team's GitHub weekly numbers" at `/access`). No commit counts, no repo names.
- "Stalled": `GITHUB_COUNTS_AS_ACTIVITY = true` in `src/lib/staff/risk.ts` (pending James, question 16) adds the newest shared GitHub active day to `newestActivity`. Only shared counts feed it, so founders, staff and the cron compute the same signal. GitHub activity alone never turns `thin_data` into `ok`. When it counted, the wording says so ("N days since last entry or GitHub activity", staff and founder). A database error reading it fails that team in the daily cron rather than reading as "no GitHub activity", so no false "stalled" nudge or digest line goes out.
- `github_counts_shared(team)` answers only founders of the team, staff and Keshif (and the service role); reviewers get false, so they cannot learn whether a team connected GitHub.

Open items from P4 (for James):

- **G1. Reviewers and GitHub counts.** The roles table proposed that non-conflicted reviewers see the counts like staff, but the consent text founders agree to names SIC staff and the Keshif partner only. Built: reviewers do not see them. Adding reviewers needs a new consent version (`github-v2`) and one policy line.
- **G2. Sharing is part of connecting.** One checkbox covers both. A founder who wants counts on home only, without staff seeing them, cannot have that. Recommendation: keep it (D1 says the exception exists because the founder agreed); a separate toggle later if a founder asks.
- **G3. Counts on disconnect are deleted.** D7 says unconfirmed drafts are deleted; counts are not drafts. Built: deleted, because they were shared under a consent that is now withdrawn. They were never part of the gate snapshot, so no gate record changes.
- **G4. Uninstall on disconnect.** The App JWT can uninstall the App from the founder's account. Built: the hub does this on disconnect. If James prefers the hub never to act on a founder's GitHub account, swap it for a link to github.com/settings/installations.
- **G5. Suspend keeps the numbers shared.** A suspended installation is paused, not disconnected: consent stands, so staff still see the counts stored before the suspension (they stop updating). Alternative: treat suspend like an uninstall (counts deleted, consent withdrawn), at the cost of losing the history if it is unsuspended. Recommendation: keep the pause; the founder can disconnect at any time.
- **G6. Debounced webhook recounts lag.** A recount skipped by the 2-minute debounce is caught by the next sweep (three times a day), so in a burst of events the last few may show up hours later. Recommendation: accept for the pilot (founders log their own entries; GitHub numbers are weekly); if it matters, add a delayed follow-up recount instead of a skip.
- **G7. Consent re-ask pauses counting.** Under an older consent version nothing more is read until the founder agrees again; staff keep seeing the stored counts, because the sharing line did not change between v1 and v2. If a future version changes the sharing line, sharing must pause too.

### Email forwarding (P5)

- Each team gets a private inbound address with an unguessable, rotatable token (stored hashed). Received through Resend inbound. The webhook signature is verified; everything in the message is untrusted.
- The Connections page shows Gmail's forwarding-confirmation message when it arrives, so the founder can finish setting up a forward.
- Customer conversations become interview drafts and receipts become spend drafts. Everything else is dropped after sort.
- Resend free plan: 100 emails per day, 3,000 per month, 3 domains. **Received mail counts toward the same quota as sent mail**, including sign-in links. Receiving works on the free plan, as catch-all on a domain with MX records (use a dedicated subdomain) or on a `<id>.resend.app` subdomain. The `email.received` webhook carries metadata only (Svix signature headers `svix-id`, `svix-timestamp`, `svix-signature`, checked over the raw body); the body needs one extra call to the Received emails API, and attachment download URLs last one hour. Resend's API allows 10 requests per second per team. Pro is $20 a month for 50,000 emails with no daily limit. Unverified: whether catch-all receiving counts against the plan's 3 "inboxes". A cap in our code limits what we process, but cannot stop Resend counting what arrives. Hence the hard inbound cap below and Open question 12.
- **Gmail forwarding confirmation, pending James (Open question 23).** The P3 library (`src/lib/intake/email/inbound.ts`) treats the confirmation as authenticated on DKIM pass *or* DMARC pass. Resend does not say which domain signed, so a DKIM pass alone does not prove the mail came from Google. The P3 review recommends requiring DMARC pass, which is aligned with the From domain. The behaviour is unchanged until James decides. Either way the Connections page shows the requesting Gmail address in bold with "Only confirm if this is your own Gmail address", because anyone who learns the team address can make Google send a genuine, authenticated confirmation for their own account.
- **What the hub cannot protect (plain statement).** Resend counts an inbound email against the account's quota the moment it arrives, before our webhook runs and whatever our code decides. Our inbound caps limit what we *read* (and what the model costs), not what Resend *counts*. On one shared free account, a flood to a leaked team address can use up the day's 100 emails and block sign-in links, and nothing in our code can prevent it. Rotating the address stops it only after the founder notices. So: inbound runs on a **separate Resend account** (or a paid plan) before `INBOUND_EMAIL_MODE` is switched on (Open question 12), and the launch checklist keeps it off until then. The sign-in email path (`src/lib/email/`) is unchanged by P5: it never shares code or a key with inbound unless `RESEND_INBOUND_API_KEY` is left unset.
- **As built (P5).** Migration `0017_inbound_email.sql`: `inbound_addresses` (team, `sha256(token)` only, created, revoked with reason `rotated` or `disconnected`; one active address per team by partial unique index) and `inbound_confirmations` (Gmail code, confirm link, requesting Gmail address, authenticated flag; deleted when the founder marks it done, on disconnect, and by the sweep after 7 days). Both service role only. Founders read through `inbound_address_status()` (created time and rotation count, never the hash) and `inbound_confirmation_list()` (last 7 days, at most 5, link only when authenticated); staff and everyone else get zero rows. Consent (`email-v1`) and status sit on the team's `intake_connections` row, source `email`.
- The address `t-<32 base32>@INBOUND_EMAIL_DOMAIN` (160 random bits) is returned once by the create or rotate action and never stored or logged. Rotation revokes the old one before making the new one, so it stops matching at once.
- `POST /api/webhooks/resend`: raw body, Svix check with `RESEND_INBOUND_WEBHOOK_SECRET` (401 on failure, unset secret included), `svix-id` stored in `intake_webhook_events` (source `email`, `connection_id` null: one endpoint for the hub, and the unique key treats nulls as equal) for replay protection and released again when processing fails, so a replay of the same delivery from Resend's dashboard is processed, only `email.received`, 200 straight away; the work runs in `after()`. The team is found only from our own recipient address (`to` plus `received_for`, because Gmail forwarding keeps the founder's address in `To`), by hash, active addresses only. Unknown addresses get the same 200 and are dropped with no fetch, no model call and no log line. The body comes from `GET /emails/receiving/{id}` with `RESEND_INBOUND_API_KEY` (else `RESEND_API_KEY`).
- Order inside the processor: Gmail confirmation (stored, never sent to the model, not counted against the cap; a reservation of 0 calls; link kept only when Resend reports DKIM or DMARC pass) -> **one locked reservation** for the inbound caps and the shared intake caps together: `inbound_email_reserve(team, 1, 1)` (0017, service role only) takes its own advisory lock, checks `INBOUND_EMAIL_CAP_PER_TEAM_DAY` and `INBOUND_EMAIL_CAP_GLOBAL_DAY` (values in `inbound_email_caps()`, mirrored in `limits.ts` and checked by `tests/db/inbound.test.ts`) against `inbound_email_usage_today()`, then calls `intake_reserve(team, 'email', 1, 1)` (0014). A refusal (`email_cap`, `email_cap_global`, `cap_team`, `cap_global`) has written one `capped` line and nothing else happens. Parallel deliveries for one team get exactly the cap -> too long (not extracted) -> same text already drafted (no model call; the duplicate hash covers the body only, not the From, Subject or Date lines, which change with every forward of the same thread); both finish the run with 0 calls, which frees the reserved calls -> sort -> extract restricted to interview and spend (`allowedKinds` in `runExtraction`; other kinds are never asked for, and dropped if returned) -> the address is checked again, so an email in flight when the founder turns forwarding off or rotates writes nothing -> drafts stored only through `intake_store_item` (0015) on the live email connection, with `source_item_id` = the Resend email id; it locks the connection row, so a disconnect that lands after the address check still wins -> `intake_finish_run` with the calls actually made. `inbound_email_usage_today()` counts an email from the moment it is reserved (a `running` row with reserved calls) and keeps counting a run that never finished; finished runs count when they read an email (`items_read > 0`), except `capped` lines and Gmail confirmations. A capped or failed email is not kept or retried: the sync log tells the founder to forward it again (the hub never stores bodies, D4).
- Known gap, for James: if processing fails after the 200 (Resend down, model timeout), the email is not retried automatically; Resend's dashboard can replay a delivery by hand, and the founder sees "forward it again" in the sync log. A retry queue would mean storing the email id per team; proposed only if pilot use shows it is needed.
- Gmail OAuth is out of scope. The Google Workspace AI Tools Addendum (modified 2026-11-24, enforced from 2027-02-01) may matter for founders forwarding from UCSD Google accounts: for the legal review (Open question 5).

## Sync and scheduling

Webhook first, sweep as the backstop (D9). A cursor advances only after the items before it are stored. Unique key on drafts: (team, source, source item id, kind, ordinal), so a replay or a sweep overlapping a webhook creates nothing twice.

**Webhook replay table (`intake_webhook_events`, 0015).** It has a surrogate `id` and `unique nulls not distinct (source, connection_id, event_id)`. `event_id` is 1 to 256 characters, and `verifyWebhook` refuses longer Standard Webhooks ids, so ids are stored whole, never truncated. Insert, and treat 23505 as "duplicate". What each source passes:
- **Granola:** `connection_id` = the connection the URL names. A Standard Webhooks `webhook-id` is the message id, which is the same for every endpoint the message goes to. Two founders in one Granola workspace, with the same folder, must each get the event.
- **GitHub (P4):** `connection_id` = null and `event_id` = `X-GitHub-Delivery`. That is a GUID, unique per delivery across the App's single webhook. Null counts as one value, so a replay is still caught.
- **Email (P5):** `connection_id` = null and `event_id` = `svix-id`. There is one Resend endpoint for the hub.
- Rows for a connection go when it is disconnected (`intake_disconnect`). The sweep prunes the rest after 7 days.

**Vercel Hobby Schedules** (beta): 5,000 runs per billing period across all schedules, manual runs included; over that, every schedule is skipped until the next period. Each run can start up to 15 minutes late. At most every 15 minutes.

| Schedule | When (America/Los_Angeles) | Runs per 31-day period |
|---|---|---|
| `daily-advisors` (exists): advisors, shadow retries, nudge sync and staff digest added in P2 | 06:00 | 31 |
| `intake-sweep` (new, P3): Granola re-list, GitHub reconcile, email retries | 07:00, 13:00, 19:00 | 93 |
| Manual runs from the dashboard (allowance) | as needed | 20 |
| **Total** | | **144 of 5,000 (2.9%)** |

Headroom: 4,856 runs. Even an hourly sweep (744) would fit, but three a day is enough because webhooks carry the load. With 15 minutes of jitter, the 06:00 job runs 06:00 to 06:15 and the first sweep 07:00 to 07:15, so they never overlap. The digest rides on the existing daily job; it needs no schedule of its own. The sweep uses `CRON_SECRET` and the same timing-safe check as `src/app/api/cron/daily/route.ts`.

## Secrets (D8)

- One table for secrets (Granola key and webhook secret; GitHub App has none per team; inbound email token is hashed, not stored). RLS on, no policies, all grants revoked from `anon` and `authenticated`. Only the service role reads it, and only in the modules listed under New adminClient() paths.
- Encrypted in the app with AES-256-GCM: random 12-byte IV per value, auth tag stored, a `key_id` column so the key can be rotated. The key is `INTAKE_ENCRYPTION_KEY` (32 bytes, base64), set in Vercel Production only. Preview deployments do not get it, so real connections fail closed there.
- Founders see "connected" or "not connected" and the last sync time through a security-definer function, like `team_access_log` in `supabase/migrations/0007_access_log.sql`. No function ever returns a secret.
- Secrets are never logged, never sent to the model and never shown again after pasting.

## Consent per source (D7)

- Each source has its own connect screen and a versioned consent text (for example `granola-v1`). The connections table stores the version and time the founder agreed. A new version asks again before the next sync.
- Revocable at any time. Disconnect: revoke at the provider where possible (Granola webhook deleted, GitHub: link to uninstall the App), delete the secrets, delete unconfirmed drafts, write a sync log line. Confirmed entries stay (Open question 7). Everything after the provider step happens in one transaction (`intake_disconnect`, 0015), which also fences off any sync still running (Sources, Granola, "As built in P3"). The connection row is kept as the consent record; a reconnect adds a new row.
- What each screen says, in plain words: what is read, what is kept (drafts and short quotes only), who sees what (the table above), that the program's AI provider processes the text, and that nothing becomes evidence until they confirm it. Granola adds the all-party recording consent line. GitHub adds "SIC staff see your weekly counts". Email adds "forward only conversations about your startup".
- The existing consent check lives only in `src/app/(founder)/(gated)/layout.tsx`. Every new intake server action re-checks consent itself (Open question 20).

## New adminClient() paths

AGENTS.md rule 1 allows `adminClient()` only in paths that already use it. Each path below is new. **James signs off on each one here first; the pull request that introduces it amends rule 1 in AGENTS.md in the same diff.**

| Path | Phase | Why RLS can't be used | What it touches |
|---|---|---|---|
| Nudge sync inside `GET /api/cron/daily` | P2 | Not new: the cron path is already allowed. Listed so the change is visible | reads evidence tables for counts and dates; writes nudges; reads staff emails for the digest |
| Intake pipeline module (sort, extract, store drafts, sync log) | P1 | Runs after the response in `after()`, or from a webhook or sweep with no user. Drafts must not be writable by founders, or provenance could be forged | writes drafts and sync log; reads the team's caps counters |
| `POST /api/webhooks/granola` | P3 | No user session: Granola calls it | reads connection by endpoint; reads Granola key and webhook secret; calls the pipeline; advances cursor |
| `GET /api/cron/intake` (sweep) | P3 | No user session; covers every team | reads connections and secrets; calls Granola and GitHub; calls the pipeline; writes counts, cursors, sync log |
| Connect and disconnect modules, secrets module | P3 | The founder has a session, but connections hold cursors and endpoint ids and secrets have no policies by design, so the write must be trusted code after `getCtx()` checks founder role and team | writes connections and secrets; deletes unconfirmed drafts on disconnect |
| `GET /api/github/callback` (install callback) | P4 | Session exists, but a founder must not be able to write an installation id: it is verified against `GET /user/installations` first, then written | writes GitHub installation and connection rows |
| `POST /api/webhooks/github` | P4 | No user session | reads installation; mints an installation token; writes weekly counts and sync log |
| GitHub sync (`src/lib/intake/github/sync.ts`) and GitHub disconnect (`src/lib/intake/github/connect.ts`) | P4 | Runs from the webhook, the callback's first count and the sweep with no session; disconnect writes tables founders cannot write | reads installations and the connection; writes weekly counts, repo ids, sync log; deletes ids and counts on disconnect |
| `POST /api/webhooks/resend` (inbound) | P5 | No user session | looks up the team by token hash; records and, on failure, releases the `svix-id`; calls the inbound processor |
| Email forwarding module (`src/lib/intake/email/forwarding.ts`) | P5 | The founder has a session, but addresses and confirmations have no policies by design (a founder must never write a token hash or see one) | writes `inbound_addresses`, the email `intake_connections` row and `inbound_confirmations` deletes after `getCtx()` checks founder role, team and consent; deletes pending email drafts and item hashes through `intake_disconnect` (0015, one transaction; the connection row is kept as the consent record and a reconnect adds a new row) |
| Inbound processor (`src/lib/intake/email/receive.ts`), called by the Resend route | P5 | Same as the route: no session | reads active addresses by hash; writes confirmations; reserves calls with `inbound_email_reserve`; stores drafts (source `email`) only through `intake_store_item`; finishes the sync log line |

**Not** adminClient paths: confirm and discard (the founder's `ctx.db` calls a security-definer confirm function; RLS decides discard), staff Acknowledge, Snooze and Booked (RLS update policies for staff), founder "Ask SIC for a meeting" (a narrow security-definer function), and every page read.

Webhook routes read the raw body before parsing, verify the signature first, and answer 401 on a bad signature with no other work done. `src/middleware.ts` runs on every path, including webhooks; it only refreshes a session cookie and does not read the body.

## Cost arithmetic

Prices from the Anthropic pricing page (https://platform.claude.com/docs/en/about-claude/pricing), read 2026-12-20, per million tokens:

| Model | Input | Output | Note |
|---|---|---|---|
| `claude-haiku-5-5` (sort, `MODELS.drafting`) | $0.10 | $0.50 | for prompts up to 100,000 tokens; $0.50 and $2.50 above that. Our caps keep every prompt under 20,000 |
| `claude-sonnet-5-5` (extract, the `MODELS.advisor` name) | $2.00 | $10.00 | no prompt-length tier listed |

Token assumptions: 4 characters per token for normal English text, 3 for the worst case (dense or adversarial text). System prompt plus schema: about 700 tokens for sort, 1,500 for extract. No prompt caching or Batch API discount assumed.

**Per call, worst case under the caps**

| Call | Input tokens | Output tokens | Cost |
|---|---|---|---|
| Sort: 6,000-character head | 2,000 + 700 = 2,700 | 200 (cap) | $0.00027 + $0.00010 = **$0.00037** |
| Extract: 40,000-character item | 13,334 + 1,500 ≈ 15,000 | 2,000 (cap) | $0.030 + $0.020 = **$0.050** |

**Per call, typical**

| Item | Input tokens | Output tokens | Cost |
|---|---|---|---|
| Interview transcript, 24,000 characters (extract) | 6,000 + 1,500 = 7,500 | 800 | $0.015 + $0.008 = $0.023 |
| Chat message, 2,000 characters (extract) | 500 + 1,500 = 2,000 | 400 | $0.004 + $0.004 = $0.008 |
| Receipt email, 3,000 characters (extract) | 750 + 1,500 = 2,250 | 300 | $0.0045 + $0.003 = $0.0075 |
| Any sort, typical | 1,500 + 700 = 2,200 | 50 | about $0.0002 |

**Expected pilot spend** (10 teams, 2027-01-25 to 2027-06-11, 138 days). Per team over the pilot: 30 interviews ($0.69), 20 receipts ($0.15), 60 chat messages ($0.48), 200 sorts ($0.04): about $1.36. Ten teams: about $14. Doubled for re-extraction, failed calls and estimate error: **about $27 for the pilot, about $6 a month.**

**Worst case under the caps.** Per-team caps add up to more than the global ceiling (10 x 6 = 60 extracts), so the global ceiling binds:

| | Per day | Per 31-day month | Pilot (138 days) |
|---|---|---|---|
| One team at its cap (6 extracts, 30 sorts) | $0.311 | $9.64 | $42.93 |
| Whole cohort at the global ceiling (20 extracts, 200 sorts) | $1.074 | $33.29 | $148.21 |

Against the budget: the pilot cash budget is about $250 to $770, of which Claude API for advisors is already budgeted at about $250 to $500. What is left after advisors is between nothing (both at $250) and $520 (advisors at $250, total at $770). The expected $27 is small, but at the very bottom of the range even that needs the advisors to come in under their estimate. The $148 worst case fits only toward the top of the range, which is why the global ceiling exists and why the Anthropic Console monthly spend limit (launch checklist section B) stays the final backstop. If James wants a lower worst case, halving `INTAKE_EXTRACT_CAP_GLOBAL_DAY` to 10 gives $0.574 a day, $17.79 a month, $79.21 for the pilot.

For comparison, if James chooses Haiku for extraction too: worst case per extract $0.0015 + $0.0010 = $0.0025, so $0.124 a day and $3.84 a month at the same ceilings. The difference is the reason the choice is his (Open question 11): extraction feeds gate evidence, so quality matters more than the saving.

## Caps

Proposed constants for `src/lib/agents/limits.ts`. "Day" is the Pacific calendar day from `pacificToday()` in `src/lib/dates.ts`, not a rolling 24 hours, so founders can understand "resets at midnight". A cap reached means the item waits in the sync log as "over today's limit" and the next sweep after midnight picks it up; nothing is lost and nothing is retried in a loop. AGENTS.md: James approves before any of these is raised.

| Constant | Value | What it limits |
|---|---|---|
| `INTAKE_SORT_CAP_PER_TEAM_DAY` | 30 | sort calls per team per Pacific day |
| `INTAKE_EXTRACT_CAP_PER_TEAM_DAY` | 6 | extract calls per team per Pacific day, chat and paste-in included |
| `INTAKE_CHAT_CAP_PER_TEAM_DAY` | 5 | chat and paste-in submissions per team per Pacific day (each also uses one extract) |
| `INTAKE_SORT_CAP_GLOBAL_DAY` | 200 | sort calls per Pacific day, all teams |
| `INTAKE_EXTRACT_CAP_GLOBAL_DAY` | 20 | extract calls per Pacific day, all teams |
| `INTAKE_MAX_ITEM_CHARS` | 40,000 | characters of one item sent to extract; longer items are not extracted and the sync log asks the founder to paste the part that matters |
| `INTAKE_SORT_HEAD_CHARS` | 6,000 | characters sent to sort |
| `INTAKE_MAX_CHAT_CHARS` | 4,000 | one chat message |
| `INTAKE_MAX_DRAFTS_PER_ITEM` | 5 | drafts kept from one item |
| `INTAKE_SORT_MAX_TOKENS` | 200 | output tokens per sort call |
| `INTAKE_EXTRACT_MAX_TOKENS` | 2,000 | output tokens per extract call |
| `INTAKE_TIMEOUT_MS` | 60,000 | per call (same as `DRAFT_TIMEOUT_MS`) |
| `INBOUND_EMAIL_CAP_PER_TEAM_DAY` | 5 | inbound emails processed per team per Pacific day |
| `INBOUND_EMAIL_CAP_GLOBAL_DAY` | 30 | inbound emails processed per Pacific day, all teams |

Email room for sign-in mail on one free Resend account: 30 inbound a day leaves 70 of the 100 daily for sign-in links and the digest; 30 x 31 = 930 inbound a month leaves 2,070 of 3,000. But Resend counts mail when it arrives, so a flood to a leaked address uses the quota whatever our cap says. Only a separate account or a paid plan guarantees room (Open question 12). The cap, plus token rotation, limits the damage until then. To say it plainly: **our cap cannot protect sign-in mail on a shared account**, because Resend counts mail on arrival. The cap bounds what we read and what the model costs; only a separate inbound account (or a paid plan) protects sign-in links. As built, `INBOUND_EMAIL_MODE` stays off until Q12 is answered (launch checklist A). Capped emails and Gmail confirmations do not count towards the inbound cap; confirmations never reach the model.

**The caps are hard, and enforced in Postgres (migration 0014).** The cap counter is the sync log itself, `intake_runs`, but nothing counts after the fact: every model call is reserved first.

- `intake_reserve(p_team uuid, p_source text, p_sort int, p_extract int) returns table (run_id uuid, refusal text)`, security definer. It takes `pg_advisory_xact_lock` on the team, then on a global key (always in that order), sums today's effective usage for the team and for all teams, and either inserts a `running` row carrying `sort_reserved` / `extract_reserved` and returns `(run_id, null)`, or writes a `capped` row (`error_code` = the reason) and returns `(null, 'cap_team' | 'cap_global')`. Concurrent callers queue on the lock, so eight tabs or a script POSTing in parallel get exactly the cap and no more. A reservation of `(0, 0)` always succeeds; it opens the log line for a run that will make no call (empty, too long, duplicate). Founders: own team, `chat`/`paste` only, at most one extract and no sort per run. The service role: any team and source. Anyone else: 42501.
- `intake_finish_run(p_run uuid, p_status text, p_items_read int default 1, p_drafts_made int default 0, p_dropped int default 0, p_sort_calls int default 0, p_extract_calls int default 0, p_error_code text default null) returns void`, security definer. Fills in `ok` / `error` / `skipped` once (55000 after that). Reported calls may not exceed the reservation (22023). Callable by a founder of the run's team for chat/paste runs, or by the service role; otherwise 42501.
- **Effective counts** (`intake_runs_today`): a chat/paste row, or any row still `running`, counts the larger of reserved and reported calls, so a founder can never report a call away, and a run whose finish never came (a crash; shown as "did not finish" after `INTAKE_RUN_STALE_MS` = 10 minutes) keeps counting in full. Other finished rows (service role only) count the reported calls, so a sort that says "irrelevant" frees the unused extract.
- **Chat allowance** counts only chat/paste rows that reserved an extract call: skipped and capped rows never count.
- **Global ceiling** sums every team's effective usage with each team's share clamped at its per-team cap (`least(team_sum, cap)`), so one runaway or forged team cannot use it up for the others. Chat and paste-in are under it too.
- **No client writes:** founders have SELECT on `intake_runs` and nothing else. Rows come only from the two functions, so counts cannot be forged up (to burn the global ceiling) or down (to hide usage).
- **One place for the values:** `intake_caps()` in SQL holds the five daily caps; callers never pass a cap. `src/lib/agents/limits.ts` mirrors them for what the app shows, and `tests/db/intake-caps.test.ts` fails if they differ. `intake_usage_today(p_team, p_at)` is unchanged in signature and returns the same effective counts (for display, and for P3 code that reads it).

**Output size.** A reply cut off at `max_tokens` fails the schema and the whole item yields nothing, while its call still counts. So the model-facing field maxima in `extract.ts` (`FIELD_MAX`) are sized so that `INTAKE_MAX_DRAFTS_PER_ITEM` (5) drafts at their longest fit in `INTAKE_EXTRACT_MAX_TOKENS` (2,000) at about 4 characters a token, about 1,500 characters of JSON a draft: interview `person` 100, `notes` 700 (the prompt asks for under 110 words), `assumption` 200; experiment `hypothesis` 250, `test` 250, `success_bar` 150, `data` 250, `result` 150; metric name 100; spend `what` 200, `outcome_bought` 200; quotes at most `INTAKE_MODEL_QUOTES_PER_DRAFT` (2) of `INTAKE_MODEL_QUOTE_MAX_CHARS` (160). `tests/intake/extract.test.ts` checks the arithmetic for every kind. These caps are on what the model proposes; the founder can lengthen any field in the inbox, and the typed-form limits apply at confirm. Dense or non-English text can run nearer 3 characters a token, where five maximal drafts would not fit: open question 22.

**Granola reserves before every model call** (P3, after review). For each note that needs the model, `processLoadedNote` reserves one sort and one extract call with `intake_reserve(team, 'granola', 1, 1)`. It then runs sort and extract, and reports what was actually made with `intake_finish_run`. A sort that says "irrelevant" reports 0 extract calls, which frees the extract. A refusal (`cap_team` or `cap_global`) has already written the `capped` line; the note waits and the sweep stops for that team. Lines for notes that need no model call (deleted, empty, already reviewed, Granola errors, connected, disconnected, key checks) are reservations of 0 calls, finished at once. Parallel webhook jobs and an overlapping sweep queue on the advisory locks, so the per-team and global caps are hard for Granola too. `tests/intake/granola-fixes.test.ts` runs ten notes for one team in parallel and gets exactly 6 extract calls. Five teams in parallel get exactly 20. P3 has no budget arithmetic of its own, and the earlier `intake_usage_global_today()` is gone: `intake_global_usage()` inside `intake_reserve()` is the one global count.

**Chat and paste-in are under the global ceiling** (since the P1 fix round): `intake_reserve()` checks the global sums for every source, so the worst case in Cost arithmetic ($1.07 a day) holds for the whole feature. The Anthropic Console monthly spend limit stays the final backstop.

## Env vars

Names only; values go in Vercel, never in git. Added to `.env.example` in the phase that first reads them. Every source switch takes `off`, `fake` or `real`, and anything other than `real` or `fake` means `off`. Unset is `off`. On Vercel, `fake` throws, following `llmFromEnv` and `sendEmail`. Model calls also still need `LLM_MODE=real`.

| Name | Phase | Purpose |
|---|---|---|
| `KESHIF_BOOKING_URL` | P2 | Keshif partner's booking page. Unset hides the booking link |
| `INTAKE_CHAT_MODE` | P1 | chat box and paste-in |
| `GRANOLA_MODE` | P3 | Granola connect, webhook and sweep |
| `INTAKE_ENCRYPTION_KEY` | P3 | AES-256-GCM key, 32 bytes base64, Production only |
| `GITHUB_APP_MODE` | P4 | GitHub App connect, webhook and sweep |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET` | P4 | the App's identity and keys (Open question 8) |
| `GITHUB_APP_STATE_SECRET` | P4 | HMAC key for the signed install `state` (32+ characters, Production only) |
| `INBOUND_EMAIL_MODE` | P5 | inbound forwarding |
| `INBOUND_EMAIL_DOMAIN` | P5 | domain that receives forwarded mail |
| `RESEND_INBOUND_WEBHOOK_SECRET` | P5 | signing secret for the inbound webhook |
| `RESEND_INBOUND_API_KEY` | P5 | only if inbound runs on a separate Resend account (Open question 12) |

The sweep reuses `CRON_SECRET`.

## Phases

One pull request each, in this order, each with `npm run lint && npm run typecheck && npm test && npm run build` passing, tests written first, and each source behind its own switch, off by default. Each targets `feat/v1-dashboard` until PR 1 merges, then `main`.

| Order | Phase | Ships | Needs from James before real use |
|---|---|---|---|
| 0 | P0 | this design and the plan | answers below |
| 1 | P2 | signals, "Needs a meeting" on `/staff`, daily digest, booking link and "Ask SIC for a meeting" on `/gate` | booking URL (Q6), digest recipients (Q18) |
| 2 | P1 | drafts inbox, confirm with provenance, chat box, paste-in, extraction with caps | model choice (Q11), Tier 2 notes rule (Q3) |
| 3 | P3 | Granola, connections page, secrets, sweep | Granola access (Q2, Q14), key ownership (Q8) |
| 4 | P4 | GitHub App and weekly counts | permissions (Q1), App ownership (Q8) |
| 5 | P5 | email forwarding | domain and DNS (Q4), Resend account (Q12) |

P2 depends on nothing in P1, so the order can't block either. P1 does not need P2 either.

## Open questions for James

Each has a recommendation where one is reasonable, and the work parked until it is answered. Everything not parked carries on.

1. **GitHub: code-blind or Contents read?** Contents read would let the hub see files. Recommendation: code-blind (Metadata, Pull requests, Issues, Deployments only). Counts don't need code, and founders are less likely to feel watched. Parked: the P4 permission manifest.
2. **Granola access.** Will a founder test this week whether the student plan includes an API key? Is a transcript or notes enough? Recommendation: ask one founder to try; build paste-in regardless. Parked: P3 real client (fake client and paste-in go ahead).
3. **Do model-summarised notes count as "raw notes" for Tier 2?** `checklist.ts` counts any interview with non-blank `notes` and ignores provenance. Recommendation: no. `notes` takes only the founder's own notes or verbatim transcript lines; a model summary never fills it. A draft with nothing verbatim leaves `notes` blank for the founder to write. Parked: the interview extract prompt (P1) and Granola mapping (P3).
4. **Email: forwarding only? Which domain receives, and who controls its DNS?** Recommendation: forwarding only; a subdomain such as `in.` on a domain SIC controls, or a `<id>.resend.app` address for the pilot. Parked: P5.
5. **Who sees confirmed imported entries, including the proposed outside-VC view? Legal review of each consent text, including the Google Workspace addendum for UCSD accounts?** Recommendation: the same people who see typed entries, labelled imported; no outside-VC view until decided. Parked: final consent texts (P3 to P5 ship with draft text marked as draft).
6. **Keshif partner's booking tool. Link shown automatically on checklist complete, or only when staff release it?** Recommendation: automatic (submitting and booking are the founder's call); staff see "Booked" on the nudge. Parked: nothing; built behind `KESHIF_BOOKING_URL`, hidden while unset.
7. **On disconnect, do confirmed entries stay?** Frozen snapshots can't change either way. Recommendation: they stay; they are the founder's evidence, and the founder can still delete their own rows as today. Parked: the disconnect step in P3.
8. **Who owns the GitHub App, its private key and the encryption key, and who can read Vercel env vars?** Recommendation: the App lives in the Startup-Incubator-Club org; James holds the keys, with one named backup; Vercel env readable by those two only. Parked: real mode for P3 and P4.
9. **Vercel Hobby or Pro?** The schedule arithmetic fits Hobby with 97% headroom. Hobby's commercial-use terms are still open (launch checklist B). Parked: nothing in the build.
10. **Chat box first, or Slack bot?** Recommendation: chat box first; Slack later, reusing the same plain module. Parked: nothing (Slack is not planned).
11. **Models, pending James:** Haiku (`claude-haiku-5-5`) to sort and Sonnet (`claude-sonnet-5-5`) to extract, each one constant in `models.ts`. Also approve the caps above. Recommendation: as proposed; the expected cost is about $27 for the pilot, worst case $148 under the caps. Parked: any real model call for intake. All tests and local work use the fake and demo clients.
12. **Email: separate Resend account or paid plan?** Inbound mail counts toward the same 100 a day as sign-in links. Recommendation: a separate free Resend account for inbound only, on its own domain or subdomain, so inbound can never use up sign-in mail. Parked: P5 real mode.
13. **Contents read** is question 1; listed again here because it was raised separately.
14. **Founder's own notes vs Granola's summary.** Checked in Granola's API reference: they are separate fields (`private_notes_*` vs `summary_*`), but private notes come only with the note creator's own key. So it works if each founder connects their own key and records the interview themselves; a note shared with them gives no founder notes, and by question 3 `notes` is then left blank for the founder to fill. Still to test with a student account. Parked: nothing beyond question 2.
15. **Metric collision rule.** Decided (Decisions log, 4): the founder picks, the existing value is kept by default, both shown side by side. Still open: the same rule when the existing value is itself imported, and when two drafts in the inbox collide with each other. Recommendation: same rule in both cases; the second draft waits until the first is confirmed or discarded. Note: `metric_points` RLS (migration 0004) lets founders write only `source` `typed` or `csv`, so replacing a value goes through the confirm function. Parked: nothing; P1 builds the decided rule and the recommendation, and changes if James says otherwise.
16. **Backdated imports don't clear "stalled".** `riskOf` in `src/lib/staff/risk.ts` (moved from `cohort.ts` in P2) uses `held_on` for interviews and `period_start` for metrics. A founder who confirms ten old interviews today stays stalled. Recommendation: keep the rule (it measures when work happened, not when it was logged), and show "N entries confirmed this week" next to the stalled nudge so staff see the backlog was logged. Also confirm that GitHub weekly activity should count as activity for stalled. Parked: the GitHub part of the stalled rule (P4). Options from the drafts design: (a) event dates only, as today; (b) also count `imported_at`; (c) count `imported_at` only when the event date is within N days. `imported_at` is stored from P1 either way, so any option can be switched on later. Same question as S6.
17. **Audit finding: the staff founder page shows live advisor cards to committee voters while a submission is undecided.** Verified: `src/app/staff/founder/[teamId]/page.tsx` loads `advisor_cards` with no check on the latest submission's decision; the review room hides them. AGENTS.md rule 8 says advisor cards are hidden in the review room until a decision. Intended? Recommendation: hide them on that page too for committee members while a submission is undecided; a small fix PR. Parked: nothing in this feature.
18. **Daily digest recipients.** Staff only, or Keshif too? Should reviewers see nudges? Recommendation: staff only for the email; staff and Keshif on `/staff`; reviewers not. Parked: nothing; built as recommended.
19. **Audit finding: the spec calls the repo private, but it is public.** Verified through the GitHub API: `startup-incubator-club/sic-founder-dashboard` is public. Matters here because the GitHub App's settings and webhook paths will be visible. Recommendation: fine if no secret is ever committed (AGENTS.md already requires it); correct the v1 spec's wording. Parked: nothing.
20. **Audit finding: consent is checked only in `src/app/(founder)/(gated)/layout.tsx`.** Verified: `hasConsented` is used nowhere else, so server actions don't re-check. Recommendation: add the check to the founder action helper; every new intake action checks it regardless. Parked: nothing.
21. **Section-level questions.** The drafts section lists B1 to B6 (chat and paste labels are no stronger than typed; spend has no date; re-drafting after reconnect; the 200 pending-draft cap; consent re-check in confirm). The signals section lists S1 to S11 (never-logging teams; booking release; reviewers and the meeting list; digest recipients and cap; when the Ask button shows; backdated entries; the 24-hour request cooldown; acknowledged and booked nudges never re-alerting; a staff booking release lost when the nudge auto-resolves; the schema test needing `psql`; no separate digest switch and the by-name recipient cap). Each has a proposed default that the build follows until James answers.
22. **Extract output tokens.** `INTAKE_EXTRACT_MAX_TOKENS` stays at 2,000; P1 shortened the fields the model may fill instead (Caps, "Output size"), which fits five drafts at about 4 characters a token. For dense transcripts nearer 3 characters a token, five maximal drafts would be cut off and the item lost (its call still counted). Raise the cap to 3,000 (worst case per extract +$0.010, so +$0.20 a day at the global ceiling)? Recommendation: keep 2,000 for the pilot and watch the sync log for `llm_parse` errors. Parked: nothing.
23. **Gmail forwarding confirm link: DKIM or DMARC, or DMARC only?** As built, `isGmailForwardingConfirmation` in `src/lib/intake/email/inbound.ts` accepts DKIM pass *or* DMARC pass, and Resend does not say which domain signed. A forged `From: forwarding-noreply@google.com`, DKIM-signed by the sender's own domain, would therefore pass. The link is restricted to Google hosts and `/vf-` paths, so the worst case is a founder confirming someone else's Gmail forward into their own team address. Recommendation (P3 and P5 reviews): DMARC only, a one-line change. **Pending James.** Either way the Connections page shows the requesting Gmail address in bold and says "Only confirm if this is your own Gmail address", because anyone who knows a team address can get a genuine Google confirmation onto that team's page. Parked: nothing (`INBOUND_EMAIL_MODE` stays off until question 12 is answered).

## Decisions log

2026-12-20, answers from Mega (project lead), binding:

1. Pull requests target `feat/v1-dashboard`, stacked on PR 1; retarget to `main` once PR 1 merges. James may say otherwise in review.
2. Open questions go in this design doc, for James to answer here.
3. Haiku to sort, Sonnet to extract, as the proposed default, because this feeds gate evidence and extraction quality matters more than the saving. Each model is one constant in `models.ts`, marked pending James. No real calls until he approves.
4. Imported metric colliding with an existing value (same team, metric, stage, period): the founder picks, the typed value is kept by default, never overwritten silently, both values shown side by side in the inbox.
5. Email: a hard inbound cap that always leaves room for sign-in mail. Email is the last phase; "separate account or paid plan" is an open item (question 12).
6. Signals and booking first, then the drafts inbox. Signals have no dependency on drafts, so the order can't block either.

Also recorded as open items on Mega's instruction: Granola notes separate from the summary (question 14), the metric collision rule (question 15), backdated imports and "stalled" (question 16).

Decisions D1 to D10 from the intake brief (one pipeline; confirm reuses typed validation; locked provenance; keep the minimum; locked-down extraction; signals are arithmetic; consent per source; encrypted secrets; webhook first plus sweep; sync log on the Connections page) are reflected in the sections above.
