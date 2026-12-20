-- 0014: automatic evidence intake, P1 data layer: drafts, sync log (intake_runs),
-- provenance, confirm. (0013 is signals. Nothing here depends on 0013, and 0013 does
-- not depend on this file: signals ship first and stay free of drafts.)
--
-- Rules:
--   * intake_drafts: machine-made (or chat/paste) proposals waiting for the founder.
--     Readable ONLY by founders who are members of the draft's team. Staff, keshif
--     and reviewers never read drafts, pending or resolved, even if someone adds
--     them to team_members. Nothing in a draft reaches the evidence tables, the
--     checklist, the advisors, the staff pages or a gate snapshot until confirmed.
--   * Founders may INSERT drafts only for source chat/paste (their own text, drafted
--     by the extraction module running in their server action through ctx.db).
--     granola/github/email drafts are written only by the service role (webhook and
--     sweep paths, which James signs off separately). So provenance for those three
--     sources is unforgeable; for chat/paste the founder wrote the input anyway.
--   * No client UPDATE on drafts at all. Confirm and discard go through the
--     security definer functions below, which wipe the draft's content (D4).
--     Founders may DELETE their team's unconfirmed drafts (disconnect, D7).
--   * Evidence tables gain provenance columns. A trigger refuses any client attempt
--     to set or change them; only confirm_draft (security definer, owner postgres)
--     and the service role write them. Typed rows keep null provenance.
--   * Minimal storage (D4): a draft keeps proposed fields, short verbatim quotes,
--     an opaque source item id and a content hash. On confirm or discard the fields
--     and quotes are wiped; a contentless stub stays so the same item is not drafted
--     again.

-- ---------------------------------------------------------------------------
-- Shape checks (pure functions; used by check constraints and by confirm_draft)
-- ---------------------------------------------------------------------------

-- The proposed/confirmed field names per kind. Names match the evidence table
-- columns (period_start, amount_cents), not the form field names (periodStart, amount).
create function intake_allowed_keys(kind text) returns text[]
language sql
immutable
set search_path = public
as $$
  select case intake_allowed_keys.kind
    when 'interview'  then array['held_on', 'person', 'notes', 'quotes', 'assumption']
    when 'experiment' then array['hypothesis', 'test', 'success_bar', 'data', 'result']
    when 'metric'     then array['metric', 'stage', 'value', 'period_start']
    when 'spend'      then array['amount_cents', 'what', 'outcome_bought']
  end
$$;

-- Shape only: an object, known keys, right JSON types, bounded text. Values may be
-- missing or null (a draft can be incomplete); confirm_draft checks completeness.
create function intake_fields_ok(kind text, f jsonb) returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  k text;
  t text;
begin
  if f is null or jsonb_typeof(f) <> 'object' then return false; end if;
  if intake_allowed_keys(kind) is null then return false; end if;
  for k in select jsonb_object_keys(f) loop
    if not (k = any (intake_allowed_keys(kind))) then return false; end if;
    t := jsonb_typeof(f -> k);
    if t = 'null' then continue; end if;
    if k = 'value' then
      if t <> 'number' then return false; end if;
    elsif k = 'amount_cents' then
      if t <> 'number' or (f ->> k)::numeric <> trunc((f ->> k)::numeric)
         or (f ->> k)::numeric < 0 or (f ->> k)::numeric > 100000000 then
        return false;
      end if;
    elsif k in ('held_on', 'period_start') then
      if t <> 'string' or (f ->> k) !~ '^\d{4}-\d{2}-\d{2}$' then return false; end if;
    elsif k = 'stage' then
      if t <> 'string' or (f ->> k) not in ('acquisition', 'onboarding', 'use', 'repeat') then
        return false;
      end if;
    else
      if t <> 'string' or length(f ->> k) > 20000 then return false; end if;
    end if;
  end loop;
  return true;
end;
$$;

-- Canonical form for comparing proposed vs confirmed: every allowed key present,
-- text trimmed, blank text = null, numbers as numbers. Same normalisation on both
-- sides, so "edited" means a real change, not whitespace.
create function intake_canonical(kind text, f jsonb) returns jsonb
language sql
immutable
set search_path = public
as $$
  select coalesce(jsonb_object_agg(
    k,
    case
      when jsonb_typeof(f -> k) = 'string'
        then coalesce(to_jsonb(nullif(btrim(f ->> k, E' \t\r\n'), '')), 'null'::jsonb)
      when f -> k is null then 'null'::jsonb
      else f -> k
    end
  ), '{}'::jsonb)
  from unnest(intake_allowed_keys(kind)) as k
$$;

-- At most 5 verbatim quotes, each 1 to 300 characters.
create function intake_quotes_ok(q text[]) returns boolean
language sql
immutable
set search_path = public
as $$
  select q is not null
    and coalesce(cardinality(q), 0) <= 5
    and not exists (select 1 from unnest(q) x where x is null or length(x) not between 1 and 300)
$$;

