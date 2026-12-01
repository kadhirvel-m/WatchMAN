#!/bin/bash
# Nightly restore test (CronJob backup-verify): restore the latest WAL-G base backup + WAL into
# a scratch volume, replay to the end of the archive, then assert:
#   1. the cluster starts and promotes,                      (backup is usable)
#   2. core tables are readable and RLS is still enabled,    (schema integrity)
#   3. wm_ops.heartbeat (written every minute by pg_cron) is <= RPO_SECONDS old, (RPO <= 15 min)
#   4. the whole restore finished within RTO_SECONDS.        (RTO <= 1 h)
# Exit non-zero on any failure; kube-state-metrics + BackupRestoreVerificationStale alert on it.
set -euo pipefail
RESTORE_DIR="${RESTORE_DIR:-/restore/pgdata}"
RPO_SECONDS="${RPO_SECONDS:-900}"
RTO_SECONDS="${RTO_SECONDS:-3600}"
PORT=5433
start=$(date -u +%s)
log() { printf '{"ts":"%s","level":"%s","service":"backup-verify","msg":"%s"}\n' "$(date -u +%FT%TZ)" "$1" "$2"; }
fail() { log error "$1"; exit 1; }

rm -rf "${RESTORE_DIR:?}"/* 2>/dev/null || true
mkdir -p "$RESTORE_DIR"; chmod 700 "$RESTORE_DIR"
log info "fetching latest base backup"
wal-g backup-fetch "$RESTORE_DIR" LATEST || fail "backup-fetch failed"
touch "$RESTORE_DIR/recovery.signal"
cat >> "$RESTORE_DIR/postgresql.auto.conf" <<CONF
restore_command = 'wal-g wal-fetch %f %p'
recovery_target_action = 'promote'
archive_mode = 'off'
port = ${PORT}
listen_addresses = '127.0.0.1'
shared_preload_libraries = ''   # no pgsodium/pg_cron: verification only reads data
CONF
log info "replaying WAL"
pg_ctl -D "$RESTORE_DIR" -l /restore/pg.log -w -t 3000 start \
  || { tail -50 /restore/pg.log; fail "postgres did not start"; }
for _ in $(seq 1 600); do
  [ "$(psql -h 127.0.0.1 -p $PORT -U supabase_admin -d postgres -tAc 'select pg_is_in_recovery()')" = "f" ] && break
  sleep 2
done
[ "$(psql -h 127.0.0.1 -p $PORT -U supabase_admin -d postgres -tAc 'select pg_is_in_recovery()')" = "f" ] || fail "still in recovery"
q() { psql -h 127.0.0.1 -p $PORT -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -tAc "$1"; }

hb_age=$(q "select coalesce(extract(epoch from (to_timestamp(${start}) - max(beat_at)))::int, 999999) from wm_ops.heartbeat")
log info "heartbeat age at restore start: ${hb_age}s (RPO ${RPO_SECONDS}s)"
[ "$hb_age" -le "$RPO_SECONDS" ] || fail "RPO breached: newest restorable heartbeat is ${hb_age}s old"

for t in tenants sites cameras events alerts audit_logs; do
  q "select count(*) from public.${t}" >/dev/null || fail "table ${t} unreadable"
done
no_rls=$(q "select count(*) from pg_tables where schemaname='public' and not rowsecurity")
[ "$no_rls" = "0" ] || fail "${no_rls} public tables restored without RLS"

pg_ctl -D "$RESTORE_DIR" -m fast stop >/dev/null
elapsed=$(( $(date -u +%s) - start ))
log info "restore verified in ${elapsed}s (RTO ${RTO_SECONDS}s)"
[ "$elapsed" -le "$RTO_SECONDS" ] || fail "RTO breached: restore took ${elapsed}s"
