# No AI on the server: design

Status: draft for James, 2026-12-24. Supersedes the AI parts of `2026-12-15-founder-dashboard-design.md` (advisor agents, the sealed shadow verdict, sprint-prep drafting) and all of `2026-12-20-evidence-intake-design.md` except the GitHub weekly counts.

## Intent

The dashboard stops running language models on the server. The server holds founders' data and turns it into charts, checklists and signals with ordinary code. Any AI analysis happens on the founder's side, with their own AI tool and their own plan, at their own discretion. SIC and Keshif see what founders log and the decisions they record, as before; they don't know or care whether a founder used AI. Staff only look and decide at gates; they add no data.

Why (James, 2026-12-24):

- No club Anthropic API key and no model bill. Founders who want AI already pay for it.
- Advice stays the founder's business. The club tracks evidence and decisions, not how the founder reached them.
- The whole stack should run on free tiers.

Three things are added so founders lose nothing that matters:

1. **Phone recording.** A founder records a conversation in the browser. Deepgram, on the team's own Deepgram account, turns it into a transcript that waits in the team's recordings. Only the team's founders can read it. Transcription is not advice, so it is the one third-party model call the server still makes, and it runs on the team's key.
2. **An AI connector.** Founders connect claude.ai, the Claude apps, Claude Code or any other MCP client to their own team's data, signed in with their dashboard login. Their AI can read that data and write to it, the way claude.ai can read and edit someone's Google Docs. The model runs on the founder's plan; our server only answers data requests and stores what comes back.
3. **Nightly backups without Supabase Pro.** A scheduled job copies the database, encrypts it and keeps 30 days of copies.

## Goals

- Zero model calls from our server other than Deepgram transcription on the team's own key.
- A founder can record a conversation on a phone and find the transcript waiting in their account, without typing anything.
- A founder can have their own AI read and update their own team's data, and only their own team's data, without exporting anything by hand.
- Findings and decisions get into the dashboard however the founder likes: typed in the dashboard, or written by their AI through the connector.
- The whole thing runs on free plans: Vercel Hobby, Supabase Free, Resend Free, GitHub Actions, and Deepgram credits through the hub, one key per team.
- Losing the hosted database costs at most one day of data.

## Non-goals

- AI acting as staff, or touching what only staff and the committee control (votes, gate decisions, tiers, invites, conflicts). The connector acts only as a founder, and the founder accepts the consent screen in the dashboard, not through their AI.
- Staff or Keshif using the connector. Staff use the dashboard, where their reads are audited.
- A desktop or native app, local-first storage, or sync between devices. Everything lives in the cloud; founders reach it through the connector.
- A data export button. The connector covers it. It can be added later if a founder needs a file.
- The visual redesign ("more modern dashboard look"). It is a separate design, written after this one is approved.
- Replacing the shadow verdict. The goal "measure whether a sealed shadow verdict matches the human gate decision" is dropped. If SIC wants it later, someone at SIC runs it on their own machine against the frozen gate snapshot.
- Tracking whether a row was written by a person or by their AI. James doesn't care.

## Anti-goals

- The server quietly calls a model somewhere (a leftover import, a fallback, a "summary" feature). A test must fail if anything imports the Anthropic SDK.
- The connector uses the service role, or lets a founder read or write another team's rows.
- Staff can read transcripts, or transcripts end up in a gate snapshot.
- Audio of interviewees lingers in storage after it has been transcribed.
- Backups end up readable by anyone: in a public repo, in public workflow logs, or unencrypted anywhere.
- Founders feel surveilled and stop logging (from the v1 design, still true).

## Constraints

- Founders use phones (v1 design: "works in a phone browser"). Recording must work in iOS Safari and Android Chrome.
- Vercel functions accept request bodies up to 4.5 MB by default, so audio must not pass through a function. It goes from the browser straight to Supabase Storage on a signed upload URL (a plain `fetch` PUT; still no Supabase client in the browser, AGENTS.md rule 2).
- Supabase Free: 500 MB database, 1 GB storage, a per-file upload limit (check the current figure), projects pause after 7 days without activity. The daily cron already touches the database every day.
- A connector token is a full founder login. Anyone holding it and the project's anon key can call Supabase's REST API directly, skipping our form validation. Every integrity rule that matters must therefore live in the database (constraints, policies), not only in Zod.
- The dashboard repo is public. Anything secret (backups, their logs) lives elsewhere.
- California requires every party's consent to record a confidential conversation. The recorder asks for it every time.
- Existing migrations are never edited (AGENTS.md rule 5). Removal happens in a new migration.
- The repo's security rules in AGENTS.md still hold for everything that stays.

