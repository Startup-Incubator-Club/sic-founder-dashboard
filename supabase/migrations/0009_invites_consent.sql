-- Task 15: invites and consent.
--
--   * invites: a record of who staff invited, as what. Only the service role writes;
--     only staff can read.
--   * profiles.consented_at: when a founder accepted the consent screen. Clients
--     already cannot update profiles (0002), so only the service role sets it.

create table invites (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  role app_role not null,
  team_id uuid references teams (id) on delete set null,
  invited_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

revoke all on invites from anon;
revoke insert, update, delete, truncate, references, trigger on invites from authenticated;

alter table invites enable row level security;

create policy invites_select on invites
  for select to authenticated
  using (auth_role() = 'staff');

alter table profiles add column consented_at timestamptz;
