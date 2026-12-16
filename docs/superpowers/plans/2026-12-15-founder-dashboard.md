# Founder Dashboard v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a hosted web app where SIC x Keshif pilot founders log interviews, experiments, and numbers, see them as charts, get cited AI advice, and record decisions, while SIC and Keshif run gate reviews with a sealed shadow-agent verdict.

**Architecture:** Next.js App Router app on Supabase (Postgres, Auth, row-level security). All permissions (founder isolation, verdict seal, append-only votes) live in SQL migrations and are proven by integration tests against a local Supabase. Metrics enter through one `MetricSource` interface. Agents run server-side behind an `LlmClient` interface so tests use a fake.

**Tech Stack:** Next.js 15 (App Router) + TypeScript, Supabase CLI (local via Docker), Vitest, Zod, `@anthropic-ai/sdk`, Recharts, Resend, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-15-founder-dashboard-design.md`

## Global Constraints

- Roles are exactly `founder | staff | keshif | reviewer`. A founder sees only their own team's rows plus anonymized benchmarks.
- Pilot dates: Jan 25 to Jun 11, 2027. Gate days (America/Los_Angeles): 2027-03-04, 2027-04-15, 2027-05-27.
- Tier 2 needs >= 10 interviews with raw notes, >= 2 complete experiment entries (hypothesis, experiment, data, decision), and `llc_formed = true`. Tier 3 needs metric points in all four stages: `acquisition`, `onboarding`, `use`, `repeat`. Tier 4 needs a decision linked to an experiment with data. Tier 5 needs showcase notes.
- Committee: two of three votes pass. Money gates (Tier 2, Tier 4) also need the `keshif` voter's pass. A split or thin result is `sprint_again`, never a rejection.
- `gate_votes`, `gate_decisions`, and `audit_log` are append-only (no UPDATE or DELETE for any role).
- `shadow_verdicts` are unreadable by every client role until a `gate_decisions` row exists for the same submission.
- Benchmarks hidden unless cohort has >= 4 teams. Never expose one team's value.
- Per-team cap: 8 advisor runs per day (`DAILY_RUN_CAP_PER_TEAM = 8`).
- Models: advisors `claude-sonnet-5-5`, shadow verdict `claude-opus-5-5`, drafting `claude-haiku-5-5`. Model IDs live in one file, `src/lib/agents/models.ts`.
- No secrets in git. `.env.local` is gitignored; `.env.example` lists names only.
- Every agent card must cite real rows owned by the same team, or it is discarded.
- Commit once per task, message format `feat|test|chore: <task summary>`.
- Windows 11 dev machine: use `npx`/`npm` scripts, no bash-only syntax in package scripts.

## Review Focus

Failure modes the spec implies but no obvious task covers. Each has a test named in the owning task.

1. A brand-new founder with zero rows opens the home screen: empty states, no `NaN`, no crash. (Task 8)
2. A CSV with a missing column, duplicate rows, or unparseable dates: reject with a per-row error report, import nothing partial. (Task 5)
3. An advisor call that times out, returns malformed JSON, or hits the daily cap: no card, no crash, no retry storm. (Tasks 9 and 10)
4. A founder edits or deletes data after submitting for a gate: the frozen snapshot is unchanged. (Task 11)
5. Two reviewers vote at once, or one reviewer votes twice: one vote per reviewer per submission, enforced by the database. (Task 11)

## Prerequisites the user supplies (do not ask for passwords in chat)

- Docker Desktop (WSL2 backend) and Node 20+ installed.
- A Supabase account and one Free project (staging). The user pastes `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` into `.env.local` themselves.
- An Anthropic Console API key with a monthly spend limit set, pasted as `ANTHROPIC_API_KEY` into `.env.local`.
- A Vercel account linked to the `Startup-Incubator-Club` GitHub org (needed from Task 16 only).
- A Resend API key (needed from Task 15 only).

## File Structure

```
.github/workflows/ci.yml                 runs lint, typecheck, tests
supabase/config.toml
supabase/migrations/0001_core.sql        tables, enums
supabase/migrations/0002_rls.sql         helper functions, policies
supabase/migrations/0003_gates.sql       gate tables, append-only + seal policies
scripts/seed.ts                          fake cohort
src/lib/supabase/{browser,server,admin}.ts
src/lib/data/ctx.ts                      Ctx type, role helpers
src/lib/data/teamData.ts                 data-access layer + audit logging
src/lib/ingest/{types,manual,csv,registry}.ts
src/lib/gates/{tiers,checklist,tally}.ts pure rule functions
src/lib/agents/{models,llm,schemas,limits,runner,shadow}.ts
src/lib/agents/advisors/{dataQuality,experimentCoach,decisionAdvisor,gateReadiness}.ts
src/lib/benchmarks/compute.ts
src/components/charts/{Funnel,Pace,TierProgress}.tsx
src/app/(founder)/...                    home, log pages, gate checklist
src/app/(staff)/...                      cohort overview, founder detail, review room, comparison
tests/{db,gates,ingest,agents,benchmarks,ui}/
```

---

### Task 0: Repo bootstrap and CI

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`, `.github/workflows/ci.yml`, `src/app/api/health/route.ts`, `tests/ui/health.test.ts`

