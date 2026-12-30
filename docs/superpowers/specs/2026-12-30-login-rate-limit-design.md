# Login rate limit (2026-12-30)

Short design, approved by James in chat ("login rate limit additions are fine, do that").

## Why

Sign-in runs in a server action (`src/app/login/actions.ts`), so Supabase Auth's own per-IP limits see the server's address, not the visitor's. Two bad outcomes: one person hammering `/login` trips Supabase's limit for everyone (lockout of the whole cohort), or the limit never sees the attacker at all (unlimited password guessing). The dashboard needs its own count, keyed by the real visitor.

## What

- **Counted:** password sign-ins and sign-in link requests, separately, per email and per visitor IP, over a 15-minute window.
- **Limits** (`src/lib/auth/throttle.ts`): passwords 5 per email, 30 per IP; link requests 3 per email, 10 per IP. IPs get more room because a campus network shares addresses.
- **Refusal:** "Too many tries. Wait 15 minutes and try again." A refused attempt isn't counted, so the lockout ends when the window passes. Counting is by email and IP, never by whether the email is on the list, so a refusal reveals nothing about who has an account.
- **Success** clears that email's password attempts.
- **Fails closed:** if the count can't be taken, nothing is tried ("Sign-in isn't available right now").

## How

- Migration `0021_login_throttle.sql`: table `login_attempts` (kind, sha256 of the lowercased email, IP, time), RLS on, no policies, no client grants. `take_login_attempt` counts and records in one call under advisory locks, so parallel requests can't slip past the limit; it also prunes rows older than a day. `clear_login_attempts` runs on success.
- Only the service role can call either function. A client that could call them could fill a stranger's counter and lock them out.
- Visitor IP: `x-real-ip`, else the first `x-forwarded-for` entry (`src/lib/auth/clientIp.ts`). Vercel sets these and clients can't override them; off Vercel they can be spoofed.

## Approaches considered

- **This one (Postgres table + function):** free, no new service, atomic, testable against the local DB. Picked.
- **Vercel Firewall rate-limit rule on `/login`:** no code, but it's per path rather than per email, and plan limits apply. Could be added later as a backstop.
- **Redis/Upstash counter:** fast, but a new paid-tier-risk service for about 30 users. Rejected (AGENTS.md: free tiers).

## Not covered

- Direct calls to Supabase Auth's API with the public key skip the dashboard. Supabase's own per-IP limits apply to those, and they see the caller's real IP there.
- 2FA: deferred by James (2026-12-30).
