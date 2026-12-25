# Backups and restore

Supabase's free plan has no backups, so a GitHub Action dumps the hosted database every night, encrypts it with `age`, and keeps 30 days of encrypted copies as workflow artifacts in a private repo. James's call (design doc `docs/superpowers/specs/2026-12-24-no-server-ai-design.md`, "Backups"). CI runs `scripts/backup-roundtrip.sh` on every pull request, so a change that breaks the dump or the restore fails CI.

What a backup holds: database roles, the schema, and the data in the `auth` and `public` schemas (logins and everything founders and staff logged), plus a `counts.txt` of row counts. It does not hold files in Supabase Storage, or env vars and keys (those live in Vercel).

## Set it up (once)

1. Create the **private** repo `Startup-Incubator-Club/sic-dashboard-backups`. Keep it private: the artifacts are encrypted, but nothing about it needs to be public.
2. Copy `ops/backup/nightly-backup.yml` from this repo into it as `.github/workflows/nightly-backup.yml`.
3. On your own computer, make the key pair: `age-keygen -o sic-backup.key`. It prints `# public key: age1...`.
   - Keep `sic-backup.key` **offline**: a password manager or an encrypted USB stick, and a second copy somewhere else. Without it no backup can ever be read. Never commit it or upload it.
   - In the backup repo: Settings, Secrets and variables, Actions, **Variables**: add `AGE_RECIPIENT` = the `age1...` public key.
4. In Supabase: Project Settings, Database, Connection string, **Session pooler** (port 5432; the direct connection is IPv6-only and GitHub runners are IPv4). Put the full string, password included, in the backup repo as the **secret** `SUPABASE_DB_URL`.
5. Actions tab, Nightly backup, **Run workflow**. Check that it goes green and the run has a `backup-<run id>` artifact.

It then runs every night at 03:00 Pacific (04:00 in summer). GitHub emails the person who last changed the workflow's schedule when a scheduled run fails. Artifacts count against the org's free Actions storage (500 MB for private repos); a backup of the pilot is a few MB.

## Restore

Into a **new** Supabase project, so a bad restore never touches the old one.

1. Download the artifact from the run you want (Actions, the run, Artifacts) and unzip it: you get `backup-YYYY-MM-DD.tgz.age`.
2. Decrypt and unpack:
   ```sh
   age -d -i sic-backup.key -o backup.tgz backup-YYYY-MM-DD.tgz.age
   tar xzf backup.tgz      # roles.sql, schema.sql, data.sql, counts.txt
   ```
3. Create a new Supabase project (free plan) and copy its session pooler connection string as `NEW_DB_URL`.
4. Load it, in one transaction:
   ```sh
   psql --single-transaction --variable ON_ERROR_STOP=1 \
     --file roles.sql \
     --file schema.sql \
     --command 'SET session_replication_role = replica' \
     --file data.sql \
     --dbname "$NEW_DB_URL"
   ```
   `session_replication_role = replica` turns triggers and foreign-key checks off while the data loads, so rows can go in in any order.
5. Check the counts. Run this against the new project and compare it line by line with `counts.txt`:
   ```sh
   psql "$NEW_DB_URL" -X -tA -c "
     select 'auth.users=' || (select count(*) from auth.users)
     union all select 'profiles=' || (select count(*) from public.profiles)
     union all select 'teams=' || (select count(*) from public.teams)
     union all select 'interviews=' || (select count(*) from public.interviews)
     union all select 'experiments=' || (select count(*) from public.experiments)
     union all select 'metric_points=' || (select count(*) from public.metric_points)
     union all select 'decisions=' || (select count(*) from public.decisions)
     union all select 'spend_entries=' || (select count(*) from public.spend_entries)
     union all select 'gate_submissions=' || (select count(*) from public.gate_submissions)"
   ```
6. Point the app at it: in Vercel Production, set `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` to the new project's, set its Auth settings as in `docs/launch-checklist.md` (site URL, redirect URLs, signup off, SMTP), and redeploy. Logins keep working (password hashes are in `auth.users`), but everyone has to sign in again.
7. Update `SUPABASE_DB_URL` in the backup repo to the new project.

Do one practice restore before real founders arrive (launch checklist, section B), and write down how long it took.

## The round-trip check

`bash scripts/backup-roundtrip.sh --yes` does the same thing against the local database: seed, count, dump, encrypt and decrypt with a throwaway key, reset, restore, compare. It **wipes the local database**, so it asks for `--yes` (CI sets `CI=true` instead). It needs Docker, `npx supabase` and `age`; on a machine without `age`, `SKIP_AGE=1` skips only the encryption step (CI refuses it).