**Interfaces:**
- Produces: `GET /api/health` returning `{ ok: true }`; `npm test`, `npm run typecheck`, `npm run lint` scripts.

- [ ] **Step 1:** Scaffold Next.js 15 + TypeScript with `npx create-next-app@latest . --ts --app --eslint --src-dir --no-tailwind` (merge into the existing repo, keep `docs/`). Add Vitest, Zod, `@supabase/supabase-js`, `@supabase/ssr`, `@anthropic-ai/sdk`, `recharts`.
- [ ] **Step 2:** Write failing test `health route returns ok true` in `tests/ui/health.test.ts`: import `GET` from the route, assert `(await GET().json()) toEqual { ok: true }`.
- [ ] **Step 3:** Run `npm test`. Expected: FAIL (route missing).
- [ ] **Step 4:** Implement `GET` in `src/app/api/health/route.ts`.
- [ ] **Step 5:** `.gitignore` must contain `.env*` except `.env.example`, `node_modules`, `.next`, `supabase/.temp`. `.env.example` lists `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, `RESEND_API_KEY`, `LLM_MODE` (`fake` or `real`) with empty values. Local email goes to Supabase's built-in test inbox, so `RESEND_API_KEY` is only needed on the deployed site. CI workflow runs `npm ci`, lint, typecheck, `npm test` on pull requests and pushes to `main`.
- [ ] **Step 6:** Run `npm test && npm run typecheck`. Expected: PASS. Commit `chore: bootstrap app, tests, CI`.

### Task 1: Core schema

**Files:**
- Create: `supabase/config.toml` (via `npx supabase init`), `supabase/migrations/0001_core.sql`, `tests/db/schema.test.ts`, `tests/db/helpers.ts`

**Interfaces:**
- Produces enums: `app_role('founder','staff','keshif','reviewer')`, `metric_stage('acquisition','onboarding','use','repeat')`, `decision_outcome('persist','pivot','stop')`, `advice_followed('followed','partly','ignored','none_shown')`, `metric_source` text check (`typed`, `csv`, or `integration:*`).
- Produces tables: `profiles(id uuid pk refs auth.users, role app_role, name, email)`, `teams(id, name, tier int default 1, llc_formed bool default false)`, `team_members(team_id, user_id)`, `conflicts(reviewer_id, team_id)`, `interviews(id, team_id, held_on date, person, notes text, quotes text, assumption)`, `experiments(id, team_id, hypothesis, test, success_bar, status, result, data text, created_at)`, `metric_points(id, team_id, metric, stage, value numeric, period_start date, source)`, `decisions(id, team_id, experiment_id, outcome, reason, advice_followed, created_at)`, `spend_entries(id, team_id, amount_cents int, what, outcome_bought)`.
- Produces `tests/db/helpers.ts`: `adminClient()`, `asUser(userId: string): Promise<SupabaseClient>` (signs in a seeded test user), `resetDb(): Promise<void>`.

- [ ] **Step 1:** Write failing test `all core tables exist` in `tests/db/schema.test.ts`: query `information_schema.tables` through `adminClient()` and assert each table name above is present; and `metric_points rejects an unknown stage` expects an insert with stage `'foo'` to error.
- [ ] **Step 2:** `npx supabase start` (needs Docker). Run `npm test -- schema`. Expected: FAIL.
- [ ] **Step 3:** Write `0001_core.sql` with the tables and constraints above (foreign keys, `on delete cascade` from teams, NOT NULL on identifying fields). Apply with `npx supabase db reset`.
- [ ] **Step 4:** Run the test. Expected: PASS. Commit `feat: core schema`.

### Task 2: Row-level security and isolation tests

**Files:**
- Create: `supabase/migrations/0002_rls.sql`, `tests/db/rls.test.ts`

**Interfaces:**
- Consumes: Task 1 tables and `asUser`.
- Produces SQL functions: `auth_role() returns app_role`, `is_team_member(team uuid) returns bool`, `can_see_team(team uuid) returns bool` (true for members; true for `staff`/`keshif`; true for `reviewer` unless a `conflicts` row exists).
- Produces policies on `teams`, `interviews`, `experiments`, `metric_points`, `decisions`, `spend_entries`: SELECT where `can_see_team(team_id)`; INSERT/UPDATE/DELETE only where `is_team_member(team_id)` (staff may not edit founder data).

- [ ] **Step 1:** Write failing tests, each seeding two teams (A, B) with one interview each via `adminClient()`:
  - `founder A cannot read team B interviews` (result length 0)
  - `founder A cannot insert a row for team B` (error)
  - `staff can read both teams` (length 2)
  - `keshif can read both teams`
  - `staff cannot update a founder's interview` (0 rows changed)
  - `reviewer with a conflict on team B sees only team A`
  - `a user with no team membership sees nothing`
