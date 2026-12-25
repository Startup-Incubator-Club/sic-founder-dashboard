# Known risks: evidence intake

Evidence intake (PRs #2 to #7) was merged into `main` on 2026-12-24 **without a human code review**, at James's call. CI (lint, typecheck, tests) passed on every PR. Since the no-server-AI change (design doc `docs/superpowers/specs/2026-12-24-no-server-ai-design.md`, migration 0018), only the GitHub App is left: AI intake, Granola and email forwarding were removed. It is off by default, so none of this is live until someone switches it on.

**Before switching GitHub on in production, review the items below and answer the GitHub questions in `docs/superpowers/specs/2026-12-20-evidence-intake-design.md` ("Open questions for James": 1, 8 and 19).**

## What could go wrong

1. **Three code paths skip the database's access rules.** The GitHub install callback, webhook and sync use `adminClient()`, which bypasses row-level security; they're listed in AGENTS.md rule 1 as "pending James". A bug in one of them could read or write any team's data. Review these first.
2. **One webhook is open to the internet:** `/api/webhooks/github`. It has no user session, so it's only as safe as its signature and replay checks. With its secret unset, it answers 401 to everything.
3. **The GitHub App** is read-only and never reads code, but who owns the App and its private key isn't decided yet (question 8).
4. **A background job** (`/api/cron/intake`, three times a day) is protected by `CRON_SECRET`, like the daily one.
5. **Consent texts are drafts** and haven't had a legal review (question 5).

## Older issues the review turned up

- Consent is checked only in the gated layout, so the older server actions don't re-check it (question 20).
- The repo is public, so the GitHub App's settings and webhook paths will be visible (question 19).
- Struck by 0018: Granola keys, email forwarding, outside text reaching the AI, AI costs, and advisor cards seen by the committee before a decision (question 17). None of these exist any more.
