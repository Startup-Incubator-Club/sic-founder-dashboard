-- Append-only access log: who (staff/keshif/reviewer) read which team's data.
-- Rows are inserted only by the service role (getTeamData). Clients can only SELECT.

create table audit_log (
  id uuid primary key default gen_random_uuid(),
  reader_id uuid not null references profiles (id),
  team_id uuid not null references teams (id) on delete cascade,
  at timestamptz not null default now(),
  what text not null
);

create index on audit_log (team_id, at);

revoke all on audit_log from anon;
revoke insert, update, delete, truncate, references, trigger on audit_log from authenticated;

alter table audit_log enable row level security;

-- Team members see their own team's log; staff and keshif see all.
create policy audit_log_select on audit_log
  for select to authenticated
  using (is_team_member(team_id) or auth_role() in ('staff', 'keshif'));

-- Append-only for everyone, service role included. DELETE is deliberately not
-- blocked here: the team on-delete-cascade and test resets need it, and clients
-- have neither privilege nor policy for it.
create function audit_log_no_update() returns trigger
language plpgsql
as $$
begin
  raise exception 'audit_log is append-only';
end;
$$;

create trigger audit_log_no_update
  before update on audit_log
  for each row execute function audit_log_no_update();