- [ ] **Step 2:** Run. Expected: FAIL (RLS not enabled, all rows visible or all blocked).
- [ ] **Step 3:** Write `0002_rls.sql`: enable RLS on every table in Task 1, create the helper functions as `security definer` with `set search_path = public`, create the policies.
- [ ] **Step 4:** `npx supabase db reset`, run `npm test -- rls`. Expected: PASS. Commit `feat: RLS and isolation tests`.

### Task 3: Seed script (fake cohort)

**Files:**
- Create: `scripts/seed.ts`, `tests/db/seed.test.ts`

**Interfaces:**
- Produces: `seedCohort(): Promise<{ users: Record<string, string>; teams: Record<string, string> }>` keyed by names `strong`, `stalled`, `thin`, `messy`, `new`, `late`, plus users `staffUser`, `keshifUser`, `reviewerUser`, `conflictedReviewer`. Exposed as `npm run seed`.
- Profiles: `strong` has 12 interviews, 3 experiments with decisions, all four metric stages, `llc_formed = true`. `stalled` has 4 interviews and nothing since week 3. `thin` has 3 interviews and 1 experiment with n = 4 on its numbers. `messy` has metric rows whose stage counts do not add up (more onboarded than acquired). `new` has zero rows. `late` has data only in the last two weeks.

- [ ] **Step 1:** Failing tests: `seed creates six teams`, `strong team meets tier 2 raw counts (>= 10 interviews, >= 2 experiments)`, `new team has zero rows in every log table`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `seedCohort` using the admin client, creating auth users with a fixed dev password read from `SEED_PASSWORD` env (default only for local). Idempotent: calls `resetDb()` first. Refuses to run if `SUPABASE_URL` is not the local URL unless `--allow-remote` is passed (prevents seeding production).
- [ ] **Step 4:** Run tests. Expected: PASS. Commit `feat: fake cohort seed`.

### Task 4: Data-access layer and audit log

**Files:**
- Create: `src/lib/data/ctx.ts`, `src/lib/data/teamData.ts`, `supabase/migrations/0003_audit.sql` (audit_log table), `tests/db/audit.test.ts`

**Interfaces:**
- Produces: `type Ctx = { userId: string; role: Role }`; `type TeamData = { team: Team; interviews: Interview[]; experiments: Experiment[]; metrics: MetricPoint[]; decisions: Decision[]; spend: SpendEntry[] }`.
- Produces: `getTeamData(ctx: Ctx, teamId: string): Promise<TeamData>` (all app code reads team data only through this). When `ctx.role !== 'founder'` it inserts an `audit_log(reader_id, team_id, at, what)` row. `listAccessLog(ctx: Ctx, teamId: string): Promise<AuditEntry[]>` is founder-readable for their own team only.
- `audit_log` is append-only: no UPDATE or DELETE policy for anyone; INSERT only via service role.

