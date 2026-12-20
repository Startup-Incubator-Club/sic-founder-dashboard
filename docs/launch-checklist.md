# Launch checklist

Everything here is run by a person. Nothing in the repo deploys itself.

## A. Deploy steps

- [ ] Create the Supabase project (Free until Jan 25). Note the project ref, URL, anon key and service-role key.
- [ ] `npx supabase link --project-ref <ref>`
- [ ] `npx supabase db push` (applies migrations 0001 to 0016).
- [ ] Pick a us-west Supabase region when creating the project (San Diego users, and the home page makes many sequential Supabase calls).
- [ ] Disable public signups on the hosted project with the dashboard toggle only: Authentication, Sign In / Providers, turn off "Allow new users to sign up". Do not run `supabase config push`: it would push the local auth config (`site_url` 127.0.0.1, password length, rate limits) to the hosted project.
- [ ] Verify signups are closed: an anon `signUp` call against the hosted project must fail.
- [ ] Verify hosted Auth email OTP expiry is 3600 seconds (Authentication, Sign In / Providers, Email). The emails promise "1 hour".
- [ ] Create the Vercel project from the GitHub repo (Hobby plan).
- [ ] Set the Vercel project's Node.js version to 24.x (Project Settings, Build and Deployment). `package.json` also pins `engines.node` to 24.x.
- [ ] Set the Vercel function region to match Supabase: Project Settings, Functions, Region, a us-west region (the default is `iad1`).
- [ ] Set every env var from `.env.example` in Vercel (never in git). Scope: set every secret and mode variable for **Production only**. Preview deployments get none of `EMAIL_MODE`, `LLM_MODE`, `CRON_SECRET`, `SITE_URL` or the keys, so a preview fails loudly instead of emailing links that point at the production host:
  - [ ] `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
  - [ ] `ANTHROPIC_API_KEY`
  - [ ] `LLM_MODE=real`
  - [ ] `EMAIL_MODE=real` (deployed sites refuse to send anything else)
  - [ ] `RESEND_API_KEY`
  - [ ] `EMAIL_FROM` on a Resend-verified domain (add the DNS records Resend lists on the sending domain first)
  - [ ] `SITE_URL` = the production URL, no trailing slash
  - [ ] `CRON_SECRET` = random, at least 16 characters
  - [ ] `KESHIF_BOOKING_URL` = the Keshif partner's https Calendly or Cal.com link (optional: unset hides the booking link on `/gate`)
  - [ ] `KESHIF_BOOKING_RELEASE` = `auto` (default) or `staff` (pending James, open question S2)
  - [ ] `INTAKE_CHAT_MODE`: leave unset (off) until James approves the intake models (design doc 2026-12-20, Q11). `real` also needs `LLM_MODE=real`; `fake` refuses to run on Vercel
  - [ ] `GRANOLA_MODE` = unset (off) until James approves the models and Granola access (design doc Q2, Q8, Q11); then `real`. Never `fake` on Vercel (it throws)
  - [ ] `INTAKE_ENCRYPTION_KEY` = 32 random bytes, base64 (`openssl rand -base64 32`), **Production only**, only when Granola is switched on. Losing it means every founder reconnects; changing it needs the rotation step in `src/lib/intake/secrets.ts`
  - [ ] `GITHUB_APP_MODE` = unset (off) until James answers design doc Q1 (permissions) and Q8 (who owns the App and its key); then `real` with the GitHub App settings below. Never `fake` on Vercel (it throws)
  - [ ] `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET`, `GITHUB_APP_STATE_SECRET` (32+ random characters), **Production only**, only when GitHub is switched on
  - [ ] `INBOUND_EMAIL_MODE` = unset (off) until James answers design doc Q4 (domain and DNS) and Q12 (separate Resend account or paid plan), and approves the models (Q11). See "Email forwarding setup" below. Never `fake` on Vercel
  - [ ] Do not set `SEED_PASSWORD` in production
- [ ] Deploy to production.
- [ ] Vercel schedules: confirm `daily-advisors` (06:00 America/Los_Angeles, `GET /api/cron/daily`) is active in production, then run it once from the dashboard. It runs at about 06:00 to 06:15 Pacific: Hobby schedules can start up to 15 minutes late. Expect JSON `{ teams, failed, shadows, signals, digest }`. `signals` and `digest` run before the LLM check, so they appear even when the response is a 500 for the advisor part.
- [ ] Vercel schedules: confirm `intake-sweep` (07:00, 13:00 and 19:00 America/Los_Angeles, `GET /api/cron/intake`) is active. With `GRANOLA_MODE` off it only prunes old webhook ids and answers `{ "granola": "off" }`. Together with `daily-advisors` that is about 124 scheduled runs a month, far under Hobby's 5,000 (design doc, Sync and scheduling).
- [ ] Never run `npm run seed` against production.

### GitHub App setup (only when GitHub is switched on; pending James, design doc Q1 and Q8)

- [ ] Create a GitHub App (not an OAuth App) under the owner James picks (Q8): Settings, Developer settings, GitHub Apps, New GitHub App.
- [ ] Repository permissions, all **Read-only**: Metadata, Pull requests, Issues, Deployments. Nothing else: no Contents, no Commit statuses, no Actions. Account permissions: none.
- [ ] Callback URL: `$SITE_URL/api/github/callback`. Tick **Request user authorization (OAuth) during installation**. Leave "Expire user authorization tokens" on (the hub uses the user token once and never stores it).
- [ ] Setup URL: not used. With user authorization during installation on, GitHub sends founders to the Callback URL after they install.
- [ ] Webhook: active, URL `$SITE_URL/api/webhooks/github`, a random secret (the same value goes in `GITHUB_APP_WEBHOOK_SECRET`). Subscribe to events: **Pull request**, **Issues**, **Deployment status**. GitHub sends `installation` and `installation_repositories` events to every App without a subscription.
- [ ] Where can this App be installed: "Any account" (founders install on their own account or startup org).
- [ ] Generate a private key, put it in `GITHUB_APP_PRIVATE_KEY` (Vercel Production only), and delete the downloaded file.
- [ ] Copy the App ID, the slug from the App's public URL, the Client ID and a new client secret into the env vars above.
- [ ] Test with a staff GitHub account on a throwaway repo: connect at `/connections`, merge a PR, see the number on home within a minute, then disconnect and confirm the App is gone from github.com/settings/installations.
### Email forwarding setup (P5, only after Q4 and Q12 are answered)

Resend counts every received email against the account's quota (free plan: 100 a day, 3,000 a month) when it arrives, before our code sees it, so the inbound caps (`INBOUND_EMAIL_CAP_PER_TEAM_DAY` 5, `INBOUND_EMAIL_CAP_GLOBAL_DAY` 30) limit what is read, not what is counted. A flood to a leaked address on the sending account could use up the day's sign-in links. Sign-in email itself is unchanged.

- [ ] Inbound runs on a **separate Resend account** (recommended, Q12) or a paid plan. Never on the sign-in account's free plan
- [ ] A dedicated subdomain (e.g. `in.<domain>`), not the sending domain: its MX record routes all of that subdomain's mail to Resend. Add the MX record Resend lists for receiving. Or use the account's `<id>.resend.app` address for the pilot
- [ ] In that Resend account: add a webhook for `email.received` to `$SITE_URL/api/webhooks/resend`; copy its signing secret
- [ ] Vercel Production: `INBOUND_EMAIL_DOMAIN` (the subdomain), `RESEND_INBOUND_WEBHOOK_SECRET` (the `whsec_` secret), `RESEND_INBOUND_API_KEY` (the inbound account's key; unset falls back to `RESEND_API_KEY`, which only makes sense on a paid plan), then `INBOUND_EMAIL_MODE=real`
- [ ] Test: create an address on `/connections`, forward a receipt to it, see a spend draft in `/inbox`; set up a Gmail forward and see the confirmation code on `/connections`; rotate and check mail to the old address is dropped

## B. Before real founders (launch gates)

- [ ] Supabase upgraded to Pro with backups on
- [ ] Anthropic monthly spend limit set
- [ ] Anthropic org rate limits checked in the Console: the daily sweep fires 4 x N Sonnet calls at once with no retries, and a low per-minute limit would return 429 for most of them
- [ ] `DAILY_RUN_CAP_PER_TEAM` in place
- [ ] Invite list matches the admitted founders
- [ ] Consent screen live
- [ ] Legal review of consent text and AI provider data terms signed off
- [ ] Permission tests green in CI on `main`
- [ ] Seeded fake data removed from production
- [ ] Vercel Hobby commercial-use terms read and accepted (or Pro purchased)

## C. Before real founders log in

- [ ] James approves the DRAFT shadow rubric (`src/lib/agents/rubric.ts`)
- [ ] Advisor debounce is decided: a `new_data` run is skipped if a batch for that team started in the last 10 minutes (`NEW_DATA_DEBOUNCE_MS` in `src/lib/agents/limits.ts`). The daily sweep is exempt from the 8 per day cap. Change the constant to tune it
- [ ] Real-phone check at 390 px: founder pages, login, consent and `/prep`
- [ ] Run the manual test script below
- [ ] Optional: switch the schedule to a private function target with `@vercel/schedules`, after `vercel build` confirms the output path

### Manual test script

1. `npm run seed`, `npm run dev` (local only). Log in as `strong`, `new`, `thin` in turn. Confirm: new shows empty states; thin gets a "not enough data" card.
2. Log in as `strong`, record a persist decision, confirm a new experiment appears.
3. As `strong`, submit for Tier 2. As `staff`, `keshif`, and `reviewer` vote. Try voting as `conflictedReviewer` (must fail).
4. Before the decision, open the compare page as staff: no verdict. After the decision: verdict appears next to the human result.
5. As `strong`, try to open another team's URL: must redirect.

## D. Where things are

| Route | Role |
| --- | --- |
| `/login` | Password sign-in, and "Email me a sign-in link" (10 minute cooldown per email) |
| `/auth/confirm` | Verifies emailed links (invite and sign-in; links expire in 1 hour) |
| `/consent` | Founder consent screen |
| `/` | Founder home: advisor cards, decisions, and the "Tell us what happened" chat box (only when `INTAKE_CHAT_MODE` is on) |
| `/inbox` | Founder drafts inbox: confirm, edit or discard drafts; metric collisions side by side; recent intake runs. Founders of the team only |
| `/inbox/paste` | Paste notes or a transcript (up to 40,000 characters) to make drafts. Only when `INTAKE_CHAT_MODE` is on |
| `/log/*` | Founder logging: interviews, experiments, metrics, spend |
| `/gate` | Founder gate submission (max duration 300 s), "What SIC sees about your team", the Keshif booking link and "Ask SIC for a meeting" |
| `/prep` | Sprint prep |
| `/connections` | Founder connections: connect or disconnect Granola and GitHub (versioned consent each), status, and the sync logs |
| `/connections` | Founder connections: connect or disconnect Granola (versioned consent), status, and the Granola sync log; email forwarding (create, rotate or turn off the team's private address, shown once; Gmail forwarding-confirmation codes) |
| `/staff`, `/staff/invite` | Staff home ("Needs a meeting" list for staff and Keshif, then the cohort) and invites |
| `/staff/founder/[teamId]` | Staff view of one team |
| `/staff/review/[submissionId]` | Committee review and votes |
| `/staff/compare` | Human result next to the sealed shadow verdict |
| `/api/health` | Health check |
| `/api/cron/daily` | Syncs meeting signals (nudges) and sends the staff meeting digest (at most once per Pacific day), then daily advisors for every team, and retry of missing shadow verdicts. Needs `Authorization: Bearer $CRON_SECRET` |
| `/api/cron/intake` | Intake sweep, three times a day: re-lists each connected team's Granola folder from its cursor (backstop for missed webhooks) and prunes webhook ids older than 7 days; with `GITHUB_APP_MODE` on, also recomputes each connected team's last 8 weeks of GitHub counts. Needs `Authorization: Bearer $CRON_SECRET` (max duration 300 s) |
| `/api/github/callback` | GitHub App install callback: checks the signed state against the session, the founder's team, and GitHub's `/user/installations`, then links the installation and redirects to `/connections?github=<status>`. 404 when `GITHUB_APP_MODE` is off |
| `/api/webhooks/github` | GitHub App events (`X-Hub-Signature-256` with `GITHUB_APP_WEBHOOK_SECRET`, deduped on `X-GitHub-Delivery`): uninstall, repository changes, merged PRs, closed issues, production deployments. 404 when `GITHUB_APP_MODE` is off; 401 on a bad signature; recounts run after the 200 |
| `/api/cron/intake` | Intake sweep, three times a day: re-lists each connected team's Granola folder from its cursor (backstop for missed webhooks) and prunes webhook ids and Gmail forwarding confirmations older than 7 days. Needs `Authorization: Bearer $CRON_SECRET` (max duration 300 s) |
| `/api/webhooks/granola/[connectionId]` | Granola note events (Standard Webhooks signature, per-connection secret). 404 when `GRANOLA_MODE` is off or the connection is unknown; 401 on a bad signature; work runs after the 200 |
| `/api/webhooks/resend` | Resend `email.received` for team forwarding addresses (Svix signature, `RESEND_INBOUND_WEBHOOK_SECRET`). 404 when `INBOUND_EMAIL_MODE` is off; 401 on a bad signature; 200 for unknown addresses (dropped silently); work runs after the 200 |

## E. Bootstrap (once, Supabase SQL editor)

Nobody can invite anyone until a staff account exists, and nobody can vote until three committee seats exist. Run these once on the hosted project, in order. Emails are stored lowercase, and a unique index on `lower(profiles.email)` rejects duplicates.

1. Create the first staff user: Supabase dashboard, Authentication, Add user (tick "auto confirm"). Copy the new user's id, then run:

```sql
insert into profiles (id, role, name, email)
values ('<auth user id>', 'staff', '<name>', '<lowercase email>');
```

2. Sign in as that staff user and invite the Keshif partner, the reviewers and the founders through `/staff/invite`.
3. Seat the committee: the Keshif partner, the SIC lead and the rotating member (the database allows at most 3 seats):

```sql
insert into committee_members (user_id) values
  ('<keshif partner profile id>'),
  ('<SIC lead profile id>'),
  ('<rotating member profile id>');
```

4. Record each declared conflict (a reviewer who must not see or vote on a team):

```sql
insert into conflicts (reviewer_id, team_id) values ('<reviewer profile id>', '<team id>');
```

5. Check the committee. This must return `seats = 3`, `keshif_seats = 1` and `ok = true`. If it does not, money gates can only end in "sprint again" or never finish:

```sql
select count(*) as seats,
       count(*) filter (where p.role = 'keshif') as keshif_seats,
       (count(*) = 3 and count(*) filter (where p.role = 'keshif') = 1) as ok
from committee_members m
join profiles p on p.id = m.user_id;
```

