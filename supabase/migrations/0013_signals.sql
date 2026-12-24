-- 0013: meeting signals (P2).
--
-- Rules:
--   * nudges: one row per signal SIC is told about. A signal is arithmetic over counts and
--     dates (src/lib/signals/compute.ts), never model output. At most one active
--     (state <> 'resolved') nudge per team per trigger (partial unique index).
--   * Readable by the team's own founders and by staff/keshif. Reviewers do not book or
--     coach, so they get nothing (open question for James). Founders see every column:
--     there are no staff-only fields.
--   * No client INSERT/UPDATE/DELETE grants. Every write goes through one of three
--     security definer functions:
--       request_meeting()               founder, own team from auth.uid(), consented,
--                                       one active request, one new request per 24 h.
--       act_on_nudge(nudge, action)     staff/keshif: acknowledge, snooze (7 days, set by
--                                       the server), booked, release_booking.
--       sync_team_nudges(team, signals) service role only (daily cron): open, refresh,
--                                       reopen expired snoozes, auto-resolve cleared ones.
--   * facts holds numbers only (check constraint), never founder text, so nothing a
--     founder wrote can travel through a nudge.
--   * nudge_digests: one row per Pacific date the staff digest went out, so a second
--     cron run the same day sends nothing. Service role only: RLS on, no policies.
--   * Nothing here touches teams. A team's tier still changes only through gate_decisions.

create table nudges (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  trigger text not null
    check (trigger in ('checklist_complete', 'stalled', 'gate_soon', 'meeting_requested')),
  state text not null default 'open'
    check (state in ('open', 'acknowledged', 'snoozed', 'booked', 'resolved')),
  -- The reason, as numbers only: e.g. {"days_since_last_entry": 16}.
  facts jsonb not null default '{}'::jsonb
    check (
      jsonb_typeof(facts) = 'object'
      -- strict: lax mode would unwrap an array value and let [1, 2] through.
      and not jsonb_path_exists(
        facts, 'strict $.* ? (@.type() != "number" && @.type() != "null")', '{}', true
      )
    ),
  snoozed_until timestamptz,
  -- Used only when KESHIF_BOOKING_RELEASE=staff: staff released the booking link.
  booking_released_at timestamptz,
  -- The founder who pressed "Ask SIC for a meeting" (meeting_requested only).
  requested_by uuid references profiles (id) on delete set null,
  -- The staff/keshif member who last acknowledged, snoozed, booked or released.
  acted_by uuid references profiles (id) on delete set null,
  acted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_reason text check (resolved_reason in ('condition_cleared', 'booked')),
  check ((state = 'snoozed') = (snoozed_until is not null)),
  check ((state = 'resolved') = (resolved_at is not null and resolved_reason is not null)),
  check (trigger = 'meeting_requested' or requested_by is null),
  check (trigger = 'checklist_complete' or booking_released_at is null)
);

-- One active nudge per team per trigger.
create unique index nudges_one_active on nudges (team_id, trigger) where state <> 'resolved';
create index on nudges (team_id, created_at desc);

create table nudge_digests (
  sent_on date primary key, -- Pacific calendar date
  recipients int not null check (recipients >= 0),
  teams int not null check (teams >= 0),
  sent_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Privileges and RLS
-- ---------------------------------------------------------------------------

revoke all on nudges, nudge_digests from anon;
revoke all on nudges, nudge_digests from authenticated;
grant select on nudges to authenticated;

alter table nudges enable row level security;
alter table nudge_digests enable row level security;

-- Founders: their own team. Staff and keshif: every team. Reviewers: none.
create policy nudges_select on nudges
  for select to authenticated
  using (is_team_member(team_id) or coalesce(auth_role() in ('staff', 'keshif'), false));

-- nudge_digests: no policies, so no client role can read or write it.

-- ---------------------------------------------------------------------------
-- request_meeting(): the founder's "Ask SIC for a meeting" button.
-- The team comes from auth.uid(), never from an argument. Idempotent while a request
-- is active: returns the existing id. A new request within 24 hours of the last one
-- raises 'meeting_request_cooldown' (keeps the digest from being spammed).
-- ---------------------------------------------------------------------------

create function request_meeting() returns uuid
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  t uuid;
  existing uuid;
  nid uuid;
begin
  if public.auth_role() is distinct from 'founder' then
    raise exception 'only founders can ask for a meeting' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.profiles p where p.id = auth.uid() and p.consented_at is not null
  ) then
    raise exception 'accept the consent screen first' using errcode = '42501';
  end if;
  select m.team_id into t from public.team_members m where m.user_id = auth.uid() limit 1;
  if t is null then
    raise exception 'not on a team' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('nudges:meeting:' || t::text, 0));

  select n.id into existing from public.nudges n
  where n.team_id = t and n.trigger = 'meeting_requested' and n.state <> 'resolved';
  if existing is not null then
    return existing;
  end if;

  if exists (
    select 1 from public.nudges n
    where n.team_id = t and n.trigger = 'meeting_requested'
      and n.created_at > now() - interval '24 hours'
  ) then
    raise exception 'meeting_request_cooldown' using errcode = 'P0001';
  end if;

  insert into public.nudges (team_id, trigger, requested_by)
  values (t, 'meeting_requested', auth.uid())
  returning id into nid;
  return nid;
