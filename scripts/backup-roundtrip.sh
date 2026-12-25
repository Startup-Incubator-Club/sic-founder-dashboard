#!/usr/bin/env bash
# Backup round-trip check, against the LOCAL database only.
# Seeds it, records row counts, dumps the data as the nightly backup does, encrypts and
# decrypts with a throwaway age key, resets the database, restores, and compares the counts.
# It WIPES the local database: pass --yes (CI sets CI=true).
#
# Needs: npx supabase (Docker running) and age. psql is optional: without it the script uses
# the psql inside the local Supabase database container. SKIP_AGE=1 skips the encryption step
# on a machine without age (refused in CI, which always runs it).
set -euo pipefail

if [[ "${1:-}" != "--yes" && "${CI:-}" != "true" ]]; then
  echo "This wipes the local database. Run: bash scripts/backup-roundtrip.sh --yes" >&2
  exit 2
fi

DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"
TABLES=(auth.users profiles teams interviews experiments metric_points decisions spend_entries gate_submissions)
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# psql reading SQL from stdin.
pg() {
  if command -v psql >/dev/null 2>&1; then
    psql "$DB_URL" -X -q -tA "$@"
  else
    local c
    c="$(docker ps --format '{{.Names}}' | grep '^supabase_db_' | head -1)"
    [[ -n "$c" ]] || { echo "no psql and no local supabase_db container" >&2; exit 1; }
    docker exec -i "$c" psql -U postgres -d postgres -X -q -tA "$@"
  fi
}

counts() {
  local t
  for t in "${TABLES[@]}"; do
    echo "$t=$(echo "select count(*) from $t;" | pg)"
  done
}

echo "1. Seeding"
npm run --silent seed >/dev/null

echo "2. Counting"
counts >"$WORK/before.txt"
cat "$WORK/before.txt"

echo "3. Dumping"
# The same data dump as ops/backup/nightly-backup.yml, against the local database.
npx supabase db dump --local -f "$WORK/data.sql" --data-only --use-copy --schema auth,public >/dev/null 2>&1

echo "4. Encrypting and decrypting"
tar czf "$WORK/backup.tgz" -C "$WORK" data.sql
rm "$WORK/data.sql"
if [[ "${SKIP_AGE:-}" == "1" ]]; then
  [[ "${CI:-}" != "true" ]] || { echo "SKIP_AGE is not allowed in CI" >&2; exit 1; }
  echo "   SKIP_AGE=1: encryption step skipped"
  mv "$WORK/backup.tgz" "$WORK/restored.tgz"
else
  age-keygen -o "$WORK/key.txt" 2>/dev/null
  age -r "$(age-keygen -y "$WORK/key.txt")" -o "$WORK/backup.tgz.age" "$WORK/backup.tgz"
  rm "$WORK/backup.tgz"
  age -d -i "$WORK/key.txt" -o "$WORK/restored.tgz" "$WORK/backup.tgz.age"
fi
tar xzf "$WORK/restored.tgz" -C "$WORK"

echo "5. Resetting the local database"
npx supabase db reset --no-seed >/dev/null 2>&1

echo "6. Restoring"
{ echo "set session_replication_role = replica;"; cat "$WORK/data.sql"; } | pg -v ON_ERROR_STOP=1 >/dev/null

echo "7. Comparing"
counts >"$WORK/after.txt"
if ! diff "$WORK/before.txt" "$WORK/after.txt"; then
  echo "Row counts differ after the restore." >&2
  exit 1
fi
echo "Round trip OK: every count matches."
