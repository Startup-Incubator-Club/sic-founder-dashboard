-- 0020: phone recordings on the team's own Deepgram account (design doc 2026-12-24, part 2).
--
-- 1. recordings: one row per recording. Founders of the team only, never can_see_team: staff,
--    Keshif and reviewers never read transcripts, and loadTeamData does not read this table, so
--    transcripts never reach staff pages or a frozen gate snapshot.
-- 2. team_secrets: each team's encrypted Deepgram key. No client policies or grants; read only
--    by the transcribe action through the service role, after its session check.
-- 3. team_has_transcribe_key(): whether the caller's team has a key, without revealing it.
-- 4. The private `recordings` storage bucket, one folder per team id.

-- ---------------------------------------------------------------------------
-- 1. recordings
-- ---------------------------------------------------------------------------
create table recordings (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams on delete cascade,
  created_by uuid not null references profiles,
  created_at timestamptz not null default now(),
  title text check (length(title) <= 200),
  mime_type text not null check (mime_type in ('audio/mp4', 'audio/webm')),
  duration_seconds int not null check (duration_seconds between 1 and 3600),
  -- When the founder ticked "Everyone in this conversation agreed to be recorded".
  consent_at timestamptz not null,
  audio_path text check (length(audio_path) <= 300),
  status text not null default 'uploading' check (status in ('uploading', 'transcribing', 'ready', 'failed')),
  error_code text check (error_code in ('bad_key', 'no_credit', 'timeout', 'failed', 'no_key')),
  transcript text check (length(transcript) <= 500000),
  interview_id uuid references interviews on delete set null
);
create index recordings_team_created on recordings (team_id, created_at desc);

alter table recordings enable row level security;
revoke all on recordings from public, anon, authenticated;
grant select, insert, update, delete on recordings to authenticated;

create policy recordings_founders_select on recordings for select to authenticated
  using (public.is_team_member(team_id) and public.auth_role() = 'founder');
create policy recordings_founders_insert on recordings for insert to authenticated
  with check (public.is_team_member(team_id) and public.auth_role() = 'founder' and created_by = auth.uid());
create policy recordings_founders_update on recordings for update to authenticated
  using (public.is_team_member(team_id) and public.auth_role() = 'founder')
  with check (public.is_team_member(team_id) and public.auth_role() = 'founder');
create policy recordings_founders_delete on recordings for delete to authenticated
  using (public.is_team_member(team_id) and public.auth_role() = 'founder');

-- The same restrictive policy 0019 put on every other table: a non-founder connector token
-- reads and writes nothing.
create policy recordings_oauth_founders_only on recordings as restrictive for all to authenticated
  using (not public.is_oauth_client() or public.auth_role() = 'founder')
  with check (not public.is_oauth_client() or public.auth_role() = 'founder');

-- A linked interview must be the same team's (the foreign key alone accepts any team's id).
create function recordings_same_team() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.interview_id is not null and not exists (
    select 1 from public.interviews i where i.id = new.interview_id and i.team_id = new.team_id
  ) then
    raise exception 'the interview must belong to the same team' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function recordings_same_team() from public, anon, authenticated;

create trigger recordings_same_team
  before insert or update of interview_id, team_id on recordings
  for each row execute function recordings_same_team();

-- ---------------------------------------------------------------------------
-- 2. team_secrets
-- ---------------------------------------------------------------------------
create table team_secrets (
  team_id uuid not null references teams on delete cascade,
  source text not null check (source = 'deepgram'),
  ciphertext text not null,
  key_id text not null,
  updated_by uuid references profiles on delete set null,
  updated_at timestamptz not null default now(),
  primary key (team_id, source)
);
alter table team_secrets enable row level security;
revoke all on team_secrets from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. team_has_transcribe_key
-- ---------------------------------------------------------------------------
create function team_has_transcribe_key(p_team uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.connector_guard() and coalesce(
    public.auth_role() = 'founder'
    and public.is_team_member(team_has_transcribe_key.p_team)
    and exists (
      select 1 from public.team_secrets s
      where s.team_id = team_has_transcribe_key.p_team and s.source = 'deepgram'
    ),
    false
  )
$$;
revoke execute on function team_has_transcribe_key(uuid) from public, anon;
grant execute on function team_has_transcribe_key(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Storage: private bucket, one folder per team
-- ---------------------------------------------------------------------------
-- 50 MB is Supabase Free's per-file upload limit; an hour at 64 kbps is about 29 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recordings', 'recordings', false, 52428800, array['audio/mp4', 'audio/webm']);

-- True when the object's first folder is a team the caller is a founder of. Compared as text,
-- so a folder name that is not a uuid is simply refused.
create function recording_folder_ok(object_name text) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.auth_role() = 'founder', false) and exists (
    select 1 from public.team_members m
    where m.user_id = auth.uid()
      and m.team_id::text = (storage.foldername(recording_folder_ok.object_name))[1]
  )
$$;
revoke execute on function recording_folder_ok(text) from public, anon;
grant execute on function recording_folder_ok(text) to authenticated;

create policy recordings_objects_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'recordings' and public.recording_folder_ok(name));
create policy recordings_objects_select on storage.objects for select to authenticated
  using (bucket_id = 'recordings' and public.recording_folder_ok(name));
create policy recordings_objects_delete on storage.objects for delete to authenticated
  using (bucket_id = 'recordings' and public.recording_folder_ok(name));
