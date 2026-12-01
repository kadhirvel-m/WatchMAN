#!/usr/bin/env bash
# =============================================================================
# WatchMAN database test runner.
#   1. spins up a throw-away PostgreSQL 16 cluster (no Docker needed)
#   2. applies tests/shim.sql (Supabase auth/storage/roles emulation)
#   3. applies every migration in order, then seed.sql
#   4. runs every tests/*.test.sql (pgTAP) and reports ok / not ok counts
# Usage: supabase/tests/run.sh [--keep] [test-file-glob]
# Env:   PG_BIN (default /usr/lib/postgresql/16/bin), PGPORT_TEST (default 55432)
# =============================================================================
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"
PORT="${PGPORT_TEST:-55432}"
KEEP=0
EMIT_SCHEMA=0
FILTER="*.test.sql"
for a in "$@"; do
  case "$a" in
    --keep) KEEP=1 ;;
    --emit-schema) EMIT_SCHEMA=1 ;;
    *) FILTER="$a" ;;
  esac
done

WORK="$(mktemp -d -t wm-pgtest-XXXXXX)"
DATA="$WORK/data"
LOG="$WORK/postgres.log"

# Postgres refuses to run as root: run server commands as the 'postgres' OS user.
if [ "$(id -u)" = "0" ]; then
  RUNAS=(runuser -u postgres --)
  chown -R postgres:postgres "$WORK"
  chmod 755 "$WORK"
else
  RUNAS=()
fi

cleanup() {
  "${RUNAS[@]}" "$PG_BIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true
  if [ "$KEEP" = "0" ]; then rm -rf "$WORK"; else echo "kept cluster data in $WORK"; fi
}
trap cleanup EXIT

"${RUNAS[@]}" "$PG_BIN/initdb" -D "$DATA" -U postgres --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null
"${RUNAS[@]}" "$PG_BIN/pg_ctl" -D "$DATA" -l "$LOG" -w \
  -o "-p $PORT -k $WORK -c listen_addresses='' -c fsync=off -c full_page_writes=off -c synchronous_commit=off -c max_connections=20 -c wal_level=logical" start >/dev/null

PSQL=("$PG_BIN/psql" -X -q -h "$WORK" -p "$PORT" -U postgres -v ON_ERROR_STOP=1)
"${PSQL[@]}" -d postgres -c "create database watchman" >/dev/null
DB=("${PSQL[@]}" -d watchman)

for ext in vector pgtap pgcrypto; do
  if ! "${DB[@]}" -tAc "select 1 from pg_available_extensions where name = '$ext'" | grep -q 1; then
    echo "FATAL: extension '$ext' is not installed (apt-get install -y postgresql-16-pgvector postgresql-16-pgtap)" >&2
    exit 2
  fi
done

echo "== applying shim"
"${DB[@]}" -f "$HERE/shim.sql" >/dev/null
echo "== applying migrations"
for f in "$ROOT"/migrations/*.sql; do
  echo "   $(basename "$f")"
  "${DB[@]}" -1 -f "$f" >/dev/null
done
echo "== applying seed.sql"
"${DB[@]}" -1 -f "$ROOT/seed.sql" >/dev/null
echo "== re-applying reference data migrations (idempotency check)"
for f in "$ROOT"/migrations/*reference*.sql; do "${DB[@]}" -1 -f "$f" >/dev/null; done

if [ "$EMIT_SCHEMA" = "1" ]; then
  "${DB[@]}" -f "$ROOT/scripts/schema_md.sql" > "$ROOT/SCHEMA.md"
  "${DB[@]}" -f "$ROOT/scripts/rbac_matrix.sql" > "$WORK/rbac_matrix.md"
  cp "$WORK/rbac_matrix.md" "${RBAC_MATRIX_OUT:-/dev/null}"
  echo "== wrote $ROOT/SCHEMA.md"
fi

"${DB[@]}" -c "create extension if not exists pgtap" >/dev/null
"${DB[@]}" -f "$HERE/helpers.sql" >/dev/null
echo "== loading test fixtures"
"${DB[@]}" -1 -f "$HERE/fixtures.sql" >/dev/null

PASS=0; FAIL=0; FILES_FAILED=()
for t in "$HERE"/$FILTER; do
  [ -f "$t" ] || continue
  name="$(basename "$t")"
  set +e
  out="$("${DB[@]}" -tA -f "$t" 2>&1)"
  rc=$?
  set -e
  ok=$(printf '%s\n' "$out" | grep -cE '^ok [0-9]+' || true)
  nok=$(printf '%s\n' "$out" | grep -cE '^not ok [0-9]+' || true)
  planned=$(printf '%s\n' "$out" | grep -oE '^1\.\.[0-9]+' | head -1 | cut -d. -f3 || true)
  PASS=$((PASS + ok)); FAIL=$((FAIL + nok))
  if [ "$rc" != "0" ] || [ "$nok" != "0" ] || { [ -n "$planned" ] && [ "$planned" != "$ok" ]; }; then
    FILES_FAILED+=("$name")
    echo "FAIL $name (ok=$ok not_ok=$nok planned=${planned:-?} rc=$rc)"
    printf '%s\n' "$out" | grep -vE '^ok [0-9]+' | sed 's/^/     /'
  else
    echo "PASS $name ($ok assertions)"
    if [ "${WM_TEST_VERBOSE:-0}" = "1" ]; then printf '%s\n' "$out" | sed 's/^/     /'; fi
  fi
done

echo "== total: $PASS passed, $FAIL failed, ${#FILES_FAILED[@]} file(s) failed"
[ "${#FILES_FAILED[@]}" = "0" ]
