-- Table permissions, written out in full.
--
-- 0001 to 0021 relied on Supabase's default grants on new public tables. Newer Supabase projects don't
-- have them (https://supabase.com/docs/guides/api/securing-your-api#default-privileges), so on the live
-- project nobody, not even the service role, could read or write most tables, while local Supabase and
-- CI worked. This clears every table grant and gives back exactly what the app had locally, so every
-- database ends up the same whatever defaults it was created with. Row-level security still decides
-- which rows a signed-in user sees.

revoke all on all tables in schema public from anon, authenticated, service_role;

-- The server's own client (cron, audit inserts, invites, gate decisions). It bypasses row-level security.
grant select, insert, update, delete on all tables in schema public to service_role;

-- Signed-in users: rows they may edit.
grant select, insert, update, delete on
  decisions, experiments, interviews, metric_points, recordings, spend_entries
  to authenticated;

-- Signed-in users: read only.
grant select on
  audit_log, committee_members, conflicts, gate_decisions, gate_submissions, gate_votes,
  github_weekly_counts, intake_runs, invites, nudges, profiles, team_members, teams
  to authenticated;

-- Signed-in users: single columns.
grant update (llc_formed, showcase_notes) on teams to authenticated;
grant insert (submission_id, reviewer_id, value, reasons) on gate_votes to authenticated;

-- No access for signed-in users, on purpose: github_install_states, github_installations,
-- github_sync_state, intake_connections, intake_webhook_events, login_attempts, mcp_calls,
-- nudge_digests, team_secrets. anon gets nothing at all.

-- From here on, local Supabase and CI hand out nothing by default either, so a migration that forgets
-- its grants fails the tests instead of failing on the live project.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated, service_role;
