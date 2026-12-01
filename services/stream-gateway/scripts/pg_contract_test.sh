#!/usr/bin/env bash
# Contract test of the camera registry SQL against the real Supabase
# migrations (../../supabase/migrations) on a throw-away PostgreSQL 16
# cluster. No Docker needed. Usage: scripts/pg_contract_test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SUPA="$(cd "$HERE/../../supabase" && pwd)"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"
PORT="${PGPORT_TEST:-55491}"
WORK="$(mktemp -d -t wm-sg-pg-XXXXXX)"
DATA="$WORK/data"
RUNAS=()
if [ "$(id -u)" = "0" ]; then RUNAS=(runuser -u postgres --); chown -R postgres:postgres "$WORK"; fi
cleanup() { "${RUNAS[@]}" "$PG_BIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

"${RUNAS[@]}" "$PG_BIN/initdb" -D "$DATA" -U postgres --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null
"${RUNAS[@]}" "$PG_BIN/pg_ctl" -D "$DATA" -l "$WORK/pg.log" -w \
  -o "-p $PORT -k $WORK -c listen_addresses=127.0.0.1 -c fsync=off" start >/dev/null
PSQL=("$PG_BIN/psql" -X -q -h 127.0.0.1 -p "$PORT" -U postgres -v ON_ERROR_STOP=1)
"${PSQL[@]}" -d postgres -c "create database watchman" >/dev/null
DB=("${PSQL[@]}" -d watchman)
"${DB[@]}" -f "$SUPA/tests/shim.sql" >/dev/null
for f in "$SUPA"/migrations/*.sql; do "${DB[@]}" -1 -f "$f" >/dev/null; done

KEK='test-only-key-encryption-key-0123456789abcdef'
"${DB[@]}" -1 <<SQL >/dev/null
set wm.kek = '$KEK';
insert into public.tenants (id, slug, name, vertical, status, gstin, state_code) values
  ('10000000-0000-0000-0000-000000000001', 'sg-test-a', 'SG Test A', 'jewellery', 'active', '33ABCDE1234F1Z5', '33'),
  ('10000000-0000-0000-0000-000000000002', 'sg-test-b', 'SG Test B', 'logistics', 'paused', '29ABCDE1234F1Z5', '29');
insert into public.sites (id, tenant_id, code, name, status) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'A1', 'T Nagar', 'active'),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'B1', 'Hosur', 'active');
insert into public.recorders (id, tenant_id, site_id, name, vendor, host, rtsp_port, max_sessions) values
  ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'DVR', 'cpplus', '10.8.0.5', 554, 4);
insert into public.cameras (id, tenant_id, site_id, recorder_id, channel, name, analysis_fps, use_main_stream) values
  ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 3, 'Counter', 2.5, true);
insert into public.cameras (id, tenant_id, site_id, channel, name, rtsp_url_sub) values
  ('40000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', null, 'IP cam', 'rtsp://10.8.0.9:8554/sub');
insert into public.cameras (id, tenant_id, site_id, channel, name, rtsp_url_sub) values
  ('40000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', null, 'Paused tenant cam', 'rtsp://10.9.0.9/sub');
select wm.set_recorder_credentials('30000000-0000-0000-0000-000000000001', 'admin', 'p@ss:w0rd');
select wm.set_camera_credentials('40000000-0000-0000-0000-000000000002', 'viewer', 'x y');
SQL

cd "$HERE"
WM_TEST_DATABASE_URL="postgres://postgres@127.0.0.1:$PORT/watchman" \
WM_TEST_SECRETS_KEK="$KEK" \
  cargo test --test pg_source -- --nocapture
