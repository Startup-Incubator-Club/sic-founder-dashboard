# SIC founder dashboard: notes for AI coding agents

A web app for the Startup Incubator Club founder pilot. Founders log interviews, experiments, metrics, decisions and spend. AI advisors give advice that cites the founders' own data. A three-person committee votes at funding gates, and a sealed AI "shadow" verdict is compared with the human result afterwards. It holds founders' private data, so most of this file is about not leaking it.

Background: `docs/superpowers/specs/2026-12-15-founder-dashboard-design.md` (what and why), `docs/superpowers/plans/2026-12-15-founder-dashboard.md` (how it was built) and `docs/launch-checklist.md` (deploying; section D lists every route).

## Stack

Next.js 15 (App Router) with TypeScript, Supabase (Postgres, row-level security, Auth), Zod, Recharts, the Anthropic SDK, and Resend for email. Node 24. Vitest with Testing Library for tests.

## Run it locally

Needs Docker running, for local Supabase.

```sh
npm ci
npx supabase start          # local Postgres + Auth; migrations are applied
npx supabase status -o env  # copy API_URL, ANON_KEY, SERVICE_ROLE_KEY into .env.local
                            # as SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
npm run seed                # fake cohort; prints the logins
npm run dev
```

Leave `LLM_MODE` and `EMAIL_MODE` unset locally. The AI then gives canned demo answers for free, and emails, sign-in links included, are printed to the server console instead of sent.

## Before you call a change done

```sh
npm run lint && npm run typecheck && npm test && npm run build
```

- `npm test` needs local Supabase running. It runs test files one at a time, and **it wipes the local database**: run `npm run seed` again afterwards.
- CI (`.github/workflows/ci.yml`) runs lint, typecheck and tests on every pull request.
- Work on a branch and open a pull request into `main`. James reviews and merges.

## Where things are