-- At most 8 flags, each a short machine code: what code changed on a draft, for the inbox to
-- show ("held_on_from_item_date", "period_start_not_in_source"). Never source text.
create function intake_flags_ok(f text[]) returns boolean
language sql
immutable
set search_path = public
as $$
  select f is not null
    and coalesce(cardinality(f), 0) <= 8
    and not exists (select 1 from unnest(f) x where x is null or x !~ '^[a-z_]{1,60}$')
$$;

-- ---------------------------------------------------------------------------
-- intake_drafts
-- ---------------------------------------------------------------------------

create table intake_drafts (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  kind text not null check (kind in ('interview', 'experiment', 'metric', 'spend')),
  source text not null check (source in ('chat', 'paste', 'granola', 'github', 'email')),
  -- Opaque id of the source item: a hub-made uuid for chat/paste, the provider's
  -- opaque id (Granola note id), or a hash (email Message-ID). Never a subject line,
  -- address, repo name or other content.
  source_item_id text not null check (length(source_item_id) between 1 and 200),
  -- Several drafts can come from one item (one email -> interview + spend).
  ordinal smallint not null default 0 check (ordinal between 0 and 49),
  -- sha256 hex of the normalised source text the draft came from. Lets the app skip
  -- a model call for content it has already drafted (same text re-pasted or
  -- forwarded twice). Not unique: advisory only.
  source_hash text check (source_hash ~ '^[0-9a-f]{64}$'),
  -- Proposed fields while pending; wiped (null) once resolved.
  proposed jsonb,
  -- Short verbatim excerpts shown in the inbox; wiped once resolved.
  quotes text[] not null default '{}',
  -- What code changed on the draft, shown on the inbox card so nothing is filled in silently:
  -- e.g. held_on_from_item_date (no date in the text, so the day it was sent was used).
  -- Machine codes only; wiped once resolved.
  flags text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'discarded')),
  -- How it was resolved. created/replaced_existing = confirmed; discarded/kept_existing = discarded.
  outcome text check (outcome in ('created', 'replaced_existing', 'kept_existing', 'discarded')),
  -- The evidence row it became (its table follows from kind). The FK lives on the
  -- evidence side (draft_id), so this is informational.
  confirmed_row_id uuid,
  -- Metric "replace" only: the value that was replaced, so the founder's own history
  -- shows it. Never visible to staff (drafts are founder-only).
  replaced_value numeric,
  created_by uuid default auth.uid() references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  resolved_by uuid references profiles (id) on delete set null,
  resolved_at timestamptz,

  constraint intake_drafts_item_key unique (team_id, source, source_item_id, kind, ordinal),
  constraint intake_drafts_fields_shape check (proposed is null or intake_fields_ok(kind, proposed)),
  constraint intake_drafts_quotes_ok check (intake_quotes_ok(quotes)),
  constraint intake_drafts_flags_ok check (intake_flags_ok(flags)),
  constraint intake_drafts_pending_has_fields check ((status = 'pending') = (proposed is not null)),
  constraint intake_drafts_resolution check (
    (status = 'pending' and outcome is null and resolved_at is null and confirmed_row_id is null)
    or (status = 'confirmed' and outcome in ('created', 'replaced_existing')
        and resolved_at is not null and confirmed_row_id is not null)
    or (status = 'discarded' and outcome in ('discarded', 'kept_existing')
        and resolved_at is not null and confirmed_row_id is null)
  ),
  constraint intake_drafts_resolved_wiped check (status = 'pending' or (cardinality(quotes) = 0 and cardinality(flags) = 0)),
  constraint intake_drafts_replaced_value check (replaced_value is null or outcome = 'replaced_existing')
);

create index on intake_drafts (team_id, status, created_at);
create index on intake_drafts (team_id, source_hash) where source_hash is not null;

-- A runaway feeder (or a scripted client) cannot flood an inbox: at most 200
-- pending drafts per team. Applies to every caller, service role included.
create function intake_drafts_pending_cap() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (select count(*) from public.intake_drafts d
      where d.team_id = new.team_id and d.status = 'pending') >= 200 then
    raise exception 'this team already has 200 drafts waiting; confirm or discard some first'
      using errcode = '54000';
  end if;
  return new;
end;
$$;

revoke execute on function intake_drafts_pending_cap() from public, anon;

create trigger intake_drafts_pending_cap
  before insert on intake_drafts
  for each row execute function intake_drafts_pending_cap();

-- ---------------------------------------------------------------------------
-- Provenance on the four evidence tables (decisions: none, there is no decision draft)
-- ---------------------------------------------------------------------------

alter table interviews
  add column import_source text check (import_source in ('chat', 'paste', 'granola', 'github', 'email')),
  add column import_ref text check (length(import_ref) between 1 and 200),
  add column draft_id uuid unique references intake_drafts (id) on delete set null,
  add column import_edited boolean,
  add column imported_at timestamptz,
  add column import_changed_at timestamptz,
  add constraint interviews_provenance_whole check (
    (import_source is null) = (import_ref is null)
    and (import_source is null) = (import_edited is null)
    and (import_source is null) = (imported_at is null)
    and (import_source is not null or (draft_id is null and import_changed_at is null))
  );