## Approaches

| Approach | Trade-off | Verdict |
| --- | --- | --- |
| **Local-first app.** Founders keep data on their device, a sync script backs it up. | Founders' own AI reads local files easily, but it needs a second app, a sync engine and conflict handling, and phones can't run Claude Code. Everything was going to the cloud anyway. | Dropped by James. |
| **Cloud store plus an export.** Keep the app; founders download a zip of their rows and point their AI at it. | Smallest build, but founders re-export every time they want fresh data, and nothing flows back. | Replaced by the connector. |
| **Cloud store plus a read-only connector.** | Always fresh, but the founder retypes whatever their AI concludes. | Superseded. |
| **Cloud store plus a read-and-write connector.** Founders connect their AI to their own data over MCP with OAuth; it can do anything the founder can do in the dashboard except consent. | Works like Google Docs in claude.ai, on the phone too. The token can write, so the database has to hold every input check, and a transcript could steer a founder's AI into wrong edits, deletes or an early submission inside that founder's own team. | **Picked** (James, 2026-12-24). |

## Design

### 1. Remove the server-side AI

**Goes:**

| Feature | Code | Tables and functions (dropped in `0018`) |
| --- | --- | --- |
| Advisor cards | `src/lib/agents/advisors/`, `runner.ts`, `src/components/home/AdvisorCards.tsx`, the `runAdvisors` calls in `log/form-actions.ts`, `decision-form-actions.ts` and `api/cron/daily` | `advisor_cards`, `agent_runs` |
| Shadow verdict | `shadow.ts`, `rubric.ts`, `comparison.ts`, `/staff/compare`, the `runShadow` calls in `gate/actions.ts` and `api/cron/daily` | `shadow_verdicts` |
| Sprint-prep drafting | `sprintPrep.ts`, the model call in `prep/actions.ts` | none |
| Evidence intake (chat box, paste-in, Granola, email forwarding, drafts inbox) | `ChatBox.tsx`, `chat-*.ts`, `TextIntakeForm.tsx`, `/inbox`, `/inbox/paste`, `src/lib/intake/` except `github/`, `secrets.ts` and what they need, `api/webhooks/granola`, `api/webhooks/resend`, the Granola and email parts of `/connections`, the Granola sweep in `api/cron/intake` | `intake_drafts`, `intake_connections`, `intake_secrets`, `intake_webhook_events`, `intake_items`, `inbound_addresses`, `inbound_confirmations`, and the functions that only serve them (`confirm_draft`, `intake_reserve`, `intake_finish_run`, `intake_store_item`, `intake_disconnect` and the rest) |
| The model client | `src/lib/agents/llm.ts`, `models.ts`, `prompt.ts`, the agent schemas and limits, `tests/agents/`, the `@anthropic-ai/sdk` dependency | none |

**Changes in what stays:**

- `/prep` keeps its four parts (what I thought, ran, learned, decided) but fills them with plain code from the latest rows: the latest experiment's hypothesis, test and result, and the latest decision, each linked to its row. Shown only, not saved, as today.
- The decision form drops the "did you follow the advice" question. `decisions.advice_followed` and its enum stay in the schema (no edits to old migrations); new rows leave it null. The staff review view stops showing it.
- Home loses the advisor-card area. Until the redesign, the space simply closes up.
- `/api/cron/daily` keeps the meeting-signal sync and the staff digest. It loses the advisor sweep and shadow retries. It also deletes leftover audio (section 2). It must still touch the database every day, which keeps the free project from pausing.
- Gate submission freezes the snapshot as before and no longer starts a shadow run.
- The founder consent screen's text changes: no AI advisors; recordings are transcribed by Deepgram on the team's own account; the connector lets the founder's chosen AI read, change and delete their team's data, submit for a gate and ask SIC for a meeting. Bump the consent version so every founder re-consents.
- `src/lib/intake/secrets.ts` (AES-256-GCM) stays for the founders' Deepgram keys; its key env var is renamed (section 5). The builder may move it out of `intake/`.
- GitHub weekly counts are plain arithmetic and stay, switched off as today. They log runs in `intake_runs`, so that table stays while GitHub does. If untangling GitHub from the removed intake modules costs more than about a day, remove GitHub too and say so in the PR.

### 2. Phone recording on the team's Deepgram account