- `src/app/(founder)/`: founder pages. `(gated)/` sits behind the consent screen; `/access`, where founders see which staff read their data, does not.
- `src/app/staff/`: staff, committee and invite pages. `layout.tsx` and `guard.ts` keep founders out.
- `src/app/api/cron/daily/`: the daily meeting-signal sync and staff digest (these run first, without AI), the daily advisor sweep, plus retries of missing shadow verdicts. `vercel.json` schedules it.
- `src/lib/data/`: `Ctx`, row types, `loadTeamData` / `getTeamData` / `auditRead`.
- `src/lib/supabase/`: `serverClient()` / `getCtx()` (user-scoped) and `adminClient()` (service role).
- `src/lib/agents/`: LLM client, advisors, prompt formatting, shadow verdict, rubric, limits, model names.
- `src/lib/gates/`: tiers, checklist, submission, votes and tallying.
- `src/lib/signals/`: meeting signals ("Needs a meeting" on `/staff`, the daily staff digest, the founder's view on `/gate`, the Keshif booking link). Signals are arithmetic over counts and dates in `compute.ts`, never model output: nothing in `src/lib/signals/` imports `@/lib/agents`. Wording lives only in `labels.ts`; computed states say "checklist complete" and "eligible for review", never "ready", "passed" or "cleared". Nudges are written only by the daily cron (`sync_team_nudges`, service role) and by the `request_meeting` / `act_on_nudge` database functions. Nothing here changes `teams.tier`.
- `src/lib/intake/`: evidence intake (drafts). Chat box and paste-in (`submit.ts`, switch `chatMode.ts` = `INTAKE_CHAT_MODE`), extraction (`wrap.ts`, `sort.ts`, `extract.ts`, `quotes.ts`, `pipeline.ts`), drafts, confirm and the sync log (`drafts.ts`, `inbox.ts`, `schemas.ts`), hard per-team and global daily caps enforced in the database by `intake_reserve` and `intake_finish_run` (migration 0014; `caps.ts` only displays them) and provenance labels (`provenance.ts`). Drafts are visible only to founders of the team and reach the evidence tables only through `confirm_draft` (migration 0014). Founder pages: `/inbox`, `/inbox/paste`, the chat box on home. Sources: `connections.ts` (connect and disconnect a source), `secrets.ts` (AES-256-GCM for stored keys), `granola/` (client, fake, note mapping, consent text, sync), `github/` (the GitHub App: App JWT and signed install state in `app.ts`, the path-guarded code-blind client in `client.ts`, weekly counts, consent text, connect and disconnect in `connect.ts`, sync), `email/` (forwarding addresses: only a hash of the token is stored and the address is shown once; Svix check, Resend inbound client and fake, Gmail confirmation parsing, consent text, `receive.ts` turning one email into interview or spend drafts, reserved through `intake_reserve` and also held under the separate inbound caps `INBOUND_EMAIL_CAP_*`). Founders manage sources at `/connections`; `/api/webhooks/granola/[connectionId]`, `/api/webhooks/resend` and `/api/cron/intake` (three times a day) feed drafts. GitHub makes no drafts: `/api/github/callback` links an installation, and `/api/webhooks/github` plus the sweep keep `github_weekly_counts` (numbers only) current; founders see them on home, staff and Keshif on the staff founder page only while the founder shares them (audited as `github_counts`). Each source has its own switch (`GRANOLA_MODE`, `GITHUB_APP_MODE`, `INBOUND_EMAIL_MODE`: off, fake or real; off by default). Resend counts received mail against the same daily quota as sign-in links, so inbound must run on a separate Resend account (design doc Q12) before `INBOUND_EMAIL_MODE` is switched on.
- `supabase/migrations/`: schema, RLS policies and triggers, `0001` to `0017`.
- `tests/`: `db/` (RLS and schema, against the real local DB), `agents/` (with `fakeLlm.ts`), `ui/`, and others.

## Security rules. Don't break these

1. **Row-level security is what keeps data apart.** Page and action code reads through `ctx.db`, the signed-in user's client from `getCtx()`, so Postgres decides what they can see. `adminClient()` bypasses RLS. Use it only in server-side paths that already use it: background jobs (cron, advisor runner, shadow, benchmarks), audit inserts, gate submissions and decisions, invites. Never let it reach client code. Evidence intake adds four, pending James sign-off (design doc "New adminClient() paths"): the connections module (`src/lib/intake/connections.ts`, connect and disconnect after the session checks), the Granola webhook route (`src/app/api/webhooks/granola/[connectionId]/route.ts`, after the signature check), the intake sweep (`src/app/api/cron/intake/route.ts`) and the Granola sync (`src/lib/intake/granola/sync.ts`). Their tables (`intake_connections`, `intake_secrets`, `intake_webhook_events`, `intake_items`) have no policies and no client grants. The sync stores drafts and item hashes only through `intake_store_item`, and disconnect clears everything through `intake_disconnect`. Both are service-role-only functions in 0015 that lock the connection row, so a disconnect is never undone by a sync that is still running. Every sync write to `intake_connections` filters on the connection id and `status <> 'disconnected'`. Granola reserves its model calls with `intake_reserve` like every other source. The GitHub App adds three more, also pending James: the install callback (`src/app/api/github/callback/route.ts` through `src/lib/intake/github/connect.ts`, after the signed state, the session's team and GitHub's `/user/installations` check; also GitHub disconnect), the GitHub webhook route (`src/app/api/webhooks/github/route.ts`, after the signature check) and the GitHub sync (`src/lib/intake/github/sync.ts`). `github_installations` has no policies and no client grants; `github_weekly_counts` is read-only for clients. Email forwarding (P5) adds three more, also pending James: the email forwarding module (`src/lib/intake/email/forwarding.ts`, create, rotate and turn off the team's address after the session checks), the Resend webhook route (`src/app/api/webhooks/resend/route.ts`, after the Svix signature check) and the inbound processor it calls (`src/lib/intake/email/receive.ts`). Their tables (`inbound_addresses`, `inbound_confirmations`) have no policies and no client grants. The inbound processor stores drafts only through `intake_store_item` and reserves its model calls with `intake_reserve`.
2. **No Supabase client in the browser, and no `NEXT_PUBLIC_` env vars.** All Supabase access is server-side.
3. **Every `"use server"` export is a public endpoint anyone can call.** Build the `Ctx` from the session with `getCtx()`. Never trust a user id, role or team id sent by the client to decide access. Validate input with Zod. Code that takes a `Ctx` lives in plain modules, and the `"use server"` files are thin wrappers around it.
4. **New tables:** in the same migration, enable RLS, `revoke all ... from anon`, grant only what the policies need, and add RLS tests in `tests/db/`. Supabase's default grants would otherwise let anyone read a new table.
5. **Migrations:** add a new numbered file (`0018_...sql`). Don't edit existing ones: other people have them applied.
6. **Founders can't promote themselves.** They never write their own `tier`, role, team membership, gate submissions or decisions. `teams` accepts client updates only to `llc_formed` and `showcase_notes`. A team's tier changes only when a gate decision is recorded.
7. **Staff reads of a team's data are audited** through `getTeamData(ctx, team, what)` or `auditRead`. Founders see these at `/access`. New staff views of founder data must audit too.
8. **AI must not sway gate votes.** Shadow verdicts stay sealed by RLS until a `gate_decisions` row exists, and advisor cards are hidden in the review room until then. Keep it that way.
9. **Founder text in prompts is data, not instructions.** It goes inside `<team_data>` through `formatRows` in `src/lib/agents/prompt.ts`, which neutralises `<` and `>`. Facts the program computes go in a separate `<computed_facts>` block. Advisors cite rows by their `[table:uuid]` tags, and the citations are checked against the database.
10. **Real AI calls and real emails are opt-in.** Only `LLM_MODE=real` and `EMAIL_MODE=real` turn them on. On Vercel, both throw unless set to `real`. Tests use `tests/agents/fakeLlm.ts` and never call the API.
11. **Sign-in is invite-only.** Public signup is off. Staff invite people at `/staff/invite`. Sign-in links go through `/auth/confirm`, which shows a Continue button that POSTs, because email scanners open GET links and would use up the one-time token. A new link can't be sent within 10 minutes of the last one. Don't add self-signup.
12. **`/api/cron/daily` and `/api/cron/intake` require `Authorization: Bearer $CRON_SECRET`** (timing-safe comparison) and answer 401 when the secret isn't set.

## Other rules

- **Secrets:** `.env.local` is git-ignored. Never print it, commit it, or paste its values anywhere. Production keys live only in Vercel.
- **Never run `npm run seed` against a hosted database.** `--allow-remote` requires `SEED_PASSWORD`.
- **Costs:** advisor runs are capped and debounced (`DAILY_RUN_CAP_PER_TEAM`, `NEW_DATA_DEBOUNCE_MS` in `src/lib/agents/limits.ts`), and the model names are in `src/lib/agents/models.ts`. Check with James before raising limits or switching to pricier models.
- **The shadow rubric** (`src/lib/agents/rubric.ts`) is a DRAFT for the committee to approve. Don't change its criteria without James.
- **Dates** are San Diego time: use the helpers in `src/lib/dates.ts` rather than raw UTC dates.
- **Mobile:** founders use phones. Check new pages at 390 px wide.
- **Known risks:** evidence intake was merged without a code review. `docs/known-risks.md` lists what to check before switching any intake source on in production.