- [ ] **Step 1:** Failing tests: `staff read of a team writes one audit row`, `founder read of own team writes no audit row`, `founder can list who accessed their team`, `founder cannot list another team's access log`, `audit_log rows cannot be updated or deleted`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the migration and both functions.
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: data-access layer with audit log`.

### Task 5: Ingestion adapter, manual entry, CSV import

**Files:**
- Create: `src/lib/ingest/types.ts`, `manual.ts`, `csv.ts`, `registry.ts`, `tests/ingest/csv.test.ts`, `tests/ingest/manual.test.ts`

**Interfaces:**
- Produces: `type MetricPoint = { teamId: string; metric: string; stage: MetricStage; value: number; periodStart: string; source: 'typed' | 'csv' | \`integration:${string}\` }`; `interface MetricSource { id: string; fetch(teamId: string, period: { from: string; to: string }): Promise<MetricPoint[]> }`; `registry.register(source: MetricSource): void`, `registry.get(id: string): MetricSource`.
- Produces: `parseCsv(text: string, mapping: Record<'metric'|'stage'|'value'|'periodStart', string>): { ok: true; points: Omit<MetricPoint,'teamId'|'source'>[] } | { ok: false; errors: { row: number; message: string }[] }`; `importPoints(ctx: Ctx, teamId: string, points, source: 'typed'|'csv'): Promise<{ inserted: number }>` (single transaction).

- [ ] **Step 1:** Failing tests: `parseCsv maps columns and returns points`; `parseCsv returns per-row errors for a bad stage and an unparseable date` (errors contain row numbers 3 and 5 for a fixture); `parseCsv fails with a clear error when a mapped column is missing`; `importPoints inserts nothing when any row is invalid`; `duplicate (team, metric, stage, periodStart) rows are rejected with a row error`; `imported rows carry source csv`; `registry.get throws for an unknown source id`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Add a unique index on `(team_id, metric, stage, period_start)` in migration `0004_metric_unique.sql`. Dates are ISO `YYYY-MM-DD`; reject others.
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: metric ingestion adapter, manual and CSV`.

### Task 6: Logging forms (interviews, experiments, metrics)

**Files:**
- Create: `src/app/(founder)/log/interviews/page.tsx`, `.../experiments/page.tsx`, `.../metrics/page.tsx`, `src/app/(founder)/log/actions.ts`, `tests/ui/log-actions.test.ts`

**Interfaces:**
- Consumes: Task 4 `Ctx`; Task 5 `importPoints`, `parseCsv`.
- Produces server actions: `addInterview(ctx, teamId, input: InterviewInput): Promise<{ id: string }>`, `addExperiment(ctx, teamId, input: ExperimentInput): Promise<{ id: string }>`, `completeExperiment(ctx, experimentId, result: { data: string; result: string }): Promise<void>`, `uploadMetricsCsv(ctx, teamId, file: string, mapping): Promise<ImportResult>`. Zod schemas for each input live beside the actions. Failed experiments use the same form with `result` free text; no extra friction.

- [ ] **Step 1:** Failing tests: `addInterview rejects empty notes`; `addExperiment requires hypothesis and success bar`; `a founder cannot add an interview to another team (error)`; `completeExperiment sets status done and stores data`; `failed result is accepted with the same fields as a success`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement actions and the three pages (plain forms, mobile-first single column, success message, no raw-table views).
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: logging forms and actions`.

### Task 7: Gate rules (pure functions)

**Files:**
- Create: `src/lib/gates/tiers.ts`, `checklist.ts`, `tally.ts`, `tests/gates/checklist.test.ts`, `tests/gates/tally.test.ts`

**Interfaces:**
- Produces: `type Tier = 2 | 3 | 4 | 5`; `checklist(tier: Tier, data: TeamData): { items: { key: string; label: string; have: number; need: number; met: boolean }[]; complete: boolean }`.
- Produces: `type Vote = { reviewerId: string; reviewerRole: 'staff' | 'keshif' | 'reviewer'; value: 'pass' | 'sprint_again' }`; `tallyVotes(votes: Vote[], opts: { money: boolean; eligible: number }): 'pass' | 'sprint_again' | 'pending'`.
- Produces: `GATE_DAYS: Record<2 | 3 | 4, string>` (`'2027-03-04'`, `'2027-04-15'`, `'2027-05-27'`); `isMoneyGate(tier: Tier): boolean` (true for 2 and 4).

- [ ] **Step 1:** Failing tests, checklist: `tier 2 incomplete with 9 interviews`; `tier 2 complete with 10 interviews, 2 complete experiments, llc true`; `an experiment missing its decision does not count`; `interviews without notes do not count`; `tier 3 needs all four stages`; `tier 4 needs a decision linked to an experiment with data`; `empty team data returns have 0 for every item and complete false`.
- [ ] **Step 2:** Failing tests, tally: `2 of 3 pass on a non-money gate -> pass`; `2 pass but keshif voted sprint_again on a money gate -> sprint_again`; `2 pass including keshif on a money gate -> pass`; `1 pass 1 sprint_again with eligible 2 (one recused) -> sprint_again`; `fewer votes than eligible and no majority -> pending`; `2 sprint_again -> sprint_again`.
- [ ] **Step 3:** Run. Expected: FAIL. Implement; both functions are pure and take plain data.
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: gate checklist and vote tally rules`.

### Task 8: Home screen (snapshot, decision, next experiment)

**Files:**
- Create: `src/components/charts/Funnel.tsx`, `Pace.tsx`, `TierProgress.tsx`, `src/app/(founder)/page.tsx`, `src/app/(founder)/decision-actions.ts`, `tests/ui/home.test.tsx`, `tests/ui/decision.test.ts`

**Interfaces:**
- Consumes: `getTeamData`, `checklist`.
- Produces: `deriveSnapshot(data: TeamData): { funnel: { stage: MetricStage; value: number | null }[]; interviewsPerWeek: { week: string; count: number }[]; experimentsRun: number; spendCents: number; tierProgress: ChecklistItem[] }`.
- Produces: `recordDecision(ctx, teamId, input: { experimentId: string; outcome: 'persist'|'pivot'|'stop'; reason: string; adviceFollowed: AdviceFollowed; nextExperiment?: ExperimentInput }): Promise<{ decisionId: string; nextExperimentId: string | null }>`. A persist or pivot requires `nextExperiment`; a stop does not.
- Layout order: snapshot charts, advisor cards, decision box.

- [ ] **Step 1:** Failing tests: `deriveSnapshot on empty data returns null funnel values, empty arrays, zeros (no NaN)`; `home renders empty states for a new team without throwing`; `recordDecision with persist creates the next experiment`; `recordDecision with persist and no nextExperiment is rejected`; `stop without a next experiment succeeds`; `recordDecision stores adviceFollowed`; `decision rejected when experiment belongs to another team`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement charts with Recharts (funnel bars, weekly pace line, tier progress bars with "missing: X" text). Single column on phones. Home must render without waiting on agents.
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: home snapshot and decision loop`.

### Task 9: Agent infrastructure

**Files:**
- Create: `src/lib/agents/models.ts`, `llm.ts`, `schemas.ts`, `limits.ts`, `runner.ts`, `supabase/migrations/0005_agents.sql` (advisor_cards, agent_runs), `tests/agents/runner.test.ts`, `tests/agents/fakeLlm.ts`

**Interfaces:**
- Produces: `interface LlmClient { complete<T>(args: { model: string; system: string; user: string; schema: z.ZodType<T>; timeoutMs: number }): Promise<T> }`; `anthropicClient(): LlmClient` (real, uses `@anthropic-ai/sdk`, structured JSON validated by Zod; any failure throws `LlmError`); `fakeLlm(script: unknown[]): LlmClient` in tests.
- Produces: `llmFromEnv(): LlmClient` which returns `anthropicClient()` when `LLM_MODE=real` and a built-in `demoLlm()` when `LLM_MODE=fake` (the default when `ANTHROPIC_API_KEY` is unset). `demoLlm()` returns plausible canned cards whose `cites` point at real rows of the team, so a person can click through the whole app on their own computer with no API key and no cost.
- Produces: `type Card = { agent: AdvisorName; claim: string; reasoning: string; confidence: 'low'|'medium'|'high'; cites: { table: 'interviews'|'experiments'|'metric_points'|'decisions'; id: string }[] }`; `validateCites(teamId: string, card: Card): Promise<boolean>` (every cite exists and has `team_id = teamId`; a card with zero cites is invalid unless `confidence = 'low'` and the claim is a data-gap statement).
- Produces: `canRun(teamId: string, now: Date): Promise<boolean>` (counts `agent_runs` in the last 24h < `DAILY_RUN_CAP_PER_TEAM`); `runAdvisors(teamId: string, trigger: 'new_data' | 'daily', llm: LlmClient): Promise<{ created: number; discarded: number; skipped: 'cap' | null }>`.

- [ ] **Step 1:** Failing tests: `llmFromEnv returns the demo client when LLM_MODE is fake or no key is set`; `demoLlm cards pass validateCites for every seeded team`; `runner stops with skipped cap after 8 runs in 24h`; `a card citing another team's row is discarded`; `a card citing a nonexistent id is discarded`; `LlmError from one advisor does not block the other three`; `malformed JSON from the model creates no card and does not throw`; `a timeout is logged in agent_runs with status error and is not retried within the same trigger`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Trigger points: `addInterview`, `addExperiment`, `importPoints`, `recordDecision` enqueue `runAdvisors(..., 'new_data')` after the response is sent (Next.js `after()`); a daily scheduled route calls `'daily'`. Prompts instruct: cite rows, state "not enough data" when n is thin, never invent numbers.
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: agent infrastructure with cite validation and run caps`.

### Task 10: The four advisors

**Files:**
- Create: `src/lib/agents/advisors/{dataQuality,experimentCoach,decisionAdvisor,gateReadiness}.ts`, `tests/agents/advisors.test.ts`, `tests/agents/fixtures/*.json`

**Interfaces:**
- Consumes: Task 9 `LlmClient`, `Card`, `TeamData`.
- Produces for each advisor: `run(data: TeamData, llm: LlmClient): Promise<Card[]>` and exported `buildPrompt(data: TeamData): { system: string; user: string }`.
- `gateReadiness` computes missing items with `checklist()` in code and passes them to the model as facts; the model only words them.

- [ ] **Step 1:** Failing tests using seeded fixtures and a fake LLM: `dataQuality prompt for the thin team includes n = 4 and the instruction to state insufficient data`; `dataQuality prompt for the messy team includes the onboarded-greater-than-acquired inconsistency as a computed fact`; `gateReadiness prompt lists exactly the missing tier 2 items for the stalled team`; `decisionAdvisor prompt asks what the data supports and what would change the call, and does not ask the model to choose persist, pivot, or stop`; `every advisor prompt includes only that team's rows`; `source tag appears in the prompt so typed and csv data are distinguishable`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the four advisors. Keep each prompt in its own file. Add `npm run eval:agents` that runs the real model on the six seeded teams and prints each card's cites validity (manual spot-check; not part of CI, needs `ANTHROPIC_API_KEY`).
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Commit `feat: four advisor agents`.

### Task 11: Gate submission, frozen snapshot, voting

**Files:**
- Create: `supabase/migrations/0006_gates.sql`, `src/lib/gates/submit.ts`, `src/lib/gates/vote.ts`, `src/app/(founder)/gate/page.tsx`, `tests/db/gates.test.ts`

**Interfaces:**
- Produces tables: `gate_submissions(id, team_id, tier, snapshot jsonb, created_at)`, `gate_votes(id, submission_id, reviewer_id, value, reasons text not null, created_at, unique(submission_id, reviewer_id))`, `gate_decisions(id, submission_id unique, result, decided_at)`.
- Produces: `submitForGate(ctx, teamId, tier: Tier): Promise<{ submissionId: string }>` (freezes `TeamData` into `snapshot`; rejects when `checklist().complete` is false); `castVote(ctx, submissionId, value, reasons): Promise<void>` (rejects conflicted reviewers; rejects a second vote); `finalize(submissionId): Promise<'pass'|'sprint_again'|'pending'>` (uses `tallyVotes`; on non-pending inserts `gate_decisions` and, when `pass`, bumps `teams.tier`).
- Policies: `gate_votes` and `gate_decisions` have no UPDATE or DELETE; founders cannot read votes for their own team until the decision exists.

- [ ] **Step 1:** Failing tests: `submitForGate rejects an incomplete checklist`; `snapshot is unchanged after the founder edits or deletes an interview (Review Focus 4)`; `a second vote by the same reviewer is rejected by the database (Review Focus 5)`; `two simultaneous votes from different reviewers both succeed`; `conflicted reviewer cannot vote`; `votes cannot be updated or deleted`; `finalize on a money gate without keshif pass yields sprint_again`; `pass at tier 2 sets team tier to 3`; `founder cannot read votes before the decision`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement migration and functions. Gate-day display uses `America/Los_Angeles`; early requests allowed whenever the checklist is complete.
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: gate submission, frozen snapshot, voting`.

### Task 12: Staff views (cohort overview, founder detail, review room)

**Files:**
- Create: `src/app/(staff)/page.tsx`, `src/app/(staff)/founder/[teamId]/page.tsx`, `src/app/(staff)/review/[submissionId]/page.tsx`, `tests/ui/staff.test.tsx`

**Interfaces:**
- Consumes: `getTeamData` (audited), `checklist`, `submitForGate` snapshots, `castVote`.
- Produces: `cohortRows(ctx: Ctx): Promise<{ teamId: string; name: string; tier: number; pace: number; missing: string[]; nextGate: string | null; risk: 'ok' | 'stalled' | 'thin_data' }[]>`.
- The review room shows the frozen snapshot, the four standing questions verbatim, a spend-versus-outcome table, the rubric inputs, the vote form (reasons required), and the advisor cards that were visible to the founder.

- [ ] **Step 1:** Failing tests: `cohortRows flags the stalled team as stalled and the thin team as thin_data`; `a founder cannot load /founder/[teamId] for any team (redirect)`; `review room lists the four standing questions`; `review room vote requires reasons`; `opening founder detail as staff writes an audit row`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement pages, reusing the Task 8 chart components.
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: staff views`.

### Task 13: Sealed shadow verdict and comparison

**Files:**
- Create: `supabase/migrations/0007_shadow.sql`, `src/lib/agents/shadow.ts`, `src/app/(staff)/compare/page.tsx`, `tests/db/shadow.test.ts`, `tests/agents/shadow.test.ts`

**Interfaces:**
- Produces: table `shadow_verdicts(id, submission_id unique, verdict text, reasons text, model text, created_at)`. Insert only via service role. SELECT policy for client roles: `exists (select 1 from gate_decisions d where d.submission_id = shadow_verdicts.submission_id)`.
- Produces: `runShadow(submissionId: string, llm: LlmClient): Promise<void>` using only `gate_submissions.snapshot` and the written rubric text in `src/lib/agents/rubric.ts`; it must not read `advisor_cards`, `gate_votes`, or comments.
- Produces: `comparison(ctx: Ctx): Promise<{ submissionId: string; human: string; shadow: string; agree: boolean; adviceFollowedRate: number }[]>`.

- [ ] **Step 1:** Failing tests: `staff selecting shadow_verdicts before a decision gets zero rows`; `keshif selecting before a decision gets zero rows`; `founder selecting gets zero rows before and after the decision`; `after a decision exists, staff can read the verdict`; `runShadow prompt contains the snapshot and rubric and no advisor card text`; `runShadow is idempotent (second call does not create a second verdict)`; `comparison reports agree true when verdict and decision match`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. `submitForGate` enqueues `runShadow` after commit. The seal lives in the policy; the UI adds nothing.
- [ ] **Step 4:** Run. Expected: PASS. Commit `feat: sealed shadow verdict and comparison`.

### Task 14: Anonymized benchmarks

**Files:**
- Create: `src/lib/benchmarks/compute.ts`, `src/components/charts/BenchmarkBar.tsx`, `tests/benchmarks/compute.test.ts`

**Interfaces:**
- Produces: `computeBenchmarks(cohort: TeamData[], forTeamId: string): { available: false } | { available: true; metrics: { key: 'interviewsPerWeek'|'experimentsPerMonth'|'funnelConversion'|'spendPerExperiment'; yours: number | null; median: number; p25: number; p75: number }[] }`.
- Cohort data is gathered server-side with the service role; the function returns no other team's raw values.

- [ ] **Step 1:** Failing tests: `returns available false for 3 teams`; `returns available true for 4 teams with correct median`; `result contains no other team id or per-team value`; `a team with no data gets yours null, not zero`.
- [ ] **Step 2:** Run. Expected: FAIL. Implement. Run. Expected: PASS. Commit `feat: anonymized benchmarks`.

### Task 15: Invites, consent, sprint-circle prep, mobile pass

**Files:**
- Create: `src/app/consent/page.tsx`, `src/app/invite/actions.ts`, `src/lib/email/send.ts`, `src/lib/agents/sprintPrep.ts`, `tests/ui/consent.test.ts`, `tests/agents/sprintPrep.test.ts`

**Interfaces:**
- Produces: `inviteUser(ctx: Ctx, email: string, role: Role, teamId?: string): Promise<void>` (staff only; sends via Resend; records the invite); `acceptConsent(userId: string): Promise<void>` (stores `consented_at`; every app page redirects to `/consent` until set); `draftSprintCircle(data: TeamData, llm: LlmClient): Promise<{ thought: string; ran: string; learned: string; decided: string }>` using `claude-haiku-5-5`.
- Consent text states plainly: SIC and Keshif can see everything you log; leaving data out can stop a gate from clearing; staff reads of your data are logged and you can see them.

- [ ] **Step 1:** Failing tests: `a founder cannot invite`; `unconsented user is redirected to /consent from home`; `consent page contains the three statements above`; `draftSprintCircle returns the four fields and cites only existing rows`; `invited email not on the list cannot sign in`.
- [ ] **Step 2:** Run. Expected: FAIL. Implement. Run. Expected: PASS.
- [ ] **Step 3:** Manually check every founder page at 390 px width in a browser; fix horizontal scroll. Commit `feat: invites, consent, sprint prep, mobile pass`.

### Task 16: Deploy and launch checklist

**Files:**
- Create: `docs/launch-checklist.md`, `vercel.json` (daily advisor sweep route, once per day), `src/app/api/cron/daily/route.ts`, `tests/ui/cron.test.ts`

**Interfaces:**
- Produces: `GET /api/cron/daily` requires header `Authorization: Bearer ${CRON_SECRET}`; returns 401 otherwise; otherwise runs `runAdvisors(teamId, 'daily', ...)` for every team and returns `{ teams: number }`.

- [ ] **Step 1:** Failing tests: `cron route returns 401 without the secret`; `cron route runs once per team with the secret`.
- [ ] **Step 2:** Run. Expected: FAIL. Implement. Run. Expected: PASS.
- [ ] **Step 3:** Deploy the staging project to Vercel (Hobby) connected to the GitHub repo; set env vars in Vercel, never in git. Run the migrations against the staging Supabase project with `npx supabase db push`.
- [ ] **Step 4:** Walk `docs/launch-checklist.md` with the user: Supabase upgraded to Pro with backups on; Anthropic monthly spend limit set; `DAILY_RUN_CAP_PER_TEAM` in place; invite list matches the admitted founders; consent screen live; legal review of consent text and AI provider data terms signed off; permission tests green in CI on `main`; seeded fake data removed from production; Vercel Hobby commercial-use terms read and accepted (or Pro purchased). Commit `chore: deploy config and launch checklist`.

---

## Manual test script (user runs after Tasks 8, 11, 13)

1. `npm run seed`, `npm run dev`. Log in as `strong`, `new`, `thin` in turn. Confirm: new shows empty states; thin gets a "not enough data" card.
2. Log in as `strong`, record a persist decision, confirm a new experiment appears.
3. As `strong`, submit for Tier 2. As `staff`, `keshif`, and `reviewer` vote. Try voting as `conflictedReviewer` (must fail).
4. Before the decision, open the compare page as staff: no verdict. After the decision: verdict appears next to the human result.
5. As `strong`, try to open another team's URL: must redirect.

## Self-review notes

- Spec coverage: roles and isolation (T2), loop (T6, T8), gates (T7, T11), advisors (T9, T10), shadow seal (T13), ingestion (T5), benchmarks (T14), consent and audit (T4, T15), cost limits (T9, T16), launch (T16). Deferred agents and integrations are intentionally absent.
- Names consistent: `getTeamData`, `Ctx`, `checklist`, `tallyVotes`, `runAdvisors`, `runShadow`, `LlmClient`, `Card`.
- Review Focus items 1 to 5 each map to a named test above.
