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
    (auth.uid() is null or public.can_see_team(github_counts_shared.p_team))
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