end;
$$;

-- ---------------------------------------------------------------------------
-- act_on_nudge(): staff and keshif act on one active nudge. The server sets every
-- value (snooze length, actor, time); the caller only names the action.
--   acknowledge      -> acknowledged
--   snooze           -> snoozed for 7 days; the cron reopens it after that
--   booked           -> meeting_requested: resolved ('booked');
--                       computed triggers: booked, until the condition clears
--   release_booking  -> checklist_complete only: shows the founder the booking link
--                       when KESHIF_BOOKING_RELEASE=staff
-- ---------------------------------------------------------------------------

create function act_on_nudge(nudge uuid, action text) returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  n public.nudges;
begin
  if not coalesce(public.auth_role() in ('staff', 'keshif'), false) then
    raise exception 'only SIC staff or the Keshif partner can do that' using errcode = '42501';
  end if;

  select * into n from public.nudges x where x.id = act_on_nudge.nudge for update;
  if n.id is null or n.state = 'resolved' or not public.can_see_team(n.team_id) then
    raise exception 'nudge not found or already resolved' using errcode = 'P0002';
  end if;

  if action = 'acknowledge' then
    update public.nudges set state = 'acknowledged', snoozed_until = null
    where id = n.id;
  elsif action = 'snooze' then
    update public.nudges set state = 'snoozed', snoozed_until = now() + interval '7 days'
    where id = n.id;
  elsif action = 'booked' and n.trigger = 'meeting_requested' then
    update public.nudges
      set state = 'resolved', snoozed_until = null, resolved_at = now(), resolved_reason = 'booked'
    where id = n.id;
  elsif action = 'booked' then
    update public.nudges set state = 'booked', snoozed_until = null
    where id = n.id;
  elsif action = 'release_booking' and n.trigger = 'checklist_complete' then
    update public.nudges set booking_released_at = coalesce(booking_released_at, now())
    where id = n.id;
  else
    raise exception 'unknown action % for %', action, n.trigger using errcode = '22023';
  end if;

  update public.nudges set acted_by = auth.uid(), acted_at = now(), updated_at = now()
  where id = n.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- sync_team_nudges(): the daily cron's one write. `signals` is the output of
-- computeSignals() for the computed triggers: [{"trigger": "...", "facts": {...}}].
-- In one transaction per team:
--   1. auto-resolve active computed nudges whose condition has cleared,
--   2. refresh facts on the ones still active,
--   3. reopen snoozes that have run out (every trigger),
--   4. open nudges for new signals.
-- meeting_requested is never opened or resolved here: only the founder opens it and only
-- staff close it (Booked).
-- ---------------------------------------------------------------------------

create function sync_team_nudges(team uuid, signals jsonb)
returns table (opened int, resolved int, reopened int)
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  wanted text[];
  o int;
  r int;
  ro int;
begin
  if jsonb_typeof(signals) <> 'array' then
    raise exception 'signals must be an array' using errcode = '22023';
  end if;
  select coalesce(array_agg(s ->> 'trigger'), '{}') into wanted
  from jsonb_array_elements(signals) s;
  if exists (
    select 1 from unnest(wanted) w
    where w is null or w not in ('checklist_complete', 'stalled', 'gate_soon')
  ) then
    raise exception 'sync_team_nudges takes computed triggers only' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('nudges:sync:' || team::text, 0));

  update public.nudges n
    set state = 'resolved', snoozed_until = null, resolved_at = now(),
        resolved_reason = 'condition_cleared', updated_at = now()
  where n.team_id = team and n.trigger <> 'meeting_requested' and n.state <> 'resolved'
    and not (n.trigger = any (wanted));
  get diagnostics r = row_count;

  update public.nudges n
    set facts = coalesce(s -> 'facts', '{}'::jsonb), updated_at = now()
  from jsonb_array_elements(signals) s
  where n.team_id = team and n.trigger = s ->> 'trigger' and n.state <> 'resolved';

  update public.nudges n
    set state = 'open', snoozed_until = null, updated_at = now()
  where n.team_id = team and n.state = 'snoozed' and n.snoozed_until <= now();
  get diagnostics ro = row_count;

  insert into public.nudges (team_id, trigger, facts)
  select team, s ->> 'trigger', coalesce(s -> 'facts', '{}'::jsonb)
  from jsonb_array_elements(signals) s
  on conflict do nothing;
  get diagnostics o = row_count;

  return query select o, r, ro;
end;
$$;

revoke execute on function request_meeting() from public, anon;
revoke execute on function act_on_nudge(uuid, text) from public, anon;
revoke execute on function sync_team_nudges(uuid, jsonb) from public, anon, authenticated;
grant execute on function request_meeting() to authenticated;
grant execute on function act_on_nudge(uuid, text) to authenticated;
grant execute on function sync_team_nudges(uuid, jsonb) to service_role;
