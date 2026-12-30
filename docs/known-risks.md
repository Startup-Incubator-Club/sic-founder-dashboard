# Known risks: evidence intake

Evidence intake (PRs #2 to #7) was merged into `main` on 2026-12-24 **without a human code review**, at James's call. CI (lint, typecheck, tests) passed on every PR. Since the no-server-AI change (design doc `docs/superpowers/specs/2026-12-24-no-server-ai-design.md`, migration 0018), only the GitHub App is left: AI intake, Granola and email forwarding were removed. It is off by default, so none of this is live until someone switches it on.

**Before switching GitHub on in production, review the items below and answer the GitHub questions in `docs/superpowers/specs/2026-12-20-evidence-intake-design.md` ("Open questions for James": 1, 8 and 19).**

## What could go wrong

1. **Three code paths skip the database's access rules.** The GitHub install callback, webhook and sync use `adminClient()`, which bypasses row-level security; they're listed in AGENTS.md rule 1 as "pending James". A bug in one of them could read or write any team's data. Review these first.
2. **One webhook is open to the internet:** `/api/webhooks/github`. It has no user session, so it's only as safe as its signature and replay checks. With its secret unset, it answers 401 to everything.
3. **The GitHub App** is read-only and never reads code, but who owns the App and its private key isn't decided yet (question 8).
4. **A background job** (`/api/cron/intake`, three times a day) is protected by `CRON_SECRET`, like the daily one.
5. **Consent texts are drafts** and haven't had a legal review (question 5).

## The AI connector (no human review yet)

The connector (`/api/mcp`, `src/lib/mcp/`, `/oauth/consent`) and migration 0019 (input checks, OAuth guard, call counter) are new code. A fresh automated review reads the branch before the PR; a human review is still worth having before founders connect.

6. **A connector token is a founder's full powers.** It can read, change and delete the team's data, submit for a gate and ask for a meeting. Anyone holding it plus the anon key can also call Supabase's REST API directly, so every form check also lives in the database (0019). A new founder-writable column needs its check added there too.
7. **Text the founder's AI reads can steer it** (interview notes today, transcripts once recordings land). Damage stays inside that founder's team, and checking it is up to the founder (James, 2026-12-24).
8. **Staff connector tokens** are refused by restrictive policies on every table and by a guard in each function granted to clients. A new table or function needs the same treatment; `tests/db/oauth-guard.test.ts` checks the existing ones.
9. **Supabase's OAuth server is a beta.** Locally, its sign-in metadata answers only at `/auth/v1/.well-known/...`, not at the standard `/.well-known/oauth-authorization-server/auth/v1`; MCP clients fall back to the first. Check the hosted project during setup.

## Recordings (no human review yet)

The recorder, the team keys and the audio cleanup are new code (design doc 2026-12-24, part 4). Check these before setting `TRANSCRIBE_MODE=real`.

10. **Two more paths use `adminClient()`:** the team Deepgram key (`src/lib/transcribe/keys.ts`) and `deleteStaleAudio` in the daily cron. A bug in the key path could hand one team's key to another; `tests/transcribe/keys.test.ts` checks the founder-of-this-team guard.
11. **Audio and transcripts are other people's speech.** The consent tick is the only proof everyone agreed to be recorded, and California needs everyone's consent. Audio lives in a private bucket under the team's folder, is deleted once transcribed, and the daily cron deletes any audio file older than 24 hours, so audio lives about 48 hours at most. Storage checks a signed upload link when it is made, not when it is used, so for its 2 hours the link can put a file back after transcription; the cron removes it. If the cron stops, audio stays until it runs again.
12. **Deepgram sees the audio** under the team's own account, and may use it to improve its models unless the team opts out (pending James; see the launch checklist).
13. **The phone recorder is new.** Phones stop recording when the screen locks or the browser goes to the background; the recorder keeps what it has, also in the browser's own storage (IndexedDB), so leaving the page or the phone dropping the tab offers the recording again on `/record`. A founder who walks away mid-interview still gets a short recording. The browser storage code is not covered by unit tests (no IndexedDB in the test browser); it needs the real-phone test on iOS Safari and Android Chrome.
14. **Anyone can register an app for the AI connector** (dynamic client registration is open), under any name. The consent page shows where approving sends the founder and warns when it is not claude.ai or their own computer, and no page can be framed by another site. A founder who approves a phishing link anyway gives that app their full powers until they revoke it at `/connections`.

## Older issues the review turned up

- Consent is checked only in the gated layout, so the older server actions don't re-check it (question 20).
- The repo is public, so the GitHub App's settings and webhook paths will be visible (question 19).
- Struck by 0018: Granola keys, email forwarding, outside text reaching the AI, AI costs, and advisor cards seen by the committee before a decision (question 17). None of these exist any more.

## Sentry (no human review yet)

Sentry (sentry.io, US region) receives errors, warnings, performance traces and, for visits that hit an error, a masked replay. Check these before real founders log in.

15. **Sentry is another company that sees something of founders' visits.** Text, inputs and images are masked, and bodies, cookies, headers, query strings and IP addresses are not collected. Page addresses, clicks and layout are sent, and Sentry works out a rough location (city) from the connection. The consent text doesn't mention Sentry yet (pending James).
16. **Scrubbing is pattern matching.** `src/lib/sentry/scrub.ts` removes emails, query strings, tokens and GitHub repo names. A database error that quotes what someone typed (for example `invalid input syntax for type numeric: "..."`) would still get through.
