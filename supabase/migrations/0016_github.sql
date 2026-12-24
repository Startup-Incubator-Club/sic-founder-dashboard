-- 0016: evidence intake, P4: the GitHub App. Installations and weekly counts.
--
-- Rules (design doc 2026-12-20-evidence-intake-design.md, "Sources > GitHub App",
-- "Roles and visibility", "Consent per source (D7)", "New adminClient() paths"; D1):
--   * github_installations is service role only: RLS on, NO policies, every grant revoked.
--     It holds ids only (installation, account, repos) and the account login. Never a
--     token: installation tokens are minted per run and user tokens are used once in the
--     install callback, then dropped. Writers: the install callback (after the signed
--     state, the session's team and GET /user/installations all check out), the GitHub
--     webhook route (after the signature check) and the GitHub sync.
--   * github_weekly_counts holds numbers only (no titles, no commit counts, no model).
--     Readable by founders of the team, and by staff and keshif ONLY while the team's
--     GitHub connection records that the founder agreed to share the counts
--     (intake_connections.settings.share_counts_with_staff, set at connect under consent
--     github-v1). This is the D1 exception: numbers, not drafts, shared by agreement.
--     Reviewers do not read them: the consent text names SIC staff and the Keshif
--     partner only (design doc, GitHub App, open item G1). Clients never write; the service role
--     does. Deleted on disconnect.

-- ---------------------------------------------------------------------------
-- github_installations
-- ---------------------------------------------------------------------------

create table github_installations (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  -- An installation belongs to one team at a time.
  installation_id bigint not null unique check (installation_id > 0),
  account_id bigint not null check (account_id > 0),
  account_login text not null check (account_login ~ '^[A-Za-z0-9-]{1,39}$'),
  -- Repositories the founder chose at install time, kept current by the
  -- installation_repositories webhook and by each sync. Ids only, never names or code.
  repo_ids bigint[] not null default '{}' check (cardinality(repo_ids) <= 1000),
  created_at timestamptz not null default now(),
  -- Set when GitHub reports the installation deleted or suspended.
  removed_at timestamptz
);

create index on github_installations (team_id);

revoke all on github_installations from anon;
revoke all on github_installations from authenticated;
alter table github_installations enable row level security;
-- No policies: founders see a summary through github_installation_summary() only.

-- ---------------------------------------------------------------------------
-- github_counts_shared(p_team): has the team's founder agreed to share weekly counts
-- with staff and keshif, and is that connection still live? Security definer because
-- intake_connections has no client grants. Callers who cannot see the team get false.
-- ---------------------------------------------------------------------------

create function github_counts_shared(p_team uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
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

revoke execute on function github_counts_shared(uuid) from public, anon;
grant execute on function github_counts_shared(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- github_weekly_counts
-- ---------------------------------------------------------------------------

create table github_weekly_counts (
  team_id uuid not null references teams (id) on delete cascade,
  -- Monday of the ISO week, Pacific.
  week_start date not null check (extract(isodow from week_start) = 1),
  merged_prs int not null default 0 check (merged_prs between 0 and 100000),
  production_deployments int not null default 0 check (production_deployments between 0 and 100000),
  active_days int not null default 0 check (active_days between 0 and 7),
  issues_closed int not null default 0 check (issues_closed between 0 and 100000),
  -- Newest Pacific date in the week with any of the above; used by the "stalled" rule.
  last_active_on date,
  updated_at timestamptz not null default now(),
  primary key (team_id, week_start),
  constraint github_weekly_counts_last_active_in_week check (
    last_active_on is null or (last_active_on >= week_start and last_active_on < week_start + 7)
  ),
  constraint github_weekly_counts_active_days_whole check (
    (active_days = 0) = (last_active_on is null)
  )
);

revoke all on github_weekly_counts from anon;
revoke all on github_weekly_counts from authenticated;
grant select on github_weekly_counts to authenticated;
alter table github_weekly_counts enable row level security;

create policy github_weekly_counts_founder_select on github_weekly_counts
  for select to authenticated
  using (is_team_member(team_id) and auth_role() = 'founder');

create policy github_weekly_counts_shared_select on github_weekly_counts
  for select to authenticated
  using (auth_role() in ('staff', 'keshif') and github_counts_shared(team_id));

-- ---------------------------------------------------------------------------
-- github_installation_summary(p_team): the founder's narrow view of their own
-- installations for the Connections page. Founders of p_team only; everyone else
-- gets zero rows. Account login and repo count only.
-- ---------------------------------------------------------------------------

create function github_installation_summary(p_team uuid)
returns table (account_login text, repo_count int, removed boolean)
language sql
stable
security definer
set search_path = public
as $$
  select g.account_login, cardinality(g.repo_ids), g.removed_at is not null
  from public.github_installations g
  where g.team_id = github_installation_summary.p_team
    and auth.uid() is not null
    and public.is_team_member(github_installation_summary.p_team)
    and coalesce(public.auth_role() = 'founder', false)
  order by g.created_at
$$;

revoke execute on function github_installation_summary(uuid) from public, anon;
grant execute on function github_installation_summary(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- github_sync_state: one row per team, timestamps only (service role only).
-- Webhook recounts are debounced against it, and github_write_counts() refuses to
-- let a recount that started earlier overwrite counts written by one that started
-- later (recounts can finish out of order). Disconnect moves written_started_at to
-- the disconnect time, so a recount still in flight then cannot write afterwards.
-- ---------------------------------------------------------------------------

create table github_sync_state (
  team_id uuid primary key references teams (id) on delete cascade,
  -- Newest recount that claimed a start.
  last_started_at timestamptz,
  -- Newest recount that wrote its counts.
  last_finished_at timestamptz,
  -- Start time of the recount whose counts are stored (the fence).
  written_started_at timestamptz
);

revoke all on github_sync_state from anon;
revoke all on github_sync_state from authenticated;
alter table github_sync_state enable row level security;
-- No policies: service role only.

-- Claims a recount start for p_team at p_started. With p_min_gap_seconds > 0 (webhook
-- recounts) it refuses when another recount started, or one finished, within that many
-- seconds before p_started. Returns whether the caller may go ahead.
create function github_claim_sync(p_team uuid, p_started timestamptz, p_min_gap_seconds int)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  s public.github_sync_state;
  gap interval := make_interval(secs => greatest(coalesce(p_min_gap_seconds, 0), 0));
begin
  insert into public.github_sync_state (team_id) values (p_team) on conflict (team_id) do nothing;
  select * into s from public.github_sync_state where team_id = p_team for update;
  if p_min_gap_seconds > 0 and (
    (s.last_started_at is not null and s.last_started_at > p_started - gap)
    or (s.last_finished_at is not null and s.last_finished_at > p_started - gap)
  ) then
    return false;
  end if;
  update public.github_sync_state
    set last_started_at = greatest(coalesce(last_started_at, p_started), p_started)
    where team_id = p_team;
  return true;
end
$$;

revoke execute on function github_claim_sync(uuid, timestamptz, int) from public, anon, authenticated;
grant execute on function github_claim_sync(uuid, timestamptz, int) to service_role;

-- Writes one recount's weeks in one transaction: upserts p_rows, then deletes the
-- weeks from p_from on that are not in p_rows (an item can leave a week). Nothing
-- changes when the connection is no longer live, or when a recount that started
-- later has already written. Returns whether it wrote.
create function github_write_counts(
  p_team uuid,
  p_started timestamptz,
  p_finished timestamptz,
  p_from date,
  p_rows jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  s public.github_sync_state;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'p_rows must be an array' using errcode = '22023';
  end if;
  insert into public.github_sync_state (team_id) values (p_team) on conflict (team_id) do nothing;
  select * into s from public.github_sync_state where team_id = p_team for update;
  if s.written_started_at is not null and s.written_started_at > p_started then
    return false;
  end if;
  -- The team's live GitHub connection, locked FOR SHARE: github_clear_team (FOR UPDATE on
  -- the same row) either ran first, and nothing is written, or waits for this write to
  -- commit and then deletes it. A disconnect is never undone by a recount in flight.
  perform 1 from public.intake_connections c
    where c.team_id = p_team and c.source = 'github' and c.status <> 'disconnected'
    for share;
  if not found then
    return false;
  end if;

  insert into public.github_weekly_counts
    (team_id, week_start, merged_prs, production_deployments, active_days, issues_closed, last_active_on, updated_at)
  select p_team, r.week_start, r.merged_prs, r.production_deployments, r.active_days, r.issues_closed,
         r.last_active_on, p_finished
  from jsonb_to_recordset(p_rows) as r(
    week_start date, merged_prs int, production_deployments int, active_days int, issues_closed int,
    last_active_on date
  )
  on conflict (team_id, week_start) do update set
    merged_prs = excluded.merged_prs,
    production_deployments = excluded.production_deployments,
    active_days = excluded.active_days,
    issues_closed = excluded.issues_closed,
    last_active_on = excluded.last_active_on,
    updated_at = excluded.updated_at;

  delete from public.github_weekly_counts c
  where c.team_id = p_team
    and c.week_start >= p_from
    and c.week_start not in (
      select (e ->> 'week_start')::date from jsonb_array_elements(p_rows) e where e ? 'week_start'
    );

  update public.github_sync_state
    set written_started_at = p_started,
        last_finished_at = greatest(coalesce(last_finished_at, p_finished), p_finished)
    where team_id = p_team;
  return true;
end
$$;

revoke execute on function github_write_counts(uuid, timestamptz, timestamptz, date, jsonb) from public, anon, authenticated;
grant execute on function github_write_counts(uuid, timestamptz, timestamptz, date, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- github_clear_team(p_team, p_by, p_code, p_at): disconnect (D7), in ONE transaction.
-- Locks the team's live GitHub connection FOR UPDATE (if any) and marks it disconnected
-- (revoked_by/at, cursor and settings cleared, last_error_code = p_code). The row stays
-- as the consent record; a reconnect inserts a new one. Then deletes the team's weekly
-- counts, installation ids, pending GitHub drafts and per-item hashes, and moves the
-- write fence to p_at so a recount that started earlier cannot write afterwards.
-- Replay ids (intake_webhook_events, connection_id null for GitHub) are KEPT: the sweep
-- prunes them after 7 days, so a captured delivery id cannot be replayed after a
-- reconnect. Returns whether a live connection was disconnected. Service role only.
-- ---------------------------------------------------------------------------

create function github_clear_team(p_team uuid, p_by uuid, p_code text, p_at timestamptz default now())
returns boolean
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  conn_id uuid;
  at timestamptz := coalesce(p_at, now());
begin
  select c.id into conn_id
    from public.intake_connections c
    where c.team_id = p_team and c.source = 'github' and c.status <> 'disconnected'
    for update;

  if conn_id is not null then
    update public.intake_connections
      set status = 'disconnected',
          cursor = null,
          settings = '{}'::jsonb,
          revoked_by = p_by,
          revoked_at = at,
          last_error_code = p_code
      where id = conn_id;
  end if;

  delete from public.github_weekly_counts w where w.team_id = p_team;
  delete from public.github_installations g where g.team_id = p_team;
  delete from public.intake_drafts d where d.team_id = p_team and d.source = 'github' and d.status = 'pending';
  delete from public.intake_items i where i.team_id = p_team and i.source = 'github';

  insert into public.github_sync_state (team_id, written_started_at) values (p_team, at)
  on conflict (team_id) do update
    set written_started_at = greatest(coalesce(github_sync_state.written_started_at, excluded.written_started_at), excluded.written_started_at);
  return conn_id is not null;
end
$$;

revoke execute on function github_clear_team(uuid, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function github_clear_team(uuid, uuid, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- github_install_states: single-use install `state`. The callback records the state's
-- nonce the first time it is used; a replayed callback with the same state hits the
-- primary key (23505) and is refused. Expired rows are pruned by the callback itself.
-- Service role only: RLS on, no policies, every grant revoked.
-- ---------------------------------------------------------------------------

create table github_install_states (
  nonce text primary key check (nonce ~ '^[A-Za-z0-9_-]{16,64}$'),
  profile_id uuid not null references profiles (id) on delete cascade,
  used_at timestamptz not null default now(),
  -- The state's own expiry; the row is useless after it (an expired state is refused anyway).
  expires_at timestamptz not null
);

create index on github_install_states (expires_at);

revoke all on github_install_states from anon;
revoke all on github_install_states from authenticated;
alter table github_install_states enable row level security;
-- No policies: service role only.
