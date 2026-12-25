-- 0019: the forms' checks in the database, and founders-only OAuth tokens
-- (design doc 2026-12-24-no-server-ai-design.md, "The connector").
--
-- 1. Input checks. A founder's own AI can write through the connector, so the database holds
--    the same rules as the dashboard's forms (Zod in src/app/(founder)/(gated)/log/schemas.ts,
--    src/lib/ingest/manual.ts and decision-actions.ts). Every check constraint is NOT VALID:
--    existing rows are not re-checked now, but any insert or update of a row is checked.
--    Date windows are triggers that run only when the date itself changes.
--
-- 2. OAuth guard. Access tokens from Supabase's OAuth 2.1 server carry a client_id claim and
--    are otherwise ordinary `authenticated` tokens, and OAuth scopes do not limit tables. The
--    connector is for founders only, so:
--    - every public table with RLS gets a RESTRICTIVE policy <table>_oauth_founders_only;
--    - the security definer functions granted to `authenticated` that staff, Keshif or a
--      reviewer could use to read or change data call connector_guard() first, which raises
--      'connector access is for founders' for a non-founder OAuth token:
--        act_on_nudge, team_access_log, github_counts_shared.
--    Not re-created, because their bodies already refuse anyone but a founder:
--      request_meeting, github_installation_summary, intake_connection_status.
--    Not re-created, because they only answer yes or no about the caller and are used inside
--    RLS policies (a raise there would turn an empty answer into an error):
--      auth_role, can_see_team, is_team_member, gate_can_read_votes, gate_can_see_submission,
--      gate_can_vote.
--    The rest granted to `authenticated` are trigger functions, which cannot be called directly.
--
-- 3. mcp_calls and mcp_take_call(): a per-user, per-minute call counter for the connector.

-- ---------------------------------------------------------------------------
-- 1. Input checks
-- ---------------------------------------------------------------------------

-- Same window as inLogWindow() in src/lib/dates.ts: 2026-01-01 to tomorrow, Pacific.
create function log_window_ok(d date) returns boolean
language sql
stable
set search_path = public
as $$
  select d >= date '2026-01-01' and d <= (now() at time zone 'America/Los_Angeles')::date + 1
$$;

-- Trigger: TG_ARGV[0] names the date column. Checked on insert, and on update only when the
-- date changes, so editing the notes on an old row still works.
create function check_log_window() returns trigger
language plpgsql
set search_path = public
as $$
declare
  col text := tg_argv[0];
  d date := (to_jsonb(new) ->> col)::date;
begin
  if tg_op = 'UPDATE' and d is not distinct from (to_jsonb(old) ->> col)::date then
    return new;
  end if;
  if not coalesce(public.log_window_ok(d), false) then
    raise exception 'date must be between 2026-01-01 and tomorrow' using errcode = '23514';
  end if;
  return new;
end
$$;

create trigger interviews_log_window before insert or update on interviews
  for each row execute function check_log_window('held_on');
create trigger metric_points_log_window before insert or update on metric_points
  for each row execute function check_log_window('period_start');

alter table interviews
  add constraint interviews_person_given check (btrim(person) <> '') not valid,
  add constraint interviews_notes_given check (notes is not null and btrim(notes) <> '') not valid,
  add constraint interviews_text_size check (
    length(person) <= 50000 and length(notes) <= 50000
    and coalesce(length(quotes), 0) <= 50000 and coalesce(length(assumption), 0) <= 50000
  ) not valid;

alter table experiments
  add constraint experiments_hypothesis_given check (btrim(hypothesis) <> '') not valid,
  add constraint experiments_test_given check (test is not null and btrim(test) <> '') not valid,
  add constraint experiments_success_bar_given check (success_bar is not null and btrim(success_bar) <> '') not valid,
  add constraint experiments_done_has_result check (
    status <> 'done'
    or (data is not null and btrim(data) <> '' and result is not null and btrim(result) <> '')
  ) not valid,
  add constraint experiments_text_size check (
    length(hypothesis) <= 50000 and coalesce(length(test), 0) <= 50000
    and coalesce(length(success_bar), 0) <= 50000 and coalesce(length(result), 0) <= 50000
    and coalesce(length(data), 0) <= 50000
  ) not valid;

alter table metric_points
  add constraint metric_points_metric_given check (btrim(metric) <> '') not valid,
  add constraint metric_points_value_finite check (
    value <> 'NaN'::numeric and value <> 'Infinity'::numeric and value <> '-Infinity'::numeric
  ) not valid,
  add constraint metric_points_text_size check (length(metric) <= 50000) not valid;

alter table decisions
  add constraint decisions_reason_given check (reason is not null and btrim(reason) <> '') not valid,
  add constraint decisions_text_size check (length(reason) <= 50000) not valid;

