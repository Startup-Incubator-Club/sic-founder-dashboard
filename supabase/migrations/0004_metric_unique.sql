-- Task 5: ingestion hardening.

-- 1. One value per (team, metric, stage, period).
create unique index metric_points_unique_period
  on metric_points (team_id, metric, stage, period_start);

-- 2. Provenance: client roles may only write source typed|csv. integration:* is
--    written by the service role (which bypasses RLS).
drop policy metric_points_insert on metric_points;
drop policy metric_points_update on metric_points;
create policy metric_points_insert on metric_points
  for insert to authenticated
  with check (is_team_member(team_id) and source in ('typed', 'csv'));
create policy metric_points_update on metric_points
  for update to authenticated
  using (is_team_member(team_id))
  with check (is_team_member(team_id) and source in ('typed', 'csv'));

-- 3. Clients cannot forge created_at on experiments/decisions. The service role
--    (seed, admin tools) keeps full control.
create function lock_created_at() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), current_setting('request.jwt.claims', true)::json ->> 'role', '') = 'service_role'
     or current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
  else
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

revoke execute on function lock_created_at() from public, anon;

create trigger experiments_lock_created_at
  before insert or update on experiments
  for each row execute function lock_created_at();
create trigger decisions_lock_created_at
  before insert or update on decisions
  for each row execute function lock_created_at();
