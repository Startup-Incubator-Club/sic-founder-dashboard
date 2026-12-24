# Known risks: evidence intake

Evidence intake (PRs #2 to #7) was merged into `main` on 2026-12-24 **without a human code review**, at James's call. CI (lint, typecheck, tests) passed on every PR. Every new source is off by default, so none of this is live until someone switches it on.

**Before switching any intake source on in production, review the items below and answer the open questions in `docs/superpowers/specs/2026-12-20-evidence-intake-design.md` ("Open questions for James", 1 to 23).**

## What could go wrong

1. **Ten new code paths skip the database's access rules.** They use `adminClient()`, which bypasses row-level security, and they're listed under "New adminClient() paths" in the design doc and in AGENTS.md rule 1 as "pending James". A bug in one of them could read or write any team's data. Review these first.
2. **Three webhooks are open to the internet:** `/api/webhooks/granola/[connectionId]`, `/api/webhooks/github` and `/api/webhooks/resend`. They have no user session, so they're only as safe as their signature and replay checks. With its secret unset, a webhook answers 401 to everything.
3. **Founders' Granola keys are stored in the database,** encrypted with `INTAKE_ENCRYPTION_KEY`. Anyone with that key and database access can read them, and losing the key breaks every connection. Who holds it isn't decided yet (question 8).
4. **Email forwarding can block sign-in.** Resend counts incoming mail against the same 100-a-day limit as sign-in links, and our caps can't stop that. Keep `INBOUND_EMAIL_MODE` off until inbound runs on a separate Resend account (question 12). Also, the Gmail forwarding confirmation accepts DKIM *or* DMARC, so it can be forged; the recommended fix is DMARC only, a one-line change (question 23).
5. **Outside text goes to the AI.** Granola notes, forwarded emails and pasted text could contain instructions aimed at the model. That text is wrapped as untrusted, and nothing becomes evidence until the founder confirms it, but a draft can still be misleading.
6. **AI costs.** The intake models (Haiku to sort, Sonnet to extract) still need James's approval (question 11). The expected cost is about $27 for the pilot, with a worst case of about $148 under the caps. Real calls also need `LLM_MODE=real`. The Anthropic Console monthly spend limit is the final backstop.
7. **The GitHub App** is read-only and never reads code, but who owns the App and its private key isn't decided yet (question 8).
8. **A new background job** (`/api/cron/intake`, three times a day) is protected by `CRON_SECRET`, like the daily one.
9. **Consent texts are drafts** and haven't had a legal review (question 5).

## Older issues the review turned up

- On `/staff/founder/[teamId]`, committee members can see advisor cards while a gate submission is still undecided. That conflicts with security rule 8 (question 17).
- Consent is checked only in the gated layout, so the older server actions don't re-check it (question 20).
- The repo is public, so the GitHub App's settings and webhook paths will be visible (question 19).