alter table experiments
  add column import_source text check (import_source in ('chat', 'paste', 'granola', 'github', 'email')),
  add column import_ref text check (length(import_ref) between 1 and 200),
  add column draft_id uuid unique references intake_drafts (id) on delete set null,
  add column import_edited boolean,
  add column imported_at timestamptz,
  add column import_changed_at timestamptz,
  add constraint experiments_provenance_whole check (
    (import_source is null) = (import_ref is null)
    and (import_source is null) = (import_edited is null)
    and (import_source is null) = (imported_at is null)
    and (import_source is not null or (draft_id is null and import_changed_at is null))
  );

alter table metric_points
  add column import_source text check (import_source in ('chat', 'paste', 'granola', 'github', 'email')),
  add column import_ref text check (length(import_ref) between 1 and 200),
  add column draft_id uuid unique references intake_drafts (id) on delete set null,
  add column import_edited boolean,
  add column imported_at timestamptz,
  add column import_changed_at timestamptz,
  add constraint metric_points_provenance_whole check (
    (import_source is null) = (import_ref is null)
    and (import_source is null) = (import_edited is null)
    and (import_source is null) = (imported_at is null)
    and (import_source is not null or (draft_id is null and import_changed_at is null))
  ),
  -- An imported point always says so in the existing source column too.
  add constraint metric_points_imported_source check (
    import_source is null or source = 'integration:' || import_source
  );

alter table spend_entries
  add column import_source text check (import_source in ('chat', 'paste', 'granola', 'github', 'email')),
  add column import_ref text check (length(import_ref) between 1 and 200),
  add column draft_id uuid unique references intake_drafts (id) on delete set null,
  add column import_edited boolean,
  add column imported_at timestamptz,
  add column import_changed_at timestamptz,
  add constraint spend_entries_provenance_whole check (
    (import_source is null) = (import_ref is null)
    and (import_source is null) = (import_edited is null)
    and (import_source is null) = (imported_at is null)
    and (import_source is not null or (draft_id is null and import_changed_at is null))
  );

-- Clients may never set or change provenance. Unlike lock_created_at (0004), this
-- RAISES rather than silently resetting, so a bug or an attack is loud.
-- When a client edits the content of an imported row, import_changed_at records it,
-- so "imported, not edited" can never sit on a row whose text the founder rewrote.
-- The service role, and security definer functions owned by postgres
-- (confirm_draft), pass: same test as lock_created_at.
create function lock_import_provenance() returns trigger
language plpgsql
set search_path = public
as $$
declare
  prov constant text[] := array[
    'import_source', 'import_ref', 'draft_id', 'import_edited', 'imported_at', 'import_changed_at'
  ];
  n jsonb;
  o jsonb;
  k text;
begin
  if coalesce(auth.role(), current_setting('request.jwt.claims', true)::json ->> 'role', '') = 'service_role'
     or current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;
  n := to_jsonb(new);
  if tg_op = 'INSERT' then
    foreach k in array prov loop
      if n -> k is not null and n -> k <> 'null'::jsonb then
        raise exception 'provenance columns are set only by confirm_draft' using errcode = '42501';
      end if;
    end loop;
    return new;
  end if;
  o := to_jsonb(old);
  foreach k in array prov loop
    if n -> k is distinct from o -> k then
      raise exception 'provenance columns are set only by confirm_draft' using errcode = '42501';
    end if;
  end loop;
  if old.import_source is not null and (n - prov) is distinct from (o - prov) then
    new.import_changed_at := now();
  end if;
  return new;
end;
$$;

revoke execute on function lock_import_provenance() from public, anon;

create trigger interviews_lock_import_provenance
  before insert or update on interviews
  for each row execute function lock_import_provenance();
create trigger experiments_lock_import_provenance
  before insert or update on experiments
  for each row execute function lock_import_provenance();
create trigger metric_points_lock_import_provenance
  before insert or update on metric_points
  for each row execute function lock_import_provenance();
create trigger spend_entries_lock_import_provenance
  before insert or update on spend_entries
  for each row execute function lock_import_provenance();

-- ---------------------------------------------------------------------------
-- confirm_draft / confirm_drafts / discard_drafts
--
-- The app validates first with the typed-form Zod schemas (log/schemas.ts and
-- pointSchema in ingest/manual.ts) and shows field errors. These functions then
-- re-check the essentials in SQL, because they are callable directly over RPC:
-- shape, required fields, date window, non-negative bounded cents.
-- ---------------------------------------------------------------------------

-- Text field, trimmed, blank = null.
create function intake_txt(f jsonb, k text) returns text
language sql
immutable
set search_path = public
as $$
  select nullif(btrim(f ->> k, E' \t\r\n'), '')
$$;

