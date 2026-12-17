# Launch checklist

Everything here is run by a person. Nothing in the repo deploys itself.

## A. Deploy steps

- [ ] Create the Supabase project (Free until Jan 25). Note the project ref, URL, anon key and service-role key.
- [ ] `npx supabase link --project-ref <ref>`
- [ ] `npx supabase db push` (applies migrations 0001 to 0012).
- [ ] Disable public signups on the hosted project: `npx supabase config push`, or dashboard, Authentication, turn off "Allow new users to sign up". Confirm it: an anon `signUp` call against the hosted project must fail.
- [ ] Create the Vercel project from the GitHub repo (Hobby plan).
- [ ] Set every env var from `.env.example` in Vercel (never in git):
  - [ ] `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
  - [ ] `ANTHROPIC_API_KEY`
  - [ ] `LLM_MODE=real`
  - [ ] `EMAIL_MODE=real` (deployed sites refuse to send anything else)
  - [ ] `RESEND_API_KEY`
  - [ ] `EMAIL_FROM` on a Resend-verified domain (add the DNS records Resend lists on the sending domain first)
  - [ ] `SITE_URL` = the production URL, no trailing slash
  - [ ] `CRON_SECRET` = random, at least 16 characters
  - [ ] Do not set `SEED_PASSWORD` in production
- [ ] Deploy to production.
- [ ] Vercel schedules: confirm `daily-advisors` (06:00 America/Los_Angeles, `GET /api/cron/daily`) is active in production, then run it once from the dashboard. Expect JSON `{ teams, failed, shadows }`.
- [ ] Never run `npm run seed` against production.

## B. Before real founders (launch gates)

- [ ] Supabase upgraded to Pro with backups on
- [ ] Anthropic monthly spend limit set
- [ ] `DAILY_RUN_CAP_PER_TEAM` in place
- [ ] Invite list matches the admitted founders
- [ ] Consent screen live
- [ ] Legal review of consent text and AI provider data terms signed off
- [ ] Permission tests green in CI on `main`
- [ ] Seeded fake data removed from production
- [ ] Vercel Hobby commercial-use terms read and accepted (or Pro purchased)

## C. Before real founders log in

- [ ] James approves the DRAFT shadow rubric (`src/lib/agents/rubric.ts`)
- [ ] Decide whether to debounce advisor runs: each logged row triggers a batch, and a busy founder can hit the 8 per day cap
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
| `/` | Founder home: advisor cards, decisions |
| `/log/*` | Founder logging: interviews, experiments, metrics, spend |
| `/gate` | Founder gate submission (max duration 300 s) |
| `/prep` | Sprint prep |
| `/staff`, `/staff/invite` | Staff home and invites |
| `/staff/founder/[teamId]` | Staff view of one team |
| `/staff/review/[submissionId]` | Committee review and votes |
| `/staff/compare` | Human result next to the sealed shadow verdict |
| `/api/health` | Health check |
| `/api/cron/daily` | Daily advisors for every team, and retry of missing shadow verdicts. Needs `Authorization: Bearer $CRON_SECRET` |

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

