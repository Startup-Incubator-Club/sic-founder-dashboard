-- 0018: no AI on the server (design doc 2026-12-24-no-server-ai-design.md).
-- Founders bring their own AI; the server keeps data and computes charts with plain code.
-- Drops the advisors (0006), the shadow verdict (0008), AI intake drafts and provenance (0014),
-- Granola's secrets and item hashes (0015) and email forwarding (0017).
-- Kept for GitHub (0016): intake_connections, intake_runs, intake_webhook_events,
-- intake_connection_status and every github_* object.

-- 1. github_clear_team without the draft and item deletes (same signature, body and grants as 0016).
create or replace function github_clear_team(p_team uuid, p_by uuid, p_code text, p_at timestamptz default now())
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

  insert into public.github_sync_state (team_id, written_started_at) values (p_team, at)
  on conflict (team_id) do update
    set written_started_at = greatest(coalesce(github_sync_state.written_started_at, excluded.written_started_at), excluded.written_started_at);
  return conn_id is not null;
end
$$;

revoke execute on function github_clear_team(uuid, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function github_clear_team(uuid, uuid, text, timestamptz) to service_role;

-- 2. Provenance triggers and their function.
drop trigger interviews_lock_import_provenance on interviews;
drop trigger experiments_lock_import_provenance on experiments;
drop trigger metric_points_lock_import_provenance on metric_points;
drop trigger spend_entries_lock_import_provenance on spend_entries;
drop function lock_import_provenance();

-- 3. Provenance constraints and columns.
alter table interviews
  drop constraint interviews_provenance_whole,
  drop column import_source, drop column import_ref, drop column draft_id,
  drop column import_edited, drop column imported_at, drop column import_changed_at;
alter table experiments
  drop constraint experiments_provenance_whole,
  drop column import_source, drop column import_ref, drop column draft_id,
  drop column import_edited, drop column imported_at, drop column import_changed_at;
alter table metric_points
  drop constraint metric_points_provenance_whole,
  drop constraint metric_points_imported_source,
  drop column import_source, drop column import_ref, drop column draft_id,
  drop column import_edited, drop column imported_at, drop column import_changed_at;
alter table spend_entries
  drop constraint spend_entries_provenance_whole,
  drop column import_source, drop column import_ref, drop column draft_id,
  drop column import_edited, drop column imported_at, drop column import_changed_at;

-- 4. The tables (before the functions: their constraints and triggers use them).
drop table advisor_cards;
drop table agent_runs;
drop table shadow_verdicts;
drop table intake_drafts;
drop table intake_secrets;
drop table intake_items;
drop table inbound_confirmations;
drop table inbound_addresses;

-- 5. Functions that only served the dropped tables. None is called by 0016 or src/lib/intake/github/.
drop function intake_drafts_pending_cap();
drop function confirm_draft(uuid, jsonb, text);
drop function confirm_drafts(jsonb);
drop function discard_drafts(uuid[]);
drop function intake_txt(jsonb, text);
drop function intake_canonical(text, jsonb);
drop function intake_quotes_ok(text[]);
drop function intake_flags_ok(text[]);
drop function intake_fields_ok(text, jsonb);
drop function intake_allowed_keys(text);
drop function intake_reserve(uuid, text, int, int);
drop function intake_finish_run;
drop function intake_usage_today(uuid, timestamptz);
drop function intake_team_usage(uuid, timestamptz);
drop function intake_global_usage(timestamptz);
drop function intake_runs_today(timestamptz);
drop function intake_caps();
drop function intake_is_service();
drop function intake_store_item;
drop function intake_disconnect(uuid, uuid, boolean, timestamptz);
drop function inbound_address_status(uuid);
drop function inbound_confirmation_list(uuid);
drop function inbound_email_caps();
drop function inbound_email_usage_today(uuid, timestamptz);
drop function inbound_email_reserve(uuid, int, int);