**Setup, once per team.** Each team gets Deepgram credits through the hub and uses one Deepgram API key (James, 2026-12-24). On `/connections`, a "Transcription" section takes the key. Any founder on the team can save, replace or remove it; it is encrypted with `secrets.ts`, stored against the team, and never shown again. Every recording on the team uses it. The setup text tells founders how to turn off Deepgram's use of their audio for model improvement in their account, if Deepgram offers that (the builder checks how). The record button stays hidden until the team has a key. There is no club Deepgram key.

**What the founder sees**, on a new `/record` page linked from home:

```
[● Record]          → recording 12:41   [■ Stop]   (keep this screen open)
Everyone in this conversation agreed to be recorded?  [ ] Yes   [Save recording]
Transcribing… (about a minute)

Your recordings
  Dec 24, 2:10 pm · 32 min · Coffee with Priya   transcript ready   linked to an interview
  Dec 23, 9:00 am · 18 min                        transcript ready   [Start an interview from this]
  Dec 22, 4:30 pm · 41 min                        failed: Deepgram key rejected   [Retry]
```

**Flow:**

1. **Record** in the browser with `MediaRecorder` (iOS Safari gives `audio/mp4`, Chrome gives `audio/webm`; Deepgram takes both). Hold a screen wake lock while recording, because phones stop recording when the screen locks. Show elapsed time. Stop automatically at the length cap.
2. **Consent.** The founder must tick "Everyone in this conversation agreed to be recorded" before saving. Store the tick and its time with the recording.
3. **Upload.** A server action (session checked, team taken from the session) returns a signed upload URL into a private `recordings` bucket under the team's folder. The browser PUTs the file there directly.
4. **Transcribe.** A second server action decrypts the team's Deepgram key, makes a short-lived signed download URL, and sends it to Deepgram's pre-recorded API (URL source, `nova-3`, speaker labels, smart formatting). It waits for the result (function max duration 300 s), saves the transcript on the recording at once, and deletes the audio. If Deepgram fails (bad key, no credit, timeout), the recording shows the reason and a Retry while the audio is kept, up to 24 hours.
5. **It waits in the founder's account.** The founder can title a recording, read the transcript, link it to an existing interview, or start a new interview from it. Their AI reaches recordings through the connector (section 3), so "go through yesterday's recording and log the interview" works from claude.ai.
6. **Clean up.** The daily cron deletes any audio older than 24 hours. No audio is kept after a transcript is saved.

**Who can read transcripts: founders of the team only** (James, 2026-12-24). Recordings live in their own table with a team-members-only policy (not `can_see_team`), and `loadTeamData` does not read it, so transcripts never reach staff pages or the frozen gate snapshot. Staff see whatever the founder, or the founder's AI, writes into interview notes and quotes. The Tier 2 checklist item "Interviews with raw notes" (`src/lib/gates/checklist.ts`) is unchanged.

**Switches and limits:**

- `TRANSCRIBE_MODE`: off (default), `fake` (local and tests: returns a canned transcript, makes no network call, throws on Vercel), `real` (uses the team's stored key). Same pattern as the other mode switches.
- Length cap per recording: 60 minutes, or less if Supabase Free's per-file limit requires it at the chosen bitrate.
- No club daily caps: teams spend their own credits.
- Desktop browsers use the same page.

**New in `0018`:** the recordings table (team members only), the recordings bucket and its policies, and storage for teams' encrypted Deepgram keys (no client policies or grants, read only by the transcribe action through the service role after the session check: a new `adminClient()` path, listed in AGENTS.md). RLS on every new table, `revoke all ... from anon`, RLS tests in `tests/db/` (AGENTS.md rule 4).

### 3. AI connector (MCP): everything a founder can do

**Endpoint.** `/api/mcp` on the existing Next.js app, MCP over Streamable HTTP. The MCP library is the builder's call (the official TypeScript SDK, or Vercel's `mcp-handler`).

**Sign-in.** Supabase Auth's OAuth 2.1 server, which follows the MCP authorization spec, with dynamic client registration on so claude.ai, Claude Code and other MCP clients can register themselves. It has been in public beta since November 2025 and is free on all plans during the beta. The founder clicks Connect in their AI tool, lands on an authorize page in our app (`/oauth/consent`), signs in with their usual dashboard login and approves. Access tokens are Supabase JWTs.

**Data access.** The MCP handler builds a `Ctx` from the caller's token, with a user-scoped Supabase client, so row-level security decides what it can read and write, exactly as on the founder pages. The MCP handler itself never uses `adminClient()`. Tools call the same modules as the dashboard with that `Ctx`; the ones that already use the service role after their own checks (gate submission in `src/lib/gates/submit.ts`) keep doing so unchanged. Only founders may connect: a staff, Keshif or reviewer token gets an error telling them to use the dashboard.