-- The experiment a decision is about must be the same team's (recordDecision and the RLS
-- policies check it too; same error code as RLS, 42501, so clients see one answer).
-- Security definer so the check sees the experiment's real team, whatever the caller can read.
create function decisions_same_team() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.experiment_id is not null
     and (tg_op = 'INSERT' or new.experiment_id is distinct from old.experiment_id or new.team_id is distinct from old.team_id)
     and not exists (select 1 from public.experiments e where e.id = new.experiment_id and e.team_id = new.team_id) then
    raise exception 'the experiment must belong to the same team' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke execute on function decisions_same_team() from public, anon, authenticated;

create trigger decisions_same_team before insert or update on decisions
  for each row execute function decisions_same_team();

-- SPEND_MAX_DOLLARS = 1,000,000 and no negative amounts (SpendInput).
alter table spend_entries
  add constraint spend_entries_what_given check (btrim(what) <> '') not valid,
  add constraint spend_entries_amount_range check (amount_cents between 0 and 100000000) not valid,
  add constraint spend_entries_text_size check (
    length(what) <= 50000 and coalesce(length(outcome_bought), 0) <= 50000
  ) not valid;

-- ---------------------------------------------------------------------------
-- 2. OAuth guard
-- ---------------------------------------------------------------------------

-- True for an access token issued by the OAuth server (it carries client_id).
create function is_oauth_client() returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(auth.jwt() ? 'client_id', false)
$$;
revoke execute on function is_oauth_client() from public, anon;
grant execute on function is_oauth_client() to authenticated, service_role;

-- Raises for an OAuth token held by anyone but a founder; otherwise true.
create function connector_guard() returns boolean
language plpgsql
stable
set search_path = public
as $$
begin
  if public.is_oauth_client() and public.auth_role() is distinct from 'founder' then
    raise exception 'connector access is for founders' using errcode = '42501';
  end if;
  return true;
end
$$;
revoke execute on function connector_guard() from public, anon;
grant execute on function connector_guard() to authenticated, service_role;

do $$
declare
  t record;
begin
  for t in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
  loop
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      'using (not public.is_oauth_client() or public.auth_role() = ''founder'') '
      'with check (not public.is_oauth_client() or public.auth_role() = ''founder'')',
      t.relname || '_oauth_founders_only', t.relname);
  end loop;
end
$$;

-- act_on_nudge (0013), with the guard first.
create or replace function act_on_nudge(nudge uuid, action text) returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  n public.nudges;
begin
  perform public.connector_guard();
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

-- team_access_log (0007), with the guard first. connector_guard() has no arguments, so the
-- planner runs it once, before reading any row.
create or replace function team_access_log(team uuid)
returns table (at timestamptz, what text, reader_name text, reader_role app_role)
language sql
stable
security definer
set search_path = public
as $$
  select a.at, a.what, p.name, p.role
  from public.audit_log a
  join public.profiles p on p.id = a.reader_id
  where public.connector_guard()
    and a.team_id = team_access_log.team
    and public.can_see_team(team_access_log.team)
  order by a.at desc
$$;

-- github_counts_shared (0016), with the guard first.
create or replace function github_counts_shared(p_team uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.connector_guard() and coalesce(
    -- The service role (no auth.uid()) for the cron; otherwise founders of the team and
    -- staff/keshif who can see it. Reviewers never learn whether a team connected GitHub.
    (
      auth.uid() is null
      or (
        public.can_see_team(github_counts_shared.p_team)
        and (public.is_team_member(github_counts_shared.p_team) or public.auth_role() in ('staff', 'keshif'))
      )
    )
    and exists (
      select 1 from public.intake_connections c
      where c.team_id = github_counts_shared.p_team
        and c.source = 'github'
        and c.status in ('connected', 'error')
        and c.consent_version is not null
        and c.settings ->> 'share_counts_with_staff' = 'true'
    ),
    false
  )
$$;

-- ---------------------------------------------------------------------------
-- 3. Connector call counter (created after the loop above: no client can reach it at all)
-- ---------------------------------------------------------------------------

create table mcp_calls (
  user_id uuid not null references auth.users (id) on delete cascade,
  minute timestamptz not null,
  n int not null default 0 check (n >= 0),
  primary key (user_id, minute)
);
alter table mcp_calls enable row level security;
revoke all on mcp_calls from public, anon, authenticated;

-- Counts one call for the caller in the current minute; false once over p_limit. Also deletes
-- rows older than an hour. The connector calls it with the default before every tool call.
create function mcp_take_call(p_limit int default 60) returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  cnt int;
begin
  if uid is null then
    return false;
  end if;
  delete from public.mcp_calls where minute < now() - interval '1 hour';
  insert into public.mcp_calls as c (user_id, minute, n)
    values (uid, date_trunc('minute', now()), 1)
    on conflict (user_id, minute) do update set n = c.n + 1
    returning c.n into cnt;
  return cnt <= p_limit;
end
$$;
revoke execute on function mcp_take_call(int) from public, anon;
grant execute on function mcp_take_call(int) to authenticated;
