-- Task 11: gate submissions (frozen evidence), committee votes, decisions.
--
-- Rules:
--   * committee_members: the gate committee, at most 3 seats (trigger), each held by
--     a staff/keshif/reviewer profile. "Two of three" is counted over these seats.
--     Readable by staff/keshif/reviewer; seats are managed by the service role only.
--   * gate_submissions: readable per can_see_team(). No client writes: the server
--     reads the founder's evidence through their own RLS-scoped client, checks the
--     checklist, then inserts the frozen snapshot with the service role. Nobody
--     (service role included) may UPDATE a submission: the snapshot is frozen.
--   * gate_votes: a committee member inserts their own vote while they hold a seat,
--     can see the team, have no conflict on it, and no decision exists.
--     One vote per reviewer per submission (unique). Staff/keshif/reviewers who can
--     see the team read votes; the team's founders read them only after the decision.
--     Append-only: no client UPDATE/DELETE, and a trigger blocks UPDATE for everyone.
--   * gate_decisions: readable per can_see_team(). Written only by the service role
--     (finalize). Append-only like votes. A pass raises teams.tier in the same
--     statement (trigger), so a recorded pass can never leave the tier behind.
--
-- DELETE is not trigger-blocked (team cascades and test resets need it); clients
-- have neither privilege nor policy for it.

create table committee_members (
  user_id uuid primary key references profiles (id) on delete cascade,
  added_at timestamptz not null default now()
);

create table gate_submissions (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  tier int not null check (tier between 2 and 5),
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);

create table gate_votes (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references gate_submissions (id) on delete cascade,
  reviewer_id uuid not null references profiles (id),
  value text not null check (value in ('pass', 'sprint_again')),
  reasons text not null check (length(btrim(reasons, E' \t\r\n')) > 0),
  created_at timestamptz not null default now(),
  unique (submission_id, reviewer_id)
);

create table gate_decisions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique references gate_submissions (id) on delete cascade,
  result text not null check (result in ('pass', 'sprint_again')),
  decided_at timestamptz not null default now()
);

-- Lookups: a team's submissions by tier; votes by submission are served by the
-- unique (submission_id, reviewer_id) index, decisions by the unique submission_id.
create index on gate_submissions (team_id, tier);
create index on gate_votes (reviewer_id);

-- ---------------------------------------------------------------------------
-- Helper functions for policies
--
-- security definer: they read gate_submissions/gate_decisions/conflicts as the
-- owner, so policies do not recurse through RLS. Each answers only "may the
-- caller do X with this submission?", so calling them over RPC reveals nothing
-- the caller could not already SELECT.
-- ---------------------------------------------------------------------------

create function gate_can_see_submission(sub uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.gate_submissions s
    where s.id = gate_can_see_submission.sub and public.can_see_team(s.team_id)
  )
$$;

-- Holds a committee seat (and a committee role), can see the team, has no conflict
-- row on it (any role), and the submission is still undecided.
create function gate_can_vote(sub uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.auth_role() in ('staff', 'keshif', 'reviewer'), false)
    and exists (select 1 from public.committee_members m where m.user_id = auth.uid())
    and exists (
      select 1 from public.gate_submissions s
      where s.id = gate_can_vote.sub
        and public.can_see_team(s.team_id)
        and not exists (
          select 1 from public.conflicts c
          where c.reviewer_id = auth.uid() and c.team_id = s.team_id
        )
        and not exists (
          select 1 from public.gate_decisions d where d.submission_id = s.id
        )
    )
$$;

-- Committee members who can see the team; the team's own members once decided.
create function gate_can_read_votes(sub uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.gate_submissions s
    where s.id = gate_can_read_votes.sub
      and (
        (
          coalesce(public.auth_role() in ('staff', 'keshif', 'reviewer'), false)
          and public.can_see_team(s.team_id)
        )
        or (
          public.is_team_member(s.team_id)
          and exists (select 1 from public.gate_decisions d where d.submission_id = s.id)
        )
      )
  )
$$;

