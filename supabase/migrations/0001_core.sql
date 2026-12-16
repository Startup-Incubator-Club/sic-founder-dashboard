-- Core schema. RLS is added in 0002.

create type app_role as enum ('founder', 'staff', 'keshif', 'reviewer');
create type metric_stage as enum ('acquisition', 'onboarding', 'use', 'repeat');
create type decision_outcome as enum ('persist', 'pivot', 'stop');
create type advice_followed as enum ('followed', 'partly', 'ignored', 'none_shown');

create table profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role app_role not null,
  name text not null,
  email text not null
);

create table teams (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  tier int not null default 1,
  llc_formed boolean not null default false,
  showcase_notes text
);

create table team_members (
  team_id uuid not null references teams (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  primary key (team_id, user_id)
);

create table conflicts (
  reviewer_id uuid not null references profiles (id) on delete cascade,
  team_id uuid not null references teams (id) on delete cascade,
  primary key (reviewer_id, team_id)
);

create table interviews (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  held_on date not null,
  person text not null,
  notes text,
  quotes text,
  assumption text
);

create table experiments (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  hypothesis text not null,
  test text,
  success_bar text,
  status text not null default 'open' check (status in ('open', 'done')),
  result text,
  data text,
  created_at timestamptz not null default now()
);

create table metric_points (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  metric text not null,
  stage metric_stage not null,
  value numeric not null,
  period_start date not null,
  source text not null default 'typed'
    check (source in ('typed', 'csv') or source like 'integration:%')
);

create table decisions (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  experiment_id uuid references experiments (id) on delete set null,
  outcome decision_outcome not null,
  reason text,
  advice_followed advice_followed,
  created_at timestamptz not null default now()
);

create table spend_entries (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  amount_cents int not null,
  what text not null,
  outcome_bought text
);

create index on team_members (user_id);
create index on interviews (team_id);
create index on experiments (team_id);
create index on metric_points (team_id, period_start);
create index on decisions (team_id);
create index on spend_entries (team_id);