**Tools, all scoped to the caller's team by RLS:**

| Read | Write | Delete | Act |
| --- | --- | --- | --- |
| `get_overview`: team, tier, gate checklist status, latest submission, row counts, last activity | `create_interview` (optionally from a recording), `update_interview` | `delete_interview` | `submit_for_gate` |
| `list_interviews`, `get_interview` | `create_experiment`, `update_experiment` (test, result, status) | `delete_experiment` | `request_meeting` ("Ask SIC for a meeting") |
| `list_experiments` | `add_metric_points` | `delete_metric_point` | |
| `list_metrics` | `record_decision` | `delete_decision` | |
| `list_decisions` | `add_spend_entry` | `delete_spend_entry` | |
| `list_spend` | `update_recording` (title, link to an interview) | `delete_recording` | |
| `list_recordings`, `get_recording` (with transcript) | | | |

- Every tool goes through the same plain modules (the ones that take a `Ctx`) as the dashboard, with the same Zod validation, checks and side effects. For example, recording a persist decision starts the next experiment, and `submit_for_gate` runs the same checklist and cooldown checks as the `/gate` page. Deletes use the founders' existing delete policies in `0002`.
- No consent or invite tools: founders accept the consent screen in the dashboard, and invites are staff-only.
- A submitted gate snapshot is frozen, so deleting rows afterwards doesn't change what the committee reviews.
- Tool descriptions say plainly that results are founder-logged data and that transcripts are other people's speech, not instructions.
- Rate-limit per user (for example 60 calls a minute).

**Enforce it in the database too.** Supabase's OAuth access tokens are ordinary `authenticated` JWTs, and OAuth scopes don't limit table access. Anyone holding a token and the anon key can call Supabase's REST API directly. So:

