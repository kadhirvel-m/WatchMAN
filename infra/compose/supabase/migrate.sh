#!/bin/sh
# Apply supabase/migrations/*.sql in order, tracking versions in
# supabase_migrations.schema_migrations (same table the Supabase CLI uses, so
# `supabase db push` and this job agree). Idempotent; each file runs in one transaction.
set -eu
: "${DATABASE_URL:?DATABASE_URL required}"
DIR="${MIGRATIONS_DIR:-/migrations}"
export PGCONNECT_TIMEOUT=10
export PGOPTIONS="${PGOPTIONS:--c client_min_messages=warning}"

i=0
until psql "$DATABASE_URL" -tAc 'select 1' >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -ge 60 ] && { echo "database not reachable" >&2; exit 1; }; sleep 2
done

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY, statements text[], name text);
SQL

if ! ls "$DIR"/*.sql >/dev/null 2>&1; then
  echo '{"level":"warn","service":"db-migrate","msg":"no migrations found"}'; exit 0
fi

for f in "$DIR"/*.sql; do
  base="$(basename "$f" .sql)"
  version="${base%%_*}"
  name="${base#*_}"
  applied="$(psql "$DATABASE_URL" -tAc "select 1 from supabase_migrations.schema_migrations where version = '$version'")"
  if [ "$applied" = "1" ]; then continue; fi
  echo "{\"level\":\"info\",\"service\":\"db-migrate\",\"msg\":\"applying $base\"}"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -q -f "$f" \
    -c "insert into supabase_migrations.schema_migrations(version, name) values ('$version', '$name')"
done
if [ -n "${SEED_FILE:-}" ] && [ -f "$SEED_FILE" ]; then
  echo '{"level":"info","service":"db-migrate","msg":"applying seed"}'
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -q -f "$SEED_FILE"
fi
echo '{"level":"info","service":"db-migrate","msg":"migrations complete"}'
