-- 0015: evidence intake, P3: per-team source connections (Granola first), their
-- encrypted secrets, webhook replay protection, the per-item dedupe hash, the
-- founder-facing status function, and the two service-role functions that keep a
-- disconnect final (intake_store_item, intake_disconnect). The daily caps are not here:
-- every model call reserves through intake_reserve() / intake_finish_run() (0014), the
-- one source of truth for per-team and global usage.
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
  -- reconnect makes a NEW row, so an old endpoint URL never matches again, and the old
  -- row stays as the consent record (who agreed to which version when, who withdrew
  -- it when). At most one row per (team, source) is live: see the partial unique
  -- index below.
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

-- One live connection per team and source; any number of disconnected ones (history, D7).
create unique index intake_connections_one_live on intake_connections (team_id, source)
  where status <> 'disconnected';
create index on intake_connections (team_id, source, created_at desc);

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
--
-- Unique per (source, connection_id, event_id), with NULLs NOT distinct:
--   * Granola passes the connection id. A Standard Webhooks `webhook-id` is the
--     MESSAGE id, shared by every endpoint the message goes to, so two connections
--     receiving the same note event must not dedupe each other.
--   * Sources with one endpoint for the whole hub and globally unique delivery ids
--     (GitHub X-GitHub-Delivery, Resend svix-id) pass connection_id = null, and null
--     counts as one value, so a replay is still caught.
-- Insert and treat 23505 as "duplicate".
-- ---------------------------------------------------------------------------