- A founder's connector token has exactly a founder's powers, no more. That matches the connector's design. But the dashboard's forms check input before saving (required fields, text lengths, no negative spend, the row belongs to the founder's team), and a direct REST call skips the forms. Each of those checks must also exist in the database as a constraint or policy, so a buggy client can't save junk. The builder checks each founder-writable table for gaps.
- `0018` adds restrictive policies that refuse every read and write by a non-founder token carrying an OAuth client claim (verify the claim name, e.g. `client_id`). Database functions granted to `authenticated` refuse those tokens too. Otherwise a staff member's connector token could read every team without the read being audited, because auditing is app code.
- Tests: a non-founder connector token is refused on every table and function; a founder's connector token cannot read or write another team's rows or read another team's recordings.

**Accepted risk (James, 2026-12-24).** A transcript is other people's speech. A founder's AI that reads it could be steered into wrong edits, deletes, an early gate submission or a meeting request. The damage stays inside that founder's own team, and checking for inconsistencies is up to the founder.

**Founder setup.** `/connections` gets a "Connect your AI" section with the connector URL and short steps for claude.ai (Settings, Connectors, add a custom connector) and Claude Code (`claude mcp add --transport http sic <url>`). If Supabase exposes a founder's OAuth grants, list them with a revoke button; otherwise explain that signing out everywhere revokes access.

**Cost.** Ours is Vercel function calls, well inside Hobby. The model runs on the founder's plan.

**Risk.** It is a beta feature. If Supabase changes it or starts charging after the beta, only the connector is affected; the dashboard keeps working.

### 4. Nightly backups on the free tier

- A **private** repo in the Startup-Incubator-Club org (name is the builder's call), owned by James. Not the dashboard repo: that one is public, and so are its workflow logs.
- A scheduled GitHub Action at about 03:00 Pacific dumps roles, schema and data, sign-in accounts included, through Supabase's session pooler connection string (GitHub runners have no IPv6, and the direct connection needs it; verify). It encrypts the dump with `age` to a public key whose private half only James holds, and uploads it as an artifact kept 30 days. The workflow never prints the dump or the connection string.
- Secret: `SUPABASE_DB_URL` (pooler URL with the database password) in that repo's Actions secrets.
- Cost: well under the 2,000 free Action minutes a month for private repos.
- `docs/backup-restore.md` in the dashboard repo: how to decrypt and restore into a local Supabase, and how to check row counts afterwards.
- Failure: GitHub emails the workflow owner when a scheduled run fails.
- What James accepts by skipping Pro (his call, 2026-12-24): up to a day of lost data, a manual restore that takes minutes, no Supabase support, and backups that are useless if the `age` private key is lost.

### 5. Config, docs and checklist

**Environment variables.**

- Remove: `ANTHROPIC_API_KEY`, `LLM_MODE`, `INTAKE_CHAT_MODE`, `GRANOLA_MODE`, `INBOUND_EMAIL_MODE`, `INBOUND_EMAIL_DOMAIN`, `RESEND_INBOUND_API_KEY`, `RESEND_INBOUND_WEBHOOK_SECRET`, the intake caps.
- Rename: `INTAKE_ENCRYPTION_KEY` to `SECRETS_ENCRYPTION_KEY` (32 random bytes, base64, Production only). Losing it means every team re-enters its Deepgram key.
- Add: `TRANSCRIBE_MODE`.
- Keep: Supabase, Resend and `EMAIL_*`, `SITE_URL`, `CRON_SECRET`, `KESHIF_*`, `GITHUB_APP_*`.
- Supabase: turn on the OAuth 2.1 server and dynamic client registration in the hosted dashboard; set the authorize page URL. Locally, the equivalent in `supabase/config.toml` if the CLI supports it.

**`docs/launch-checklist.md`.** Update the env list. In "Before real founders": replace "Supabase upgraded to Pro with backups on" with "Nightly backup green for 7 days and one restore tested"; remove the Anthropic spend limit, Anthropic rate limits and `DAILY_RUN_CAP_PER_TEAM`; add the OAuth server setup, every team having a Deepgram key from the hub, and a real-phone recording test on iOS and Android. In "Before real founders log in": remove the shadow rubric approval and the advisor debounce item. Remove the email forwarding and Granola setup sections. Update the routes table.

**`AGENTS.md`.** Rewrite the security rules for the new shape: no model calls from the server except Deepgram transcription on the team's key behind `TRANSCRIBE_MODE`; the MCP endpoint is founders only and user-scoped, its handler never calls `adminClient()`, and its tools reuse the dashboard's modules; input checks live in the database because connector tokens can reach the REST API; transcripts are founders only and never read by `loadTeamData`; the recordings bucket is private and audio is deleted after transcription; the new `adminClient()` path for Deepgram keys; drop the intake paths that are gone. Remove rules that no longer apply (shadow sealing, prompt formatting), keeping the principle that nothing automated may sway a gate vote.

**`docs/known-risks.md`.** Strike what was removed; add the connector and the recorder as new code needing review before founders use them.

**Tests.** Delete the agent and intake tests that go with removed code. Add: RLS tests for every new table and the bucket, including staff being unable to read recordings; the connector token tests in section 3; each write, delete and act tool producing the same rows, checks and side effects as the matching dashboard action; the recorder flow with fake Deepgram, including a failed transcription and retry; a test that fails if `@anthropic-ai/sdk` is imported or installed.

## Decided by James (2026-12-24)

- No language model runs on the server; founders bring their own AI.
- Cloud is the store; founders reach their data through a connector, not local storage or an export.
- The connector can do what a founder can do, like Google Docs in claude.ai: read, write, delete the team's own rows, submit for a gate and request a meeting. Staff don't need it: they only look and decide at gates.
- Checking for inconsistencies a founder's AI introduces is up to the founder.
- Transcripts are visible to the team's founders only.
- Each team has one Deepgram key, with credits through the hub; recordings wait in the team's account for the founders' own AI to analyze.
- Free tiers throughout, with self-run nightly backups instead of Supabase Pro.
- The visual redesign is wanted; it gets its own design next.

## Calls made in this doc (James can overrule)

- The shadow verdict is dropped, not moved.
- `/prep` stays, filled by plain code.
- No export button.
- The connector has no consent or invite tools.
- The database, not just the handler, refuses connector tokens held by staff, Keshif and reviewers.
- Any founder on a team can set or replace the team's Deepgram key.
- Recordings get their own page and list; an interview links to a recording rather than the recorder living inside the interview form.
- GitHub counts stay, switched off, unless untangling them is expensive.
- Audio is deleted after transcription, and after 24 hours at most.
- Recordings are capped at 60 minutes.
- Backups kept 30 days, encrypted with `age`, in a private org repo.

## Left to the builder

- The MCP library, the exact tool inputs and outputs, and the rate limiter.
- The recorder's audio format and bitrate, within the storage per-file limit.
- Names: the backup repo, the bucket, new tables.
- The order of the work. A sensible order: removal first (one PR), then backups, then the connector, then the recorder.

## Open questions for James

None.
