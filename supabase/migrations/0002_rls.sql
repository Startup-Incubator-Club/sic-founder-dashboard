-- Row-level security for every table in 0001.
--
-- Rules:
--   * anon gets nothing on any table.
--   * Founder data (interviews, experiments, metric_points, decisions, spend_entries):
--     visible to whoever can_see_team(); written only by members of that team.
--     Staff, keshif and reviewers never write founder data.
--   * teams: visible per can_see_team(); members may update only llc_formed and
--     showcase_notes. tier and every other change go through the service role.
--   * profiles, team_members, conflicts: read-only for clients. No user can change
--     their own role or memberships.
--
-- The service role bypasses RLS and keeps full access.

-- ---------------------------------------------------------------------------
-- Helper functions
--
-- security definer: they run as the owner (postgres), who owns these tables and so
-- bypasses RLS. Policies on profiles/team_members can call them without recursing.
-- ---------------------------------------------------------------------------

-- Role of the signed-in user; null when there is no profile (or no session).
create function auth_role() returns app_role
language sql
stable
security definer
set search_path = public
as $$
  select p.role from public.profiles p where p.id = auth.uid()
$$;

create function is_team_member(team uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.team_members m
    where m.team_id = is_team_member.team and m.user_id = auth.uid()
  )
$$;

-- Members; any staff or keshif; a reviewer unless they have a conflict on the team.
create function can_see_team(team uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    public.is_team_member(can_see_team.team)
    or public.auth_role() in ('staff', 'keshif')
    or (
      public.auth_role() = 'reviewer'
      and not exists (
        select 1 from public.conflicts c
        where c.reviewer_id = auth.uid() and c.team_id = can_see_team.team
      )
    ),
    false
  )
$$;

revoke execute on function auth_role() from public, anon;
revoke execute on function is_team_member(uuid) from public, anon;
revoke execute on function can_see_team(uuid) from public, anon;
grant execute on function auth_role() to authenticated, service_role;
grant execute on function is_team_member(uuid) to authenticated, service_role;
grant execute on function can_see_team(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Table privileges
--
-- Supabase's default grants give anon and authenticated everything on new public
-- tables. Take all of it from anon, and take from authenticated what no policy
-- should ever rely on (TRUNCATE skips RLS entirely).
-- ---------------------------------------------------------------------------

revoke all on
  profiles, teams, team_members, conflicts,
  interviews, experiments, metric_points, decisions, spend_entries
from anon;

revoke truncate, references, trigger on
  profiles, teams, team_members, conflicts,
  interviews, experiments, metric_points, decisions, spend_entries
from authenticated;

-- Read-only tables for clients.
revoke insert, update, delete on profiles, team_members, conflicts from authenticated;

-- teams: no client INSERT/DELETE; UPDATE only on the two founder-editable columns.
revoke insert, update, delete on teams from authenticated;
grant update (llc_formed, showcase_notes) on teams to authenticated;

-- ---------------------------------------------------------------------------
-- Enable RLS
-- ---------------------------------------------------------------------------

alter table profiles enable row level security;
alter table teams enable row level security;
alter table team_members enable row level security;
alter table conflicts enable row level security;
alter table interviews enable row level security;
alter table experiments enable row level security;
alter table metric_points enable row level security;
alter table decisions enable row level security;
alter table spend_entries enable row level security;

-- ---------------------------------------------------------------------------
-- profiles, team_members, conflicts: SELECT only
-- ---------------------------------------------------------------------------

create policy profiles_select on profiles
  for select to authenticated
  using (id = auth.uid() or auth_role() in ('staff', 'keshif'));

create policy team_members_select on team_members
  for select to authenticated
  using (user_id = auth.uid() or auth_role() in ('staff', 'keshif'));

create policy conflicts_select on conflicts
  for select to authenticated
  using (reviewer_id = auth.uid() or auth_role() in ('staff', 'keshif'));

-- ---------------------------------------------------------------------------
-- teams
-- ---------------------------------------------------------------------------

create policy teams_select on teams
  for select to authenticated
  using (can_see_team(id));

-- Column grants above limit which columns this can touch.
create policy teams_update on teams
  for update to authenticated
  using (is_team_member(id))
  with check (is_team_member(id));

-- ---------------------------------------------------------------------------
-- Founder data
-- ---------------------------------------------------------------------------

-- interviews
create policy interviews_select on interviews
  for select to authenticated using (can_see_team(team_id));
create policy interviews_insert on interviews
  for insert to authenticated with check (is_team_member(team_id));
create policy interviews_update on interviews
  for update to authenticated using (is_team_member(team_id)) with check (is_team_member(team_id));
create policy interviews_delete on interviews
  for delete to authenticated using (is_team_member(team_id));

-- experiments
create policy experiments_select on experiments
  for select to authenticated using (can_see_team(team_id));
create policy experiments_insert on experiments
  for insert to authenticated with check (is_team_member(team_id));
create policy experiments_update on experiments
  for update to authenticated using (is_team_member(team_id)) with check (is_team_member(team_id));
create policy experiments_delete on experiments
  for delete to authenticated using (is_team_member(team_id));

-- metric_points
create policy metric_points_select on metric_points
  for select to authenticated using (can_see_team(team_id));
create policy metric_points_insert on metric_points
  for insert to authenticated with check (is_team_member(team_id));
create policy metric_points_update on metric_points
  for update to authenticated using (is_team_member(team_id)) with check (is_team_member(team_id));
create policy metric_points_delete on metric_points
  for delete to authenticated using (is_team_member(team_id));

-- decisions: a linked experiment must belong to the same team.
create policy decisions_select on decisions
  for select to authenticated using (can_see_team(team_id));
create policy decisions_insert on decisions
  for insert to authenticated with check (
    is_team_member(team_id)
    and (
      experiment_id is null
      or exists (
        select 1 from experiments e
        where e.id = decisions.experiment_id and e.team_id = decisions.team_id
      )
    )
  );
create policy decisions_update on decisions
  for update to authenticated
  using (is_team_member(team_id))
  with check (
    is_team_member(team_id)
    and (
      experiment_id is null
      or exists (
        select 1 from experiments e
        where e.id = decisions.experiment_id and e.team_id = decisions.team_id
      )
    )
  );
create policy decisions_delete on decisions
  for delete to authenticated using (is_team_member(team_id));

-- spend_entries
create policy spend_entries_select on spend_entries
  for select to authenticated using (can_see_team(team_id));
create policy spend_entries_insert on spend_entries
  for insert to authenticated with check (is_team_member(team_id));
create policy spend_entries_update on spend_entries
  for update to authenticated using (is_team_member(team_id)) with check (is_team_member(team_id));
create policy spend_entries_delete on spend_entries
  for delete to authenticated using (is_team_member(team_id));
