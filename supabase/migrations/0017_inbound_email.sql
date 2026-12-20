-- 0017: evidence intake, P5: email forwarding. Per-team private inbound addresses
-- (only a hash of the token is stored), Gmail forwarding-confirmation messages for the
-- Connections page, and the inbound email caps: their values, the counter, and a
-- locked reservation that checks them together with the shared intake caps.
--
-- Independent of 0016 (P4, GitHub): uses only 0014 (intake_runs, intake_reserve,
-- intake_is_service) and 0015 (intake_connections), and changes nothing in either.
--
-- Rules (design doc 2026-12-20-evidence-intake-design.md, "Email forwarding (P5)",
-- "Caps", "Secrets (D8)", "Consent per source (D7)", "New adminClient() paths"):
--   * Both tables are service role only: RLS on, NO policies, every grant revoked from
--     anon and authenticated. The only writers are the email forwarding module (after
--     getCtx() checks founder role, team and consent) and the Resend webhook route
--     (after the Svix signature is verified). AGENTS.md rule 1 lists both, pending James.
--   * Founders read their own team's state through two security definer functions with
--     fixed column sets. They never see a token hash. Staff, keshif and reviewers get
--     zero rows, even if someone adds them to team_members (as in 0015).
--   * The consent (email-v1) and the connected/disconnected status live on the team's
--     intake_connections row (source 'email'), like Granola's.

-- ---------------------------------------------------------------------------
-- inbound_addresses: t-<token>@<INBOUND_EMAIL_DOMAIN>. The token (160 random bits) is
-- shown to the founder once; only sha256(token) is kept. At most one active address per
-- team. Rotating or disconnecting revokes the active one at once: the webhook only
-- matches rows with revoked_at null. Revoked rows keep only the hash and the times.
-- ---------------------------------------------------------------------------

create table inbound_addresses (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_reason text check (revoked_reason in ('rotated', 'disconnected')),
  constraint inbound_addresses_revoked_whole check ((revoked_at is null) = (revoked_reason is null)),
  constraint inbound_addresses_revoked_after check (revoked_at is null or revoked_at >= created_at)
);

create unique index inbound_addresses_one_active on inbound_addresses (team_id) where revoked_at is null;

revoke all on inbound_addresses from anon;
revoke all on inbound_addresses from authenticated;
alter table inbound_addresses enable row level security;
-- No policies: founders read through inbound_address_status() only.

-- ---------------------------------------------------------------------------
-- inbound_confirmations: Gmail's "Gmail Forwarding Confirmation" message, so the founder
-- can finish a Gmail forward from the Connections page. Never sent to the model. Only
-- the code, the confirm link (stored only when Resend reported DKIM or DMARC pass), the
-- Gmail address that asked, and when. Deleted once the founder marks it done, on
-- disconnect, and by the intake sweep after 7 days; the read function hides older rows.
-- ---------------------------------------------------------------------------

create table inbound_confirmations (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  confirmation_code text check (confirmation_code ~ '^[0-9]{5,12}$'),
  confirm_url text check (
    length(confirm_url) <= 2048
    and confirm_url ~ '^https://(mail-settings\.google\.com|mail\.google\.com|isolated\.mail\.google\.com)/'
  ),
  requester text check (length(requester) <= 320),
  authenticated boolean not null,
  received_at timestamptz not null default now(),
  -- A link is only ever kept for an authenticated message.
  constraint inbound_confirmations_link_needs_auth check (confirm_url is null or authenticated)
);

create index on inbound_confirmations (team_id, received_at desc);
create index on inbound_confirmations (received_at);

revoke all on inbound_confirmations from anon;
revoke all on inbound_confirmations from authenticated;
alter table inbound_confirmations enable row level security;

-- ---------------------------------------------------------------------------
-- inbound_address_status(p_team): whether the team has an active address and when it
-- was made. Never the hash. Founders of p_team only; everyone else gets zero rows.
-- ---------------------------------------------------------------------------

create function inbound_address_status(p_team uuid)
returns table (created_at timestamptz, rotations int)
language sql
stable
security definer
set search_path = public
as $$
  select a.created_at,
         (select count(*)::int from public.inbound_addresses r
           where r.team_id = a.team_id and r.revoked_reason = 'rotated')
  from public.inbound_addresses a
  where a.team_id = inbound_address_status.p_team
    and a.revoked_at is null
    and auth.uid() is not null
    and public.is_team_member(inbound_address_status.p_team)
    and coalesce(public.auth_role() = 'founder', false)
$$;

