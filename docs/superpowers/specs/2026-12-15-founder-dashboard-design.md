# SIC x Keshif Founder Dashboard: v1 Design
> Superseded in part by `docs/superpowers/specs/2026-12-24-no-server-ai-design.md` (no AI on the server).

Source of truth for requirements. The full, rendered version (with tables and cost math) is the "Founder Dashboard: v1 Requirements" artifact: https://claude.ai/artifact/53nJfFv43YmAWFuCkPM5ZR (owner: SIC). This file is the normative extract the build plan argues from. Where this file and the artifact disagree, ask the user.

Source program docs: "SIC x Keshif: Evidence-Based Pilot Program", "SIC x Keshif: Program Details", and the pilot pitch deck. Pilot: Jan 25 to Jun 11, 2027, 5 to 10 UCSD founders, 17 program weeks, five tiers, checks $5K to $35K released only at gates.

## Intent

One web app. Founders log interviews, experiments, and numbers, see them as charts, get data-backed advice from AI advisor agents, and record a persist/pivot/stop decision that starts their next experiment. SIC and Keshif see everything founders log, so they can coach and run gate reviews on evidence. Doing the weekly routine produces the gate evidence; there is no separate paperwork.

## Goals

- One-screen snapshot of a founder's state, in charts, not raw tables.
- Advice that cites the founder's own rows and says "not enough data" when true.
- Gate checklist showing exactly what is missing for the next tier.
- Measure whether a sealed shadow agent verdict matches the human gate decision.

## Non-goals (v1)

- Live integrations (build the adapter layer only; manual entry plus CSV upload ship).
- Application triage and sourcing enrichment agents, ops diagnostic, curriculum synthesis.
- Payments, LLC paperwork, grant disbursement, native mobile app.

## Anti-goals

- Agents influence human gate decisions before the decision is logged.
- Founders feel surveilled and stop logging; failed experiments must be as easy to log as wins.
- The product tells founders what to do. The founder always makes the decision.

## Roles and visibility

| Role | Sees | Can do |
|---|---|---|
| founder | only own team's data, own advisor cards, anonymized cohort benchmarks | log data, record decisions, submit for a gate, omit data |
| staff (SIC) | everything about every founder, incl. advisor cards | coach, comment, schedule gates, vote if on committee |
| keshif | same as staff | vote (required on money gates), comment |
| reviewer (rotating committee member) | only founders they are not conflicted with | vote |

Founders never see other founders' data. Omitting data is allowed; gates need their evidence, so omissions appear as "missing" on the checklist. Staff reads of a founder's data are audit-logged and visible to that founder.

## Gates

| Tier | Auto-checked | Human judges |
|---|---|---|
| 2 First execution | >= 10 interviews with raw notes; >= 2 complete experiment-log entries (hypothesis, experiment, data, decision); LLC marked formed | honest questions, did the founder listen |
| 3 Customer loop | metrics present for all four funnel stages: acquisition, onboarding, use, repeat/referral | straight reporting, delivers what they promise |
| 4 Data judgment | a persist/pivot/stop decision exists and links to supporting data | decision quality, use of Tier 3 feedback |
| 5 Showcase | showcase notes attached | diagnostic only |

- Gate days: 2027-03-04 (Tier 2), 2027-04-15 (Tier 3 review), 2027-05-27 (Tier 4); early review on request when checklist complete.
- Committee: Keshif partner, SIC lead, one rotating member. Two of three votes pass. Money gates (Tier 2: +$10K, Tier 4: +$20K) also require the Keshif partner's vote. A tie or thin evidence gives `sprint_again`, never a rejection.
- Every vote stores reasons. Votes and decisions are append-only. A gate submission freezes a snapshot of the evidence.
- Conflicted reviewers cannot see or cast a vote for that founder.
- At every gate the review screen shows the four standing questions: after you deliver, who still does the work; paying for access or a finished result; would they get value if they never logged in; who is accountable when the result is wrong. It also shows spend versus what the spend bought.

## Agents (v1)

Advisor agents (founder-facing, model `claude-sonnet-5-5`): data quality, experiment coach, decision advisor, gate readiness. Each output card has: claim, cited rows (table + id), confidence, reasoning. A card citing a row that does not exist or belongs to another founder is discarded. No invented numbers. The decision advisor lays out what the data supports; it never decides. Each recorded decision stores `advice_followed`: followed, partly, ignored, or none_shown.

Sealed shadow verdict (`claude-opus-5-5`): at each gate submission, an independent agent scores only the frozen evidence against the written rubric. It never sees advisor output or committee discussion. The verdict is unreadable by every role, including SIC and Keshif, until the committee decision is logged. Enforced in the database, not the UI. After the decision, a comparison screen shows agreement.

Light drafting (sprint circle prep) uses `claude-haiku-5-5`.

Limits: per-founder cap of 8 advisor runs per day; advisors run when new data is logged and on a daily sweep.

## Data model (core)

profiles(role, name, email); teams; team_members; conflicts(reviewer_id, team_id); interviews; experiments; metric_points(source: typed | csv | integration:name); decisions(advice_followed); advisor_cards; gate_submissions(frozen snapshot); gate_votes (append-only); gate_decisions; shadow_verdicts(sealed until a gate_decision exists for its submission); spend_entries; audit_log.

## Ingestion

All metrics enter through one interface: `fetch(team, period) -> MetricPoint[]`. v1 ships manual form and CSV upload with column mapping. Charts and agents read only `metric_points` and know the source only through the tag.

## Benchmarks

Anonymized cohort medians and ranges (interview pace, experiments per month, funnel conversion, spend per experiment) beside the founder's own number. Hidden unless the cohort has at least 4 founders. Never show one founder's value; never show min/max when n is small. No leaderboard.

## Non-functional

- Founder isolation, the verdict seal, and append-only votes are enforced by Postgres row-level security and tests, not by UI hiding.
- Invite-only sign-in. Consent screen states that SIC and Keshif see everything and that omitting data affects gates.
- Home screen loads in under 2 seconds; advisor cards are generated in the background, never blocking page load.
- Works in a phone browser.
- The product stores no tax or immigration data.

## Decisions already made with the user

- Hosted web app, not a local app. Founders do not need their own Claude plan; all AI runs use the program's API account.
- Stack: Next.js (App Router) + TypeScript, Supabase (Postgres, Auth, RLS), Vercel (Hobby unless its terms block it), Resend for email, Anthropic API.
- Build and test on Supabase Free with fake data. Upgrade to Pro on Jan 25 when real data goes in.
- A Google Sheet is not the database. All data access goes through one data-access layer so the store can change.
- Cash budget about $250 to $770 for the pilot, plus legal review if not volunteered.
- Repo: https://github.com/Startup-Incubator-Club/sic-founder-dashboard (private). Commit once per task.
