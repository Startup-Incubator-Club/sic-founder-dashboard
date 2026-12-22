-- Task 9: advisor cards and agent run log.
--
-- Rules:
--   * advisor_cards: AI advisor output shown to a team. Readable per can_see_team()
--     (the team's founders, staff, keshif, non-conflicted reviewers).
--   * agent_runs: one row per advisor call, for caps and debugging. Readable only by
--     non-founder roles that can_see_team().
--   * Neither table has any client write: only the service role writes.

create table advisor_cards (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  batch_id uuid not null, -- one runAdvisors call; same value as agent_runs.batch_id
  agent text not null check (agent in ('data_quality', 'experiment_coach', 'decision_advisor', 'gate_readiness')),
  claim text not null,
  reasoning text not null,
  confidence text not null check (confidence in ('low', 'medium', 'high')),
  cites jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table agent_runs (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  batch_id uuid not null,
  agent text not null check (agent in ('data_quality', 'experiment_coach', 'decision_advisor', 'gate_readiness')),
  trigger text not null check (trigger in ('new_data', 'daily')),
  model text not null,
  status text not null check (status in ('ok', 'error')),
  error text,
  cards_created int not null default 0,
  cards_discarded int not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz not null default now()
);

create index on advisor_cards (team_id, created_at desc);
create index on agent_runs (team_id, started_at);

revoke all on advisor_cards, agent_runs from anon;
revoke insert, update, delete, truncate, references, trigger on advisor_cards, agent_runs from authenticated;

alter table advisor_cards enable row level security;
alter table agent_runs enable row level security;

create policy advisor_cards_select on advisor_cards
  for select to authenticated using (can_see_team(team_id));

create policy agent_runs_select on agent_runs
  for select to authenticated
  using (auth_role() in ('staff', 'keshif', 'reviewer') and can_see_team(team_id));
