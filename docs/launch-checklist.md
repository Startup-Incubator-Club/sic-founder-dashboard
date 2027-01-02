# Launch checklist

Everything here is run by a person. Nothing in the repo deploys itself.

## A. Deploy steps

- [ ] Create the Supabase project on the Free plan. It stays on Free: nightly backups replace Pro (`docs/backup-restore.md`). Note the project ref, URL, anon key and service-role key.
- [ ] `npx supabase link --project-ref <ref>`
- [ ] `npx supabase db push` (applies migrations 0001 to 0022; this CLI version needs `--remote`, or it targets local Supabase).
- [ ] Supabase region: the live project is in us-east-1. If it is ever recreated, any region works as long as Vercel's functions run next to it (below).
- [ ] Disable public signups on the hosted project with the dashboard toggle only: Authentication, Sign In / Providers, turn off "Allow new users to sign up". Do not run `supabase config push`: it would push the local auth config (`site_url` 127.0.0.1, password length, rate limits) to the hosted project.
- [ ] Verify signups are closed: an anon `signUp` call against the hosted project must fail.
- [ ] Set the hosted minimum password length to 12 (same page, Email). The dashboard already asks for 12; this covers calls straight to Supabase.
- [ ] Verify hosted Auth email OTP expiry is 3600 seconds (Authentication, Sign In / Providers, Email). The emails promise "1 hour".
- [ ] Create the Vercel project from the GitHub repo (Hobby plan).
- [ ] Set the Vercel project's Node.js version to 24.x (Project Settings, Build and Deployment). `package.json` also pins `engines.node` to 24.x.
- [ ] Keep the Vercel function region on `iad1` (the default), next to Supabase in us-east-1: Project Settings, Functions, Region. Every page makes several Supabase calls, so moving only one of the two would slow every page down.
- [ ] Set every env var from `.env.example` in Vercel (never in git). Scope: set every secret and mode variable for **Production only**. Preview deployments get none of `EMAIL_MODE`, `CRON_SECRET`, `SITE_URL` or the keys, so a preview fails loudly instead of emailing links that point at the production host:
  - [ ] `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
  - [ ] `EMAIL_MODE=real` (deployed sites refuse to send anything else)
  - [ ] `RESEND_API_KEY`
  - [ ] `EMAIL_FROM` on a Resend-verified domain (add the DNS records Resend lists on the sending domain first)
  - [ ] `SITE_URL` = the production URL, no trailing slash
  - [ ] `CRON_SECRET` = random, at least 16 characters
  - [ ] `KESHIF_BOOKING_URL` = the Keshif partner's https Calendly or Cal.com link (optional: unset hides the booking link on `/gate`)
  - [ ] `KESHIF_BOOKING_RELEASE` = `auto` (default) or `staff` (pending James, open question S2)
  - [ ] `GITHUB_APP_MODE` = unset (off) until James answers design doc Q1 (permissions) and Q8 (who owns the App and its key); then `real` with the GitHub App settings below. Never `fake` on Vercel (it throws)
  - [ ] `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET`, `GITHUB_APP_STATE_SECRET` (32+ random characters), **Production only**, only when GitHub is switched on
  - [ ] `SECRETS_ENCRYPTION_KEY` = 32 random bytes, base64 (`openssl rand -base64 32`), **Production only**. Keep a copy in the password manager: without it, every team's saved Deepgram key is unreadable and has to be pasted again
  - [ ] `TRANSCRIBE_MODE=real` once the recording test below passes (unset hides the Record button). Never `fake` on Vercel (it throws)
  - [ ] `SENTRY_AUTH_TOKEN` = an organization token from sentry.io (Settings, Organization Tokens), **Production only**. Only the build uses it, to upload source maps. Without it errors still arrive, but their stack traces are minified
  - [ ] Do not set `SEED_PASSWORD` or `SENTRY_LOCAL` in production
- [ ] Deploy to production.
- [ ] Vercel schedules: confirm `daily-signals` (06:00 America/Los_Angeles, `GET /api/cron/daily`) is active in production, then run it once from the dashboard. It runs at about 06:00 to 06:15 Pacific: Hobby schedules can start up to 15 minutes late. Expect JSON `{ signals, digest, audio }` (`audio` is how many stale recordings had their audio deleted).
- [ ] Vercel schedules: confirm `intake-sweep` (07:00, 13:00 and 19:00 America/Los_Angeles, `GET /api/cron/intake`) is active. With `GITHUB_APP_MODE` off it only prunes old webhook ids and answers `{}`. Together with `daily-signals` that is about 124 scheduled runs a month, far under Hobby's 5,000.
- [ ] Sentry: after the first deploy, check that https://startup-incubator-club.sentry.io shows a trace with environment `production`, and after the first 06:00 run that the `daily-signals` monitor checked in.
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

### AI connector setup (design doc 2026-12-24, part 3)

Supabase's OAuth 2.1 server is in public beta (free during the beta). If it changes or starts charging, only the connector stops; the dashboard keeps working.

- [ ] Hosted project, Authentication, OAuth Server: turn on the OAuth 2.1 server and dynamic client registration, and set the authorization path to `/oauth/consent`. Use the dashboard, not `supabase config push`.
- [ ] Authentication, URL Configuration: set the Site URL to `$SITE_URL`. The consent page is `$SITE_URL/oauth/consent`.
- [ ] `SITE_URL` is set in Vercel Production (the connector URL and its metadata are built from it).
- [ ] `GET $SITE_URL/.well-known/oauth-protected-resource` answers with `resource` `$SITE_URL/api/mcp` and `authorization_servers` `["https://<ref>.supabase.co/auth/v1"]`.
- [ ] Test with a test founder account: add `$SITE_URL/api/mcp` as a custom connector in claude.ai, sign in, approve, and ask for the team overview. Then press Revoke at `/connections` and confirm the next call is refused. Repeat once with a staff account: every tool call must answer "The AI connector is for founders. Staff use the dashboard."

### Recording setup (design doc 2026-12-24, part 4)

- [ ] Every team has its own Deepgram account (free credit) and one founder has saved its key at `/connections`, Transcription. SIC never holds the teams' Deepgram logins.
- [ ] Real-phone recording test on iOS Safari and on Android Chrome, with a test founder: record a minute at `/record`, tick the consent box, save, and see the transcript appear. Also lock the screen mid-recording and confirm what was recorded before the lock is kept and can be saved; and leave `/record` mid-recording through the nav, come back, and confirm the unsaved recording is offered.
- [ ] Confirm the audio is gone after the transcript is saved: Supabase dashboard, Storage, `recordings` bucket, the team's folder is empty.
- [ ] Decide on Deepgram's Model Improvement Program (James): the hub does not send `mip_opt_out=true`, because Deepgram says opting out can change pricing. The Transcription section tells founders this.

## B. Before real founders (launch gates)

- [ ] Nightly backup green for 7 days and one restore tested (`docs/backup-restore.md`)
- [ ] Invite list matches the admitted founders
- [ ] Consent screen live
- [ ] Legal review of consent text signed off
- [ ] Permission tests green in CI on `main`
- [ ] Seeded fake data removed from production
- [ ] Vercel Hobby commercial-use terms read and accepted (or Pro purchased)

## C. Before real founders log in

- [ ] Real-phone check at 390 px: founder pages, login, consent, `/prep` and `/record`
- [ ] Run the manual test script below
- [ ] Optional: switch the schedule to a private function target with `@vercel/schedules`, after `vercel build` confirms the output path

### Manual test script

1. `npm run seed`, `npm run dev` (local only). Log in as `strong`, `new`, `thin` in turn. Confirm: new shows empty states; `/prep` says "Not logged yet" where nothing is logged.
2. Log in as `strong`, record a persist decision, confirm a new experiment appears.
3. As `strong`, submit for Tier 2. As `staff`, `keshif`, and `reviewer` vote. Try voting as `conflictedReviewer` (must fail).
4. As `strong`, try to open another team's URL: must redirect.

## D. Where things are

| Route | Role |
| --- | --- |
| `/login` | Email and password, and "Email me a link" (10 minute cooldown per email) |
| `/password` | Choose, set or change your password. Emailed links land here |
| `/auth/confirm` | Verifies emailed links (invite and sign-in; links expire in 1 hour) |
| `/consent` | Founder consent screen |
| `/` | Founder home: decisions, signals and GitHub counts (while connected) |
| `/log/*` | Founder logging: interviews, experiments, metrics, spend |
| `/gate` | Founder gate submission (max duration 300 s), "What SIC sees about your team", the Keshif booking link and "Ask SIC for a meeting" |
| `/prep` | Sprint prep: what you thought, ran, learned and decided, pulled from your latest experiment and decision (no model call) |
| `/connections` | Founder connections: "Connect your AI" (connector URL, setup steps, connected apps with Revoke), Transcription (save, replace or remove the team's Deepgram key; never shown back), and connect or disconnect GitHub (versioned consent), status and the sync log |
| `/record` | Founder recordings: record in the browser (consent tick, 60 minutes at most), Retry, rename by clicking the title, delete. The Record button shows only with `TRANSCRIBE_MODE` on and a team Deepgram key (max duration 300 s) |
| `/record/[id]` | One recording's whole transcript, at its own link: founders on the team only. Copy the transcript or the link (a connected AI can take the link), start or link an interview, rename, delete, Retry (max duration 300 s) |
| `/oauth/consent` | Where Supabase Auth's OAuth server sends a founder whose AI app asked to connect: Approve or Deny. Founders who accepted `/consent` only; staff see "The AI connector is for founders" |
| `/staff`, `/staff/invite` | Staff home ("Needs a meeting" list for staff and Keshif, then the cohort) and invites |
| `/staff/founder/[teamId]` | Staff view of one team |
| `/staff/review/[submissionId]` | Committee review and votes |
| `/api/health` | Health check |
| `/api/mcp` | The AI connector (MCP over Streamable HTTP). Needs a founder's Supabase OAuth access token; acts as that founder through row-level security; 60 calls a minute per user; 401 with `WWW-Authenticate` otherwise |
| `/.well-known/oauth-protected-resource` | Connector metadata (RFC 9728): names Supabase Auth as the sign-in server |
| `/api/cron/daily` | Syncs meeting signals (nudges), sends the staff meeting digest (at most once per Pacific day) and deletes recording audio older than 24 hours. Needs `Authorization: Bearer $CRON_SECRET` |
| `/api/cron/intake` | GitHub sweep, three times a day: prunes webhook ids older than 7 days; with `GITHUB_APP_MODE` on, recomputes each connected team's last 8 weeks of GitHub counts. Needs `Authorization: Bearer $CRON_SECRET` (max duration 300 s) |
| `/api/github/callback` | GitHub App install callback: checks the signed state against the session, the founder's team, and GitHub's `/user/installations`, then links the installation and redirects to `/connections?github=<status>`. 404 when `GITHUB_APP_MODE` is off |
| `/api/webhooks/github` | GitHub App events (`X-Hub-Signature-256` with `GITHUB_APP_WEBHOOK_SECRET`, deduped on `X-GitHub-Delivery`): uninstall, repository changes, merged PRs, closed issues, production deployments. 404 when `GITHUB_APP_MODE` is off; 401 on a bad signature; recounts run after the 200 |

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