create table intake_webhook_events (
  id bigint generated always as identity primary key,
  source text not null check (source in ('granola', 'github', 'email')),
  event_id text not null check (length(event_id) between 1 and 256),
  connection_id uuid references intake_connections (id) on delete cascade,
  received_at timestamptz not null default now(),
  constraint intake_webhook_events_once unique nulls not distinct (source, connection_id, event_id)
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
-- code is the same for every caller. One row per source: the live connection, or, when
-- there is none, the most recent disconnected one (so the page can say "our webhook may
-- still be registered at Granola" after a disconnect whose provider-side delete failed).
-- Never returns a cursor, an endpoint id, a secret or any id.
-- ---------------------------------------------------------------------------

create function intake_connection_status(p_team uuid)
returns table (
  source text,
  status text,
  consent_version text,
  consented_at timestamptz,
  revoked_at timestamptz,
  last_sync_at timestamptz,
  last_error_code text,
  folder_name text
)
language sql
stable
security definer
set search_path = public
as $$
  select distinct on (c.source)
         c.source, c.status, c.consent_version, c.consented_at, c.revoked_at, c.last_sync_at,
         c.last_error_code, left(c.settings ->> 'folder_name', 200)
  from public.intake_connections c
  where c.team_id = intake_connection_status.p_team
    and auth.uid() is not null
    and public.is_team_member(intake_connection_status.p_team)
    and coalesce(public.auth_role() = 'founder', false)
  order by c.source, (c.status <> 'disconnected') desc, c.created_at desc, c.id
$$;

revoke execute on function intake_connection_status(uuid) from public, anon;
grant execute on function intake_connection_status(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- intake_store_item(p_connection, p_item, p_hash, p_drafts, p_replace_pending)
--
-- The ONLY way a source sync stores what it extracted from one item. In one
-- transaction it:
--   1. locks the connection row (FOR SHARE) and requires it to be live (status <>
--      'disconnected'). A disconnect (intake_disconnect, FOR UPDATE on the same row)
--      therefore either happened before, and nothing is stored (stored = false), or
--      waits until this commits and then deletes what was stored. A disconnect can
--      never be undone by a sync that was already running.
--   2. with p_replace_pending, deletes the item's earlier PENDING drafts (the item was
--      edited before the founder acted, or now yields nothing). Confirmed and discarded
--      drafts are never touched.
--   3. inserts p_drafts (a json array of {kind, ordinal, proposed, quotes, flags}) for
--      the connection's own team and source, created_by null, skipping any that exist.
--      The 200-pending cap (54000) rolls the whole call back.
--   4. records p_hash as the item's last processed content (intake_items).
-- Team and source always come from the connection row, never from the caller.
-- Service role only.
-- ---------------------------------------------------------------------------

create function intake_store_item(
  p_connection uuid,
  p_item text,
  p_hash text,
  p_drafts jsonb default '[]'::jsonb,
  p_replace_pending boolean default false
)
returns table (stored boolean, inserted int)
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  c record;
  n int := 0;
begin
  if p_drafts is null or jsonb_typeof(p_drafts) <> 'array' or jsonb_array_length(p_drafts) > 50 then
    raise exception 'p_drafts must be an array of at most 50 drafts' using errcode = '22023';
  end if;
  select id, team_id, source into c
    from public.intake_connections
    where id = p_connection and status <> 'disconnected'
    for share;
  if not found then
    return query select false, 0;
    return;
  end if;

  if p_replace_pending then
    delete from public.intake_drafts d
      where d.team_id = c.team_id and d.source = c.source and d.source_item_id = p_item
        and d.status = 'pending';
  end if;

  insert into public.intake_drafts (team_id, kind, source, source_item_id, ordinal, source_hash, proposed, quotes, flags, created_by)
    select c.team_id, x.kind, c.source, p_item, x.ordinal, p_hash, x.proposed,
           coalesce(x.quotes, '{}'), coalesce(x.flags, '{}'), null
    from jsonb_to_recordset(p_drafts) as x(kind text, ordinal smallint, proposed jsonb, quotes text[], flags text[])
  on conflict (team_id, source, source_item_id, kind, ordinal) do nothing;
  get diagnostics n = row_count;

  insert into public.intake_items (team_id, source, source_item_id, source_hash, processed_at)
    values (c.team_id, c.source, p_item, p_hash, now())
  on conflict (team_id, source, source_item_id)
    do update set source_hash = excluded.source_hash, processed_at = excluded.processed_at;

  return query select true, n;
end;
$$;

revoke execute on function intake_store_item(uuid, text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function intake_store_item(uuid, text, text, jsonb, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- intake_disconnect(p_connection, p_by, p_webhook_removed, p_at): withdraws consent
-- and deletes what the connection left behind, in ONE transaction, after the app has
-- already tried to revoke at the provider (Granola webhook deleted first, D7):
--   * the row is locked FOR UPDATE and marked disconnected (revoked_by/at, cursor and
--     settings cleared; last_error_code = 'webhook_delete_failed' when the provider
--     delete failed, which the Connections page keeps showing);
--   * the team's secrets for that source;
--   * the team's PENDING drafts from that source (confirmed entries and the stubs of
--     resolved drafts stay, design doc Q7);
--   * per-item hashes and the connection's replay ids.
-- Returns the number of pending drafts deleted, or null when the connection was not
-- live (already disconnected, or no such row). Service role only; the connections
-- module calls it after checking the session (founder of this team).
-- ---------------------------------------------------------------------------

create function intake_disconnect(p_connection uuid, p_by uuid, p_webhook_removed boolean, p_at timestamptz default now())
returns int
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  c record;
  n int := 0;
begin
  select id, team_id, source into c
    from public.intake_connections
    where id = p_connection and status <> 'disconnected'
    for update;
  if not found then
    return null;
  end if;

  update public.intake_connections
    set status = 'disconnected',
        cursor = null,
        settings = '{}'::jsonb,
        revoked_by = p_by,
        revoked_at = coalesce(p_at, now()),
        last_error_code = case when p_webhook_removed then null else 'webhook_delete_failed' end
    where id = c.id;

  delete from public.intake_secrets s where s.team_id = c.team_id and s.source = c.source;
  delete from public.intake_drafts d
    where d.team_id = c.team_id and d.source = c.source and d.status = 'pending';
  get diagnostics n = row_count;
  delete from public.intake_items i where i.team_id = c.team_id and i.source = c.source;
  delete from public.intake_webhook_events e where e.connection_id = c.id;
  return n;
end;
$$;

revoke execute on function intake_disconnect(uuid, uuid, boolean, timestamptz) from public, anon, authenticated;
grant execute on function intake_disconnect(uuid, uuid, boolean, timestamptz) to service_role;
