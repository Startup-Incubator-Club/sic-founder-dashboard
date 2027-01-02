# SIC founder dashboard: notes for AI coding agents

A web app for the Startup Incubator Club founder pilot. Founders log interviews, experiments, metrics, decisions and spend. A three-person committee votes at funding gates. No AI runs on the server: founders may bring their own AI, at their own discretion (design doc `docs/superpowers/specs/2026-12-24-no-server-ai-design.md`). It holds founders' private data, so most of this file is about not leaking it.

Background: `docs/superpowers/specs/2026-12-15-founder-dashboard-design.md` (what and why; superseded in part by the 2026-12-24 no-server-AI design), `docs/superpowers/plans/2026-12-15-founder-dashboard.md` (how it was built) and `docs/launch-checklist.md` (deploying; section D lists every route).

## Stack

Next.js 15 (App Router) with TypeScript, Supabase (Postgres, row-level security, Auth), Zod, and Resend for email. Node 24. Vitest with Testing Library for tests.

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

Leave `EMAIL_MODE` unset locally: emails, sign-in links included, are printed to the server console instead of sent.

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
- `src/app/api/cron/daily/`: the daily meeting-signal sync and staff digest. `vercel.json` schedules it (`daily-signals`).
- `src/lib/data/`: `Ctx`, row types, `loadTeamData` / `getTeamData` / `auditRead`.
- `src/lib/supabase/`: `serverClient()` / `getCtx()` (user-scoped) and `adminClient()` (service role).
- `src/lib/benchmarks/`: the cohort medians on founder home. `load.ts` keeps them in Next's cache and refreshes them after ten minutes (the first visit after that still gets the old ones); it may hold aggregates only, never a team's rows, name or own value. The founder's own numbers are added fresh.
- `src/lib/secrets.ts`: AES-256-GCM for stored keys (`SECRETS_ENCRYPTION_KEY`).
- `src/lib/prep/`: the sprint-circle summary on `/prep`, pulled from the latest logged rows by plain code.
- `src/lib/gates/`: tiers, checklist, submission, votes and tallying.
- `src/lib/signals/`: meeting signals ("Needs a meeting" on `/staff`, the daily staff digest, the founder's view on `/gate`, the Keshif booking link). Signals are arithmetic over counts and dates in `compute.ts`. Wording lives only in `labels.ts`; computed states say "checklist complete" and "eligible for review", never "ready", "passed" or "cleared". Nudges are written only by the daily cron (`sync_team_nudges`, service role) and by the `request_meeting` / `act_on_nudge` database functions. Nothing here changes `teams.tier`.
- `src/lib/intake/`: the GitHub App only (AI intake, Granola and email forwarding were removed in 0018). `mode.ts` (the `GITHUB_APP_MODE` and `TRANSCRIBE_MODE` switches: off, fake or real; off by default), `github/` (App JWT and signed install state in `app.ts`, the path-guarded code-blind client in `client.ts`, weekly counts, consent text, connect and disconnect in `connect.ts`, sync). GitHub makes no drafts: `/api/github/callback` links an installation, and `/api/webhooks/github` plus the sweep at `/api/cron/intake` (three times a day) keep `github_weekly_counts` (numbers only) current; founders see them on home, staff and Keshif on the staff founder page only while the founder shares them (audited as `github_counts`). Founders manage it at `/connections`.
- `src/lib/mcp/`: the AI connector at `/api/mcp` (`auth.ts` builds the founder's `Ctx` from the bearer token, `tools.ts` the 25 tools, `server.ts` the handler). Sign-in is Supabase Auth's OAuth 2.1 server, which sends founders to `/oauth/consent`. Founders see the connector URL and revoke apps at `/connections`.
- `src/lib/evidence/edit.ts`: change or delete a team's own evidence rows (used by the connector).
- `src/lib/transcribe/`: recordings. `limits.ts` (constants shared with the browser recorder), `keys.ts` (the team's Deepgram key, encrypted with `src/lib/secrets.ts`), `deepgram.ts` (the one Deepgram call), `recordings.ts` (upload, transcribe, list, rename, link, delete, and the cron's `deleteStaleAudio`). `TRANSCRIBE_MODE` switches it: off, fake or real; off by default. `link.ts` finds the recording in a pasted `/record/<id>` link (the connector's `get_recording` takes one). Each transcript has its own page at `/record/<id>`, founders on the team only: never make that link public. Founders record at `/record` and save the key at `/connections`.
- `src/lib/sentry/`: error monitoring, in the Sentry org `startup-incubator-club`. `options.ts` (settings shared by `src/instrumentation-client.ts`, `src/sentry.server.config.ts` and `src/sentry.edge.config.ts`), `scrub.ts` (strips emails, query strings, tokens and GitHub repo names from everything sent), `replay.ts` (masked replays of visits that hit an error, started by `src/components/ErrorReplay.tsx` after sign-in), `cron.ts` (the `daily-signals` monitor). It reports from Vercel only; build with `SENTRY_LOCAL=1` to report from your machine.
- `supabase/migrations/`: schema, RLS policies and triggers, `0001` to `0022`.
- `tests/`: `db/` (RLS and schema, against the real local DB), `ui/`, and others.

## Security rules. Don't break these

1. **Row-level security is what keeps data apart.** Page and action code reads through `ctx.db`, the signed-in user's client from `getCtx()`, so Postgres decides what they can see. `adminClient()` bypasses RLS. Use it only in server-side paths that already use it: background jobs (cron), audit inserts, gate submissions and decisions, invites. Never let it reach client code. The GitHub App adds three, pending James: the install callback (`src/app/api/github/callback/route.ts` through `src/lib/intake/github/connect.ts`, after the signed state, the session's team and GitHub's `/user/installations` check; also GitHub disconnect), the GitHub webhook route (`src/app/api/webhooks/github/route.ts`, after the signature check) and the GitHub sync (`src/lib/intake/github/sync.ts`, also run by `/api/cron/intake`). `intake_connections`, `intake_webhook_events` and `github_installations` have no policies and no client grants; `github_weekly_counts` is read-only for clients. Recordings add two: the team's Deepgram key (`src/lib/transcribe/keys.ts`: save and remove only after the session check that the caller is a founder on that team; load only inside `transcribeRecording`, after the recording was read through RLS) and `deleteStaleAudio` in `/api/cron/daily`. `team_secrets` has no policies and no client grants. The login rate limit adds one: `src/lib/auth/throttle.ts` calls only `take_login_attempt` and `clear_login_attempts` (0021); `login_attempts` has no policies and no client grants, and the functions are granted to the service role only.
2. **No Supabase client in the browser, and no `NEXT_PUBLIC_` env vars.** All Supabase access is server-side.
3. **Every `"use server"` export is a public endpoint anyone can call.** Build the `Ctx` from the session with `getCtx()`. Never trust a user id, role or team id sent by the client to decide access. Validate input with Zod. Code that takes a `Ctx` lives in plain modules, and the `"use server"` files are thin wrappers around it.
4. **New tables:** in the same migration, enable RLS, `revoke all ... from anon`, grant only what the policies need, and add RLS tests in `tests/db/`. Nothing is granted by default (0022), so also grant the service role what the server needs: without it the live app can't touch the table.
5. **Migrations:** add a new numbered file (`0023_...sql`). Don't edit existing ones: other people have them applied.
6. **Founders can't promote themselves.** They never write their own `tier`, role, team membership, gate submissions or decisions. `teams` accepts client updates only to `llc_formed` and `showcase_notes`. A team's tier changes only when a gate decision is recorded.
7. **Staff reads of a team's data are audited** through `getTeamData(ctx, team, what)` or `auditRead`. Founders see these at `/access`. New staff views of founder data must audit too.
8. **No model calls from the server. Nothing automated may sway a gate vote.** Founders may use their own AI on their own data; the server only stores data and computes numbers with plain code. `tests/lib/no-server-ai.test.ts` fails if a model SDK comes back. The one exception is speech to text: Deepgram, called only from `src/lib/transcribe/deepgram.ts`, behind `TRANSCRIBE_MODE`, with the team's own key.
9. **Sign-in is invite-only.** Public signup is off. Staff invite people at `/staff/invite`. Sign-in links go through `/auth/confirm`, which shows a Continue button that POSTs, because email scanners open GET links and would use up the one-time token. A new link can't be sent within 10 minutes of the last one. Password sign-ins and link requests are rate limited per email and per visitor IP (0021, `src/lib/auth/throttle.ts`, design doc 2026-12-30) and fail closed; a new way to sign in needs the same limit. Don't add self-signup. People sign in with an email and password; the emailed link is how they set the first one or replace a forgotten one, at `/password`. That page (`src/lib/auth/password.ts`) takes a new password without the current one only within an hour of an emailed link; any other session must give the current password, rate limited like a sign-in. New passwords are at least 12 characters and checked against Have I Been Pwned (only the first 5 characters of the hash are sent; if it's down the password is allowed). Changing one ends the person's other sessions and connected AI apps.
10. **`/api/cron/daily` and `/api/cron/intake` require `Authorization: Bearer $CRON_SECRET`** (timing-safe comparison) and answer 401 when the secret isn't set.
11. **`/api/mcp` acts as the signed-in founder.** Its handler never calls `adminClient()`; its tools reuse the dashboard's plain modules. Input checks live in the database (0019) because connector tokens can reach Supabase's REST API directly. OAuth tokens held by non-founders are refused by restrictive policies. A new table needs a `<table>_oauth_founders_only` policy, and a new function granted to `authenticated` needs `connector_guard()`.
12. **Transcripts are founders only.** Only founders on the team can read `recordings` (staff have no policy), and `loadTeamData` never reads them: SIC sees an interview only when a founder logs one. The `recordings` bucket is private; audio is deleted as soon as the transcript is saved, and the daily cron deletes any audio file older than 24 hours, with or without a recording (so audio lives about 48 hours at most). The browser uploads straight to the team's folder through a signed URL, so audio never passes through a server function. A recording's audio path is pinned to its own id in its own team's folder, clients can only clear it, and an upload needs a recording waiting at that path (0020); clients cannot set `created_at` or `consent_at`.
13. **Sentry gets errors, not founder data.** Don't turn on anything in `dataCollection`, unmask replays, call `Sentry.setUser` with a name or email, or put founders' text in an error message, log or tag. Anything new that is sent must pass through `src/lib/sentry/scrub.ts`. Replays store page addresses and link targets whole, whatever is masked: keep personal data out of page URLs, and keep `BLOCKED_LINKS` in `replay.ts` covering any link that holds some.

## Other rules

- **Secrets:** `.env.local` is git-ignored. Never print it, commit it, or paste its values anywhere. Production keys live only in Vercel.
- **Never run `npm run seed` against a hosted database.** `--allow-remote` requires `SEED_PASSWORD`.
- **Costs:** free tiers throughout (design doc 2026-12-24). Check with James before adding anything paid.
- **Dates** are San Diego time: use the helpers in `src/lib/dates.ts` rather than raw UTC dates.
- **Speed:** every database call that waits for another one adds to the page's load time, so start reads that don't depend on each other together (`Promise.all`). A new folder of pages needs its own `loading.tsx`, below the layout that checks who may see it (`tests/speed/`).
- **Mobile:** founders use phones. Check new pages at 390 px wide.
- **Known risks:** the GitHub App was merged without a code review. `docs/known-risks.md` lists what to check before switching it on in production.