-- p_fields: the fields as the founder confirms them (null = exactly as proposed).
-- p_resolution: metric drafts only, needed only when a value already exists for the
--   same team/metric/stage/period: 'keep_existing' or 'replace'. Without it a
--   collision raises 23505 and nothing changes, so nothing is ever overwritten
--   silently and the app must show both values.
-- Returns the evidence row id (the existing row for keep_existing / replace).
create function confirm_draft(p_draft uuid, p_fields jsonb default null, p_resolution text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  d public.intake_drafts;
  f jsonb;
  edited boolean;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  new_id uuid;
  existing_id uuid;
  v_replaced numeric;
  v_outcome text := 'created';
  v_status text := 'confirmed';
  v_date date;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  select * into d from public.intake_drafts where id = p_draft for update;
  -- Same answer for "no such draft" and "not yours": existence is not leaked.
  if not found or not public.is_team_member(d.team_id)
     or coalesce(public.auth_role() <> 'founder', true) then
    raise exception 'draft not found' using errcode = '42501';
  end if;
  if d.status <> 'pending' then
    raise exception 'draft is already %', d.status using errcode = '55000';
  end if;

  if p_resolution is not null and (d.kind <> 'metric' or p_resolution not in ('keep_existing', 'replace')) then
    raise exception 'resolution must be keep_existing or replace, for metric drafts only' using errcode = '22023';
  end if;

  f := coalesce(p_fields, d.proposed);
  if not public.intake_fields_ok(d.kind, f) then
    raise exception 'fields do not match the % shape', d.kind using errcode = '22023';
  end if;
  -- Computed here from stored proposed vs submitted, never taken from the client.
  edited := public.intake_canonical(d.kind, f) is distinct from public.intake_canonical(d.kind, d.proposed);

  if d.kind = 'interview' then
    if intake_txt(f, 'held_on') is null or intake_txt(f, 'person') is null or intake_txt(f, 'notes') is null then
      raise exception 'interview needs held_on, person and notes' using errcode = '23502';
    end if;
    v_date := (f ->> 'held_on')::date;
    if v_date < date '2026-01-01' or v_date > v_today + 1 then
      raise exception 'date must be between 2026-01-01 and tomorrow' using errcode = '22008';
    end if;
    insert into public.interviews
      (team_id, held_on, person, notes, quotes, assumption,
       import_source, import_ref, draft_id, import_edited, imported_at)
    values
      (d.team_id, v_date, intake_txt(f, 'person'), intake_txt(f, 'notes'),
       intake_txt(f, 'quotes'), intake_txt(f, 'assumption'),
       d.source, d.source_item_id, d.id, edited, now())
    returning id into new_id;

  elsif d.kind = 'experiment' then
    if intake_txt(f, 'hypothesis') is null or intake_txt(f, 'test') is null
       or intake_txt(f, 'success_bar') is null then
      raise exception 'experiment needs hypothesis, test and success_bar' using errcode = '23502';
    end if;
    -- Same rule as CompletionInput: a result needs both what you saw and the result.
    if (intake_txt(f, 'data') is null) <> (intake_txt(f, 'result') is null) then
      raise exception 'experiment result needs both data and result' using errcode = '23502';
    end if;
    insert into public.experiments
      (team_id, hypothesis, test, success_bar, data, result, status,
       import_source, import_ref, draft_id, import_edited, imported_at)
    values
      (d.team_id, intake_txt(f, 'hypothesis'), intake_txt(f, 'test'), intake_txt(f, 'success_bar'),
       intake_txt(f, 'data'), intake_txt(f, 'result'),
       -- Same rule as completeExperiment: done only with both data and result.
       case when intake_txt(f, 'data') is not null and intake_txt(f, 'result') is not null
            then 'done' else 'open' end,
       d.source, d.source_item_id, d.id, edited, now())
    returning id into new_id;

  elsif d.kind = 'spend' then
    if intake_txt(f, 'what') is null or jsonb_typeof(f -> 'amount_cents') is distinct from 'number' then
      raise exception 'spend needs amount_cents and what' using errcode = '23502';
    end if;
    -- intake_fields_ok already bounds amount_cents to a whole 0..100000000.
    insert into public.spend_entries
      (team_id, amount_cents, what, outcome_bought,
       import_source, import_ref, draft_id, import_edited, imported_at)
    values
      (d.team_id, (f ->> 'amount_cents')::numeric::int, intake_txt(f, 'what'), intake_txt(f, 'outcome_bought'),
       d.source, d.source_item_id, d.id, edited, now())
    returning id into new_id;

  else -- metric
    if intake_txt(f, 'metric') is null or intake_txt(f, 'stage') is null
       or jsonb_typeof(f -> 'value') is distinct from 'number' or intake_txt(f, 'period_start') is null then
      raise exception 'metric needs metric, stage, value and period_start' using errcode = '23502';
    end if;
    v_date := (f ->> 'period_start')::date;
    if v_date < date '2026-01-01' or v_date > v_today + 1 then
      raise exception 'date must be between 2026-01-01 and tomorrow' using errcode = '22008';
    end if;
    insert into public.metric_points
      (team_id, metric, stage, value, period_start, source,
       import_source, import_ref, draft_id, import_edited, imported_at)
    values
      (d.team_id, intake_txt(f, 'metric'), (f ->> 'stage')::metric_stage, (f ->> 'value')::numeric, v_date,
       'integration:' || d.source,
       d.source, d.source_item_id, d.id, edited, now())
    on conflict (team_id, metric, stage, period_start) do nothing
    returning id into new_id;

    if new_id is null then
      select m.id, m.value into existing_id, v_replaced
        from public.metric_points m
        where m.team_id = d.team_id and m.metric = intake_txt(f, 'metric')
          and m.stage = (f ->> 'stage')::metric_stage and m.period_start = v_date
        for update;
      if existing_id is null then
        -- The colliding row was deleted between the insert and this read: nothing to keep or
        -- replace. Ask the founder to try again rather than failing a check constraint.
        raise exception 'the logged value changed while you were confirming; try again'
          using errcode = '40001';
      end if;
      if p_resolution is null then
        raise exception 'a value for this metric, stage and period already exists'
          using errcode = '23505', detail = existing_id::text;
      elsif p_resolution = 'keep_existing' then
        new_id := existing_id;
        v_status := 'discarded';
        v_outcome := 'kept_existing';
      else -- replace: explicit, never silent
        update public.metric_points
          set value = (f ->> 'value')::numeric,
              source = 'integration:' || d.source,
              import_source = d.source,
              import_ref = d.source_item_id,
              draft_id = d.id,
              import_edited = edited,
              imported_at = now(),
              import_changed_at = null
          where id = existing_id;
        new_id := existing_id;
        v_outcome := 'replaced_existing';
      end if;
    end if;
  end if;

  update public.intake_drafts
    set status = v_status,
        outcome = v_outcome,
        confirmed_row_id = case when v_status = 'confirmed' then new_id end,
        replaced_value = case when v_outcome = 'replaced_existing' then v_replaced end,
        proposed = null,
        quotes = '{}',
        flags = '{}',
        resolved_by = auth.uid(),
        resolved_at = now()
    where id = d.id;

  return new_id;
end;
$$;

-- Bulk confirm ("confirm all"): at most 50 items, each in its own subtransaction,
-- so one bad item does not undo the others. error_detail carries the existing row
-- id for a metric collision (23505), as confirm_draft's DETAIL does. p_items is a JSON array of
-- {"draft_id": uuid, "fields": object|null, "resolution": text|null}.
create function confirm_drafts(p_items jsonb)
returns table (draft_id uuid, row_id uuid, error_code text, error_message text, error_detail text)
language plpgsql
security definer
set search_path = public
as $$
declare
  it jsonb;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 50 then
    raise exception 'send an array of at most 50 drafts' using errcode = '22023';
  end if;
  for it in select value from jsonb_array_elements(p_items) loop
    draft_id := null;
    row_id := null;
    error_code := null;
    error_message := null;
    error_detail := null;
    begin
      -- The cast is inside the block: a malformed id fails that item only (22P02), not the batch.
      draft_id := (it ->> 'draft_id')::uuid;
      row_id := public.confirm_draft(
        draft_id,
        case when jsonb_typeof(it -> 'fields') = 'object' then it -> 'fields' end,
        it ->> 'resolution'
      );
    exception when others then
      error_code := sqlstate;
      error_message := sqlerrm;
      -- A metric collision (23505) carries the existing row id here.
      get stacked diagnostics error_detail = pg_exception_detail;
    end;
    return next;
  end loop;
end;
$$;

-- Discard: pending drafts of the caller's own team only. Wipes the content and
-- keeps a stub so the same item is not drafted again. Returns how many changed.
create function discard_drafts(p_ids uuid[])
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  if auth.uid() is null or coalesce(public.auth_role() <> 'founder', true) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.intake_drafts d
    set status = 'discarded',
        outcome = 'discarded',
        proposed = null,
        quotes = '{}',
        flags = '{}',
        resolved_by = auth.uid(),
        resolved_at = now()
    where d.id = any (p_ids)
      and d.status = 'pending'
      and public.is_team_member(d.team_id);
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke execute on function intake_allowed_keys(text) from public, anon;
revoke execute on function intake_fields_ok(text, jsonb) from public, anon;
revoke execute on function intake_canonical(text, jsonb) from public, anon;
revoke execute on function intake_quotes_ok(text[]) from public, anon;
revoke execute on function intake_flags_ok(text[]) from public, anon;
revoke execute on function intake_txt(jsonb, text) from public, anon;
revoke execute on function confirm_draft(uuid, jsonb, text) from public, anon;
revoke execute on function confirm_drafts(jsonb) from public, anon;
revoke execute on function discard_drafts(uuid[]) from public, anon;
-- The pure shape helpers run inside check constraints for the inserting role.
grant execute on function intake_allowed_keys(text) to authenticated, service_role;
grant execute on function intake_fields_ok(text, jsonb) to authenticated, service_role;
grant execute on function intake_canonical(text, jsonb) to authenticated, service_role;
grant execute on function intake_quotes_ok(text[]) to authenticated, service_role;
grant execute on function intake_flags_ok(text[]) to authenticated, service_role;
grant execute on function intake_txt(jsonb, text) to authenticated, service_role;
grant execute on function confirm_draft(uuid, jsonb, text) to authenticated, service_role;
grant execute on function confirm_drafts(jsonb) to authenticated, service_role;
grant execute on function discard_drafts(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- intake_drafts: privileges and RLS
-- ---------------------------------------------------------------------------

revoke all on intake_drafts from anon;
revoke all on intake_drafts from authenticated;
grant select, delete on intake_drafts to authenticated;
-- Insert only the content columns. status, outcome, created_by, created_at and the
-- resolution columns stay server defaults, so a client cannot insert a "confirmed" draft.
grant insert (team_id, kind, source, source_item_id, ordinal, source_hash, proposed, quotes, flags)
  on intake_drafts to authenticated;

alter table intake_drafts enable row level security;

-- Founders of the team only. auth_role() = 'founder' keeps drafts from staff even if
-- a staff profile is ever added to team_members.
create policy intake_drafts_select on intake_drafts
  for select to authenticated
  using (is_team_member(team_id) and auth_role() = 'founder');

create policy intake_drafts_insert on intake_drafts
  for insert to authenticated
  with check (
    is_team_member(team_id)
    and auth_role() = 'founder'
    and source in ('chat', 'paste')
    and created_by = auth.uid()
  );

-- Unconfirmed only: a confirmed stub is what an evidence row's draft_id points at.
create policy intake_drafts_delete on intake_drafts
  for delete to authenticated
  using (is_team_member(team_id) and auth_role() = 'founder' and status <> 'confirmed');

-- ---------------------------------------------------------------------------
-- intake_runs: the sync log (D10), and the HARD daily caps
--
-- One row per intake run: a chat message, a paste-in, a Granola note, an email, a
-- sweep item. Counts and a short error code only, never source content (D4).
--
-- It is also the cap counter, and the caps are hard: a run RESERVES its model calls
-- with intake_reserve() BEFORE any model call. intake_reserve() takes advisory locks
-- (the team's, then a global one), sums what today's rows already used, and inserts
-- the run row only when the reservation fits under both the per-team and the global
-- caps. Concurrent submissions queue on the lock, so N tabs or a script POSTing in
-- parallel can never get more than the cap. intake_finish_run() fills in the outcome.
--
--   * Readable only by founders who are members of the team (same rule as drafts).
--     Staff, keshif and reviewers read nothing, even if added to team_members.
--   * No client INSERT, UPDATE or DELETE at all. Founders write rows only through
--     intake_reserve / intake_finish_run, for chat/paste and their own team, so they
--     cannot forge counts (to hide usage, or to burn the global ceiling for others).
--     granola/github/email rows are written by the service role through the same
--     functions.
--   * What a row counts toward today's usage ("effective" counts, intake_runs_today):
--       - chat/paste rows, and any row still 'running': the larger of reserved and
--         reported calls. A founder can never report a call away. A 'running' row
--         whose finish never came (crash, timeout; "stale" after 10 minutes) counts in
--         full, so a failed finish is still counted.
--       - other finished rows (service role only): the reported calls, which
--         intake_finish_run bounds by the reservation (sort said "irrelevant", so the
--         reserved extract was never made).
--   * The chat allowance counts only chat/paste runs that reserved an extract call,
--     i.e. that reached the model. Empty, too long and duplicate texts are logged
--     with a reservation of 0 calls; capped refusals reserve nothing.
--   * The global ceiling sums every team's effective usage, each team's share
--     clamped at the per-team cap, so no one team (or forged row) can use it up.
--
-- The cap VALUES live in one place: intake_caps() below. src/lib/agents/limits.ts
-- mirrors them for display, and tests/db/intake-caps.test.ts fails if they differ.
-- They are never taken from a caller: an RPC caller cannot raise its own cap.
-- ---------------------------------------------------------------------------

create table intake_runs (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams (id) on delete cascade,
  source text not null check (source in ('chat', 'paste', 'granola', 'github', 'email')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  -- running: reserved, model call(s) may be in flight; ok: ran; error: failed
  -- (error_code says why); capped: refused by a cap, no model call, the item waits;
  -- skipped: nothing to do (already drafted, too long, empty, sorted none).
  status text not null check (status in ('running', 'ok', 'error', 'capped', 'skipped')),
  items_read int not null default 0 check (items_read between 0 and 10000),
  drafts_made int not null default 0 check (drafts_made between 0 and 10000),
  dropped int not null default 0 check (dropped between 0 and 10000),
  -- Calls reserved by intake_reserve() before any model call.
  sort_reserved int not null default 0 check (sort_reserved between 0 and 10000),
  extract_reserved int not null default 0 check (extract_reserved between 0 and 10000),
  -- Calls actually made, reported by intake_finish_run().
  sort_calls int not null default 0 check (sort_calls between 0 and 10000),
  extract_calls int not null default 0 check (extract_calls between 0 and 10000),
  -- A short machine code (quote_not_found, too_long, cap_team, llm_timeout ...), never
  -- source text, a subject line or a provider message.
  error_code text check (error_code ~ '^[a-z0-9_]{1,40}$'),
  constraint intake_runs_finished_after_start check (finished_at is null or finished_at >= started_at),
  constraint intake_runs_running_unfinished check (status <> 'running' or finished_at is null)
);

create index on intake_runs (team_id, started_at desc);
create index on intake_runs (started_at);

revoke all on intake_runs from anon;
revoke all on intake_runs from authenticated;
grant select on intake_runs to authenticated;

alter table intake_runs enable row level security;

create policy intake_runs_select on intake_runs
  for select to authenticated
  using (is_team_member(team_id) and auth_role() = 'founder');

-- The daily caps. The ONE place their values live (see the header above).
--   sort_team      INTAKE_SORT_CAP_PER_TEAM_DAY     sort calls per team per Pacific day
--   extract_team   INTAKE_EXTRACT_CAP_PER_TEAM_DAY  extract calls per team per Pacific day
--   chat_team      INTAKE_CHAT_CAP_PER_TEAM_DAY     chat/paste submissions that reach the model
--   sort_global    INTAKE_SORT_CAP_GLOBAL_DAY       sort calls per Pacific day, all teams
--   extract_global INTAKE_EXTRACT_CAP_GLOBAL_DAY    extract calls per Pacific day, all teams
-- AGENTS.md: check with James before raising any of these.
create function intake_caps()
returns table (sort_team int, extract_team int, chat_team int, sort_global int, extract_global int)
language sql
immutable
set search_path = public
as $$
  select 30, 6, 5, 200, 20
$$;

-- Internal: today's rows (Pacific day of p_at) with their effective counts, all teams.
-- Not granted to any client role; the definers below call it.
create function intake_runs_today(p_at timestamptz)
returns table (team_id uuid, source text, status text, sort_eff int, extract_eff int)
language sql
volatile
security definer
set search_path = public
as $$
  with day as (
    select ((p_at at time zone 'America/Los_Angeles')::date) as d
  )
  select r.team_id, r.source, r.status,
         case when r.status = 'running' or r.source in ('chat', 'paste')
              then greatest(r.sort_calls, r.sort_reserved) else r.sort_calls end,
         case when r.status = 'running' or r.source in ('chat', 'paste')
              then greatest(r.extract_calls, r.extract_reserved) else r.extract_calls end
  from public.intake_runs r, day
  where r.started_at >= (day.d::timestamp at time zone 'America/Los_Angeles')
    and r.started_at < ((day.d + 1)::timestamp at time zone 'America/Los_Angeles')
$$;

-- Internal: one team's usage today.
create function intake_team_usage(p_team uuid, p_at timestamptz)
returns table (sort_calls int, extract_calls int, chat_submissions int)
language sql
volatile
security definer
set search_path = public
as $$
  select coalesce(sum(t.sort_eff), 0)::int,
         coalesce(sum(t.extract_eff), 0)::int,
         (count(*) filter (where t.source in ('chat', 'paste') and t.status <> 'capped' and t.extract_eff > 0))::int
  from public.intake_runs_today(p_at) t
  where t.team_id = p_team
$$;

-- Internal: all teams' usage today, each team's share clamped at the per-team cap.
create function intake_global_usage(p_at timestamptz)
returns table (sort_calls int, extract_calls int)
language sql
volatile
security definer
set search_path = public
as $$
  select coalesce(sum(least(per.s, c.sort_team)), 0)::int,
         coalesce(sum(least(per.x, c.extract_team)), 0)::int
  from (select t.team_id, sum(t.sort_eff) as s, sum(t.extract_eff) as x
        from public.intake_runs_today(p_at) t
        group by t.team_id) per
  cross join public.intake_caps() c
$$;

-- True for the service role (the pipeline: webhooks and sweeps).
create function intake_is_service() returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(auth.role(), current_setting('request.jwt.claims', true)::json ->> 'role', '') = 'service_role'
$$;

-- Today's usage for one team, for showing what is left. "Today" is the Pacific calendar
-- day (America/Los_Angeles), so caps reset at Pacific midnight. p_at exists for tests.
-- Read-only: the caps themselves are enforced by intake_reserve(). Callable by a founder
-- of that team or the service role; anyone else gets 42501.
create function intake_usage_today(p_team uuid, p_at timestamptz default now())
returns table (sort_calls int, extract_calls int, chat_submissions int)
language plpgsql
volatile
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  if not (
    public.intake_is_service()
    or (auth.uid() is not null and public.is_team_member(p_team)
        and coalesce(public.auth_role() = 'founder', false))
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query select * from public.intake_team_usage(p_team, p_at);
end;
$$;

-- Reserve model calls for one run, BEFORE any model call. Returns one row:
--   (run_id, null)          reserved: make the calls, then call intake_finish_run(run_id, ...)
--   (null, 'cap_team')      over a per-team cap: make no call. A 'capped' log row was written.
--   (null, 'cap_global')    over a global ceiling: make no call. A 'capped' log row was written.
-- p_sort / p_extract: calls this run may make (0..10 each). (0, 0) always succeeds: it
-- opens a log line for a run that will make no call (empty, too long, duplicate).
-- Founders: own team, chat/paste only, at most one extract and no sort per run. The
-- service role: any team and source. Anyone else: 42501.
create function intake_reserve(p_team uuid, p_source text, p_sort int, p_extract int)
returns table (run_id uuid, refusal text)
language plpgsql
volatile
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  c record;
  t record;
  g record;
  v_refusal text;
  v_id uuid;
begin
  if p_source is null or p_source not in ('chat', 'paste', 'granola', 'github', 'email') then
    raise exception 'unknown source' using errcode = '22023';
  end if;
  if p_sort is null or p_extract is null or p_sort not between 0 and 10 or p_extract not between 0 and 10 then
    raise exception 'reserve 0 to 10 calls of each kind' using errcode = '22023';
  end if;
  if not public.intake_is_service() then
    if auth.uid() is null or p_team is null or not public.is_team_member(p_team)
       or coalesce(public.auth_role() <> 'founder', true)
       or p_source not in ('chat', 'paste') then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    if p_sort <> 0 or p_extract > 1 then
      raise exception 'a chat or paste-in run makes at most one extract call and no sort call'
        using errcode = '22023';
    end if;
  end if;

  if p_sort > 0 or p_extract > 0 then
    -- Team first, then global: always the same order, so two reservations never deadlock.
    -- Both are transaction-scoped: released when this call's transaction commits, by which
    -- time the new row is visible to the next waiter.
    perform pg_advisory_xact_lock(hashtext('intake_reserve'), hashtext(p_team::text));
    perform pg_advisory_xact_lock(hashtext('intake_reserve'), 0);

    select * into c from public.intake_caps();
    select * into t from public.intake_team_usage(p_team, now());
    select * into g from public.intake_global_usage(now());

    if (p_sort > 0 and t.sort_calls + p_sort > c.sort_team)
       or (p_extract > 0 and t.extract_calls + p_extract > c.extract_team)
       or (p_extract > 0 and p_source in ('chat', 'paste') and t.chat_submissions + 1 > c.chat_team) then
      v_refusal := 'cap_team';
    elsif (p_sort > 0 and g.sort_calls + p_sort > c.sort_global)
       or (p_extract > 0 and g.extract_calls + p_extract > c.extract_global) then
      v_refusal := 'cap_global';
    end if;
  end if;

  if v_refusal is not null then
    insert into public.intake_runs (team_id, source, status, items_read, error_code, finished_at)
      values (p_team, p_source, 'capped', 1, v_refusal, now());
    return query select null::uuid, v_refusal;
    return;
  end if;

  insert into public.intake_runs (team_id, source, status, sort_reserved, extract_reserved)
    values (p_team, p_source, 'running', p_sort, p_extract)
    returning id into v_id;
  return query select v_id, null::text;
end;
$$;

-- Fill in a reserved run's outcome, once. p_status: ok | error | skipped. Calls reported
-- may not exceed the reservation (22023). For chat/paste the reservation counts anyway
-- (see the header), so reporting fewer calls never frees allowance.
-- Callable by a founder of the run's team for chat/paste runs, or the service role.
-- Not yours, or no such run: 42501. Already finished: 55000.
create function intake_finish_run(
  p_run uuid,
  p_status text,
  p_items_read int default 1,
  p_drafts_made int default 0,
  p_dropped int default 0,
  p_sort_calls int default 0,
  p_extract_calls int default 0,
  p_error_code text default null
)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  r public.intake_runs;
begin
  select * into r from public.intake_runs where id = p_run for update;
  if not found or not (
    public.intake_is_service()
    or (auth.uid() is not null and public.is_team_member(r.team_id)
        and coalesce(public.auth_role() = 'founder', false)
        and r.source in ('chat', 'paste'))
  ) then
    raise exception 'run not found' using errcode = '42501';
  end if;
  if r.status <> 'running' then
    raise exception 'run is already %', r.status using errcode = '55000';
  end if;
  if p_status is null or p_status not in ('ok', 'error', 'skipped') then
    raise exception 'status must be ok, error or skipped' using errcode = '22023';
  end if;
  if coalesce(p_sort_calls, -1) not between 0 and r.sort_reserved
     or coalesce(p_extract_calls, -1) not between 0 and r.extract_reserved then
    raise exception 'more calls reported than were reserved' using errcode = '22023';
  end if;
  update public.intake_runs
    set status = p_status,
        finished_at = greatest(now(), r.started_at),
        items_read = coalesce(p_items_read, 0),
        drafts_made = coalesce(p_drafts_made, 0),
        dropped = coalesce(p_dropped, 0),
        sort_calls = p_sort_calls,
        extract_calls = p_extract_calls,
        error_code = p_error_code
    where id = p_run;
end;
$$;

revoke execute on function intake_caps() from public, anon, authenticated;
revoke execute on function intake_runs_today(timestamptz) from public, anon, authenticated;
revoke execute on function intake_team_usage(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function intake_global_usage(timestamptz) from public, anon, authenticated;
revoke execute on function intake_is_service() from public, anon;
revoke execute on function intake_usage_today(uuid, timestamptz) from public, anon;
revoke execute on function intake_reserve(uuid, text, int, int) from public, anon;
revoke execute on function intake_finish_run(uuid, text, int, int, int, int, int, text) from public, anon;
grant execute on function intake_caps() to service_role;
grant execute on function intake_runs_today(timestamptz) to service_role;
grant execute on function intake_team_usage(uuid, timestamptz) to service_role;
grant execute on function intake_global_usage(timestamptz) to service_role;
grant execute on function intake_is_service() to authenticated, service_role;
grant execute on function intake_usage_today(uuid, timestamptz) to authenticated, service_role;
grant execute on function intake_reserve(uuid, text, int, int) to authenticated, service_role;
grant execute on function intake_finish_run(uuid, text, int, int, int, int, int, text) to authenticated, service_role;
