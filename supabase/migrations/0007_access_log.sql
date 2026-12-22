-- Task 12: founders can see who viewed their team's data.
--
-- audit_log stores reader ids, and founders cannot read staff profiles (0002), so a
-- plain join is closed to them. This security definer function is the one narrow
-- door: it returns when, what and the reader's name and role. It never returns an
-- email or an id, and returns rows only for a team the caller can_see_team().

create function team_access_log(team uuid)
returns table (at timestamptz, what text, reader_name text, reader_role app_role)
language sql
stable
security definer
set search_path = public
as $$
  select a.at, a.what, p.name, p.role
  from public.audit_log a
  join public.profiles p on p.id = a.reader_id
  where a.team_id = team_access_log.team
    and public.can_see_team(team_access_log.team)
  order by a.at desc
$$;

revoke execute on function team_access_log(uuid) from public, anon;
grant execute on function team_access_log(uuid) to authenticated, service_role;
