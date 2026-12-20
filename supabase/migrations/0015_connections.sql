-- 0015: evidence intake, P3: per-team source connections (Granola first), their
-- encrypted secrets, webhook replay protection, the per-item dedupe hash, the
-- founder-facing status function and the all-teams usage counter for the caps.
--
-- Rules (design doc 2026-12-20-evidence-intake-design.md, "Secrets (D8)", "Consent per
-- source (D7)", "Sync and scheduling (D9)", "New adminClient() paths"):
--   * Every table here is service role only: RLS on, NO policies, every grant revoked
--     from anon and authenticated. The only writers are the server modules listed in
--     AGENTS.md rule 1 (connections module, Granola webhook route, intake sweep, Granola
--     sync), each after its own checks (session + founder role + team, or a verified
--     webhook signature, or CRON_SECRET).
--   * Founders see their own team's connections through intake_connection_status(), a
--     security definer function returning a fixed, secret-free column set (like
--     team_access_log in 0007). Staff, keshif and reviewers get nothing from it, even
--     if someone adds them to team_members: a connection is the founder's own business.
--   * No secret is ever stored in plain text. intake_secrets holds AES-256-GCM
--     ciphertext made in the app (src/lib/intake/secrets.ts), bound to (team, source,
--     purpose); the key lives only in Vercel Production (INTAKE_ENCRYPTION_KEY).

-- ---------------------------------------------------------------------------
-- intake_connections
-- ---------------------------------------------------------------------------

create table intake_connections (
  -- Also the per-connection path segment of the webhook URL
  -- (/api/webhooks/granola/<id>). Not a secret: the signature authenticates. A
  -- reconnect makes a new row, so an old endpoint URL never matches again.
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  source text not null check (source in ('granola', 'github', 'email')),
  status text not null check (status in ('connected', 'error', 'disconnected')),
  -- Versioned consent (D7): which text the founder agreed to, who, when.
  consent_version text check (consent_version ~ '^[a-z]+-v[0-9]{1,3}$'),
  consented_by uuid references profiles (id) on delete set null,
  consented_at timestamptz,
  -- Set on disconnect: the consent is withdrawn from that moment.
  revoked_by uuid references profiles (id) on delete set null,
  revoked_at timestamptz,
  -- Sweep cursor (Granola: an updated_after timestamp). Advanced only after the items
  -- before it are stored.
  cursor text check (length(cursor) <= 200),
  -- Non-secret settings: Granola folder id and name, webhook endpoint id.
  settings jsonb not null default '{}'::jsonb,
  last_sync_at timestamptz,
  -- Short machine code only (granola_auth, webhook_delete_failed ...), never a provider message.
  last_error_code text check (last_error_code ~ '^[a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now(),

  constraint intake_connections_one_per_source unique (team_id, source),
  constraint intake_connections_settings_object check (jsonb_typeof(settings) = 'object'),
  -- Belt and braces: a secret-looking key can never be parked in settings.
  constraint intake_connections_settings_no_secrets check (
    not (settings ?| array['api_key', 'apiKey', 'key', 'secret', 'signing_secret', 'signingSecret', 'token', 'password'])
  ),
  constraint intake_connections_consent_whole check (
    status = 'disconnected'
    or (consent_version is not null and consented_at is not null)
  )
);

revoke all on intake_connections from anon;
revoke all on intake_connections from authenticated;
alter table intake_connections enable row level security;
-- No policies: founders read through intake_connection_status() only.

-- ---------------------------------------------------------------------------
-- intake_secrets: service role only. No policies, no grants.
-- ---------------------------------------------------------------------------

create table intake_secrets (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  source text not null check (source in ('granola', 'github', 'email')),
  -- api_key, webhook_secret. Part of the encryption's associated data.
  purpose text not null check (purpose ~ '^[a-z_]{1,40}$'),
  -- "v1:<iv>:<tag>:<ciphertext>" from secrets.ts. Never plaintext.
  ciphertext text not null check (ciphertext ~ '^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]*$'),
  key_id text not null check (key_id ~ '^[0-9a-f]{16}$'),
  created_at timestamptz not null default now(),
  constraint intake_secrets_one_per_purpose unique (team_id, source, purpose)
);

revoke all on intake_secrets from anon;
revoke all on intake_secrets from authenticated;
alter table intake_secrets enable row level security;

-- ---------------------------------------------------------------------------
-- intake_webhook_events: replay protection. One row per verified delivery id
-- (Standard Webhooks `webhook-id`; later X-GitHub-Delivery and svix-id). A retry of
-- the same delivery finds its row and does nothing. Pruned by the intake sweep after
-- 7 days (Granola retries for 4). Ids only, never payload content.
-- ---------------------------------------------------------------------------

create table intake_webhook_events (
  source text not null check (source in ('granola', 'github', 'email')),
  event_id text not null check (length(event_id) between 1 and 200),
  connection_id uuid references intake_connections (id) on delete cascade,
  received_at timestamptz not null default now(),
  primary key (source, event_id)
);

create index on intake_webhook_events (received_at);

revoke all on intake_webhook_events from anon;
revoke all on intake_webhook_events from authenticated;
alter table intake_webhook_events enable row level security;

-- ---------------------------------------------------------------------------
-- intake_items: the last content hash processed per source item, whatever the
-- outcome (drafts made, sorted irrelevant, nothing to extract). A webhook and a sweep
-- seeing the same unchanged note make one model call at most. A hash, never content (D4).
-- ---------------------------------------------------------------------------

create table intake_items (
  team_id uuid not null references teams (id) on delete cascade,
  source text not null check (source in ('granola', 'github', 'email')),
  source_item_id text not null check (length(source_item_id) between 1 and 200),
  source_hash text not null check (source_hash ~ '^[0-9a-f]{64}$'),
  processed_at timestamptz not null default now(),
  primary key (team_id, source, source_item_id)
);

revoke all on intake_items from anon;
revoke all on intake_items from authenticated;
alter table intake_items enable row level security;

-- ---------------------------------------------------------------------------
-- intake_connection_status(p_team): the founder's one narrow door.
-- Founders of p_team only; everyone else gets zero rows (not an error), so the page
-- code is the same for every caller. Never returns a cursor, an endpoint id, a
-- secret or any id.
-- ---------------------------------------------------------------------------

create function intake_connection_status(p_team uuid)
returns table (
  source text,
  status text,
  consent_version text,
  consented_at timestamptz,
  last_sync_at timestamptz,
  last_error_code text,
  folder_name text
)
language sql
stable
security definer
set search_path = public
as $$
  select c.source, c.status, c.consent_version, c.consented_at, c.last_sync_at, c.last_error_code,
         left(c.settings ->> 'folder_name', 200)
  from public.intake_connections c
  where c.team_id = intake_connection_status.p_team
    and auth.uid() is not null
    and public.is_team_member(intake_connection_status.p_team)
    and coalesce(public.auth_role() = 'founder', false)
  order by c.source
$$;

revoke execute on function intake_connection_status(uuid) from public, anon;
grant execute on function intake_connection_status(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- intake_usage_global_today(): sort and extract calls across ALL teams for the
-- Pacific day containing p_at, for the global caps (INTAKE_*_CAP_GLOBAL_DAY). Service
-- role only: one team's founders have no business knowing the cohort's usage.
-- ---------------------------------------------------------------------------

create function intake_usage_global_today(p_at timestamptz default now())
returns table (sort_calls int, extract_calls int)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(r.sort_calls), 0)::int, coalesce(sum(r.extract_calls), 0)::int
  from public.intake_runs r
  where r.started_at >= (((p_at at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles')
    and r.started_at < ((((p_at at time zone 'America/Los_Angeles')::date) + 1)::timestamp at time zone 'America/Los_Angeles')
$$;

revoke execute on function intake_usage_global_today(timestamptz) from public, anon, authenticated;
grant execute on function intake_usage_global_today(timestamptz) to service_role;