revoke execute on function gate_can_see_submission(uuid) from public, anon;
revoke execute on function gate_can_vote(uuid) from public, anon;
revoke execute on function gate_can_read_votes(uuid) from public, anon;
grant execute on function gate_can_see_submission(uuid) to authenticated, service_role;
grant execute on function gate_can_vote(uuid) to authenticated, service_role;
grant execute on function gate_can_read_votes(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Table privileges
-- ---------------------------------------------------------------------------

revoke all on committee_members, gate_submissions, gate_votes, gate_decisions from anon;
revoke truncate, references, trigger
  on committee_members, gate_submissions, gate_votes, gate_decisions
  from authenticated;

-- Service role only for writes.
revoke insert, update, delete on committee_members, gate_submissions, gate_decisions
  from authenticated;

-- Votes: INSERT of the four content columns only (id and created_at stay server
-- defaults, so a vote cannot be back-dated). No UPDATE/DELETE.
revoke insert, update, delete on gate_votes from authenticated;
grant insert (submission_id, reviewer_id, value, reasons) on gate_votes to authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table committee_members enable row level security;
alter table gate_submissions enable row level security;
alter table gate_votes enable row level security;
alter table gate_decisions enable row level security;

create policy committee_members_select on committee_members
  for select to authenticated
  using (auth_role() in ('staff', 'keshif', 'reviewer'));

create policy gate_submissions_select on gate_submissions
  for select to authenticated
  using (can_see_team(team_id));

create policy gate_votes_select on gate_votes
  for select to authenticated
  using (gate_can_read_votes(submission_id));

create policy gate_votes_insert on gate_votes
  for insert to authenticated
  with check (reviewer_id = auth.uid() and gate_can_vote(submission_id));

create policy gate_decisions_select on gate_decisions
  for select to authenticated
  using (gate_can_see_submission(submission_id));

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- Frozen / append-only for everyone, service role included.
create function gate_no_update() returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end;
$$;

revoke execute on function gate_no_update() from public, anon;

create trigger gate_submissions_no_update
  before update on gate_submissions
  for each row execute function gate_no_update();
create trigger gate_votes_no_update
  before update on gate_votes
  for each row execute function gate_no_update();
create trigger gate_decisions_no_update
  before update on gate_decisions
  for each row execute function gate_no_update();

-- At most 3 committee seats, each held by a committee role. The advisory lock
-- serialises concurrent seatings so two racing inserts cannot make a 4th seat.
create function committee_members_cap() returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('committee_members', 0));
  if not exists (
    select 1 from public.profiles p
    where p.id = new.user_id and p.role in ('staff', 'keshif', 'reviewer')
  ) then
    raise exception 'committee seats are for staff, keshif or reviewer profiles'
      using errcode = '23514';
  end if;
  if tg_op = 'INSERT' and (select count(*) from public.committee_members) >= 3 then
    raise exception 'the gate committee has 3 seats; remove a member first'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke execute on function committee_members_cap() from public, anon;

create trigger committee_members_cap
  before insert or update on committee_members
  for each row execute function committee_members_cap();

-- One undecided submission per team per tier. The advisory lock serialises
-- concurrent submits for a team, so two racing requests cannot both get in.
create function gate_submissions_one_open() returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('gate_submissions:' || new.team_id::text, 0));
  if exists (
    select 1 from public.gate_submissions s
    where s.team_id = new.team_id
      and s.tier = new.tier
      and not exists (select 1 from public.gate_decisions d where d.submission_id = s.id)
  ) then
    raise exception 'team already has a tier % submission waiting for the committee', new.tier
      using errcode = '23505';
  end if;
  return new;
end;
$$;

revoke execute on function gate_submissions_one_open() from public, anon;

create trigger gate_submissions_one_open
  before insert on gate_submissions
  for each row execute function gate_submissions_one_open();

-- A pass raises the team's tier to the submission's tier (never lowers it).
create function gate_decisions_apply_pass() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.result = 'pass' then
    update public.teams t
      set tier = greatest(t.tier, s.tier)
      from public.gate_submissions s
      where s.id = new.submission_id and t.id = s.team_id;
  end if;
  return new;
end;
$$;

revoke execute on function gate_decisions_apply_pass() from public, anon;

create trigger gate_decisions_apply_pass
  after insert on gate_decisions
  for each row execute function gate_decisions_apply_pass();