revoke execute on function inbound_address_status(uuid) from public, anon;
grant execute on function inbound_address_status(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- inbound_confirmation_list(p_team): the team's Gmail confirmations from the last 7
-- days, newest first, at most 5. The link only when authenticated (also enforced by the
-- table check). Founders of p_team only; everyone else gets zero rows.
-- ---------------------------------------------------------------------------

create function inbound_confirmation_list(p_team uuid)
returns table (id uuid, confirmation_code text, confirm_url text, requester text, authenticated boolean, received_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.confirmation_code, case when c.authenticated then c.confirm_url end, c.requester,
         c.authenticated, c.received_at
  from public.inbound_confirmations c
  where c.team_id = inbound_confirmation_list.p_team
    and c.received_at > now() - interval '7 days'
    and auth.uid() is not null
    and public.is_team_member(inbound_confirmation_list.p_team)
    and coalesce(public.auth_role() = 'founder', false)
  order by c.received_at desc
  limit 5
$$;

revoke execute on function inbound_confirmation_list(uuid) from public, anon;
grant execute on function inbound_confirmation_list(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- inbound_email_caps(): the two inbound email caps, in one place (callers never pass
-- a cap). src/lib/agents/limits.ts mirrors them (INBOUND_EMAIL_CAP_PER_TEAM_DAY,
-- INBOUND_EMAIL_CAP_GLOBAL_DAY) for what the app shows; tests/db/inbound.test.ts fails
-- if the two differ. AGENTS.md: check with James before raising them.
-- ---------------------------------------------------------------------------

create function inbound_email_caps()
returns table (team_day int, global_day int)
language sql
immutable
set search_path = public
as $$
  select 5, 30
$$;

-- ---------------------------------------------------------------------------
-- inbound_email_usage_today(p_team, p_at): inbound emails counted in the Pacific day
-- containing p_at, for this team and for all teams. Counted from the sync log
-- (intake_runs, source 'email'):
--   * a run still 'running' that reserved model calls (an email being read right now,
--     or one whose processing died: it keeps counting, like intake_runs_today);
--   * a finished run with items_read > 0 (one email read for a known address).
-- Not counted: runs refused by a cap ('capped'), Gmail confirmations (no model call),
-- and lines that read no email (connected, rotated, disconnected: items_read 0).
-- Service role only: a founder has no business knowing the cohort's usage.
-- ---------------------------------------------------------------------------

create function inbound_email_usage_today(p_team uuid, p_at timestamptz default now())
returns table (team_emails int, global_emails int)
language sql
stable
security definer
set search_path = public
as $$
  with day as (
    select (((p_at at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles') as lo,
           ((((p_at at time zone 'America/Los_Angeles')::date) + 1)::timestamp at time zone 'America/Los_Angeles') as hi
  ),
  counted as (
    select r.team_id
    from public.intake_runs r, day
    where r.source = 'email'
      and (
        (r.status = 'running' and (r.sort_reserved > 0 or r.extract_reserved > 0))
        or (r.status not in ('running', 'capped')
            and r.items_read > 0
            and r.error_code is distinct from 'gmail_confirmation')
      )
      and r.started_at >= day.lo
      and r.started_at < day.hi
  )
  select (count(*) filter (where counted.team_id = p_team))::int, count(*)::int
  from counted
$$;

revoke execute on function inbound_email_caps() from public, anon, authenticated;
grant execute on function inbound_email_caps() to service_role;
revoke execute on function inbound_email_usage_today(uuid, timestamptz) from public, anon, authenticated;
grant execute on function inbound_email_usage_today(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- inbound_email_reserve(p_team, p_sort, p_extract): the inbound caps AND the shared
-- intake caps, in one step, BEFORE any model call for one email. Returns one row:
--   (run_id, null)               reserved: a 'running' email row (it counts against the
--                                inbound caps from now on); finish it with
--                                intake_finish_run(run_id, ...)
--   (null, 'email_cap')          over INBOUND_EMAIL_CAP_PER_TEAM_DAY
--   (null, 'email_cap_global')   over INBOUND_EMAIL_CAP_GLOBAL_DAY
--   (null, 'cap_team' | 'cap_global')  refused by intake_reserve (0014)
-- Every refusal has already written one 'capped' log row. Hard under concurrency:
-- callers queue on an advisory lock taken BEFORE intake_reserve's own (team, then
-- global) locks, and nothing else takes this lock, so the order is always the same and
-- two reservations never deadlock. Service role only (the Resend webhook processor).
-- ---------------------------------------------------------------------------

create function inbound_email_reserve(p_team uuid, p_sort int, p_extract int)
returns table (run_id uuid, refusal text)
language plpgsql
volatile
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  c record;
  u record;
  v_refusal text;
begin
  if not public.intake_is_service() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_team is null then
    raise exception 'team required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('inbound_email_reserve'), 0);

  select * into c from public.inbound_email_caps();
  select * into u from public.inbound_email_usage_today(p_team, now());
  if u.team_emails >= c.team_day then
    v_refusal := 'email_cap';
  elsif u.global_emails >= c.global_day then
    v_refusal := 'email_cap_global';
  end if;

  if v_refusal is not null then
    insert into public.intake_runs (team_id, source, status, items_read, error_code, finished_at)
      values (p_team, 'email', 'capped', 1, v_refusal, now());
    return query select null::uuid, v_refusal;
    return;
  end if;

  return query select r.run_id, r.refusal from public.intake_reserve(p_team, 'email', p_sort, p_extract) r;
end;
$$;

revoke execute on function inbound_email_reserve(uuid, int, int) from public, anon, authenticated;
grant execute on function inbound_email_reserve(uuid, int, int) to service_role;
