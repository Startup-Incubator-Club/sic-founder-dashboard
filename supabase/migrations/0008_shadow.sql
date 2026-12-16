-- Task 13: sealed shadow verdicts.
--
-- An independent agent scores each gate submission's frozen evidence. Its verdict
-- is for comparison only and is sealed: no client role can read it until the
-- committee decision exists. The seal lives here, in the policy, not in the UI.
--
--   * Only the service role writes (no client INSERT/UPDATE/DELETE).
--   * SELECT: staff/keshif/reviewer only (founders never), who can see the
--     submission's team (a conflicted reviewer never sees it), and only once a
--     gate_decisions row exists for the submission.

create table shadow_verdicts (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique references gate_submissions (id) on delete cascade,
  verdict text not null check (verdict in ('pass', 'sprint_again')),
  reasons text not null,
  model text not null,
  created_at timestamptz not null default now()
);

revoke all on shadow_verdicts from anon;
revoke insert, update, delete, truncate, references, trigger on shadow_verdicts from authenticated;

alter table shadow_verdicts enable row level security;

create policy shadow_verdicts_select on shadow_verdicts
  for select to authenticated
  using (
    auth_role() in ('staff', 'keshif', 'reviewer')
    and exists (
      select 1 from gate_submissions s
      where s.id = shadow_verdicts.submission_id and can_see_team(s.team_id)
    )
    and exists (
      select 1 from gate_decisions d where d.submission_id = shadow_verdicts.submission_id
    )
  );
