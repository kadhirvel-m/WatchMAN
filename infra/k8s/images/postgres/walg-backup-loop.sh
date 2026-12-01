#!/bin/bash
# Sidecar: nightly WAL-G base backup + retention. WAL segments are archived continuously by
# archive_command (archive_timeout=60s keeps RPO well under 15 min); base backups bound
# restore time (RTO <= 1 h). Runs inside the db pod so it can read PGDATA.
set -euo pipefail
BACKUP_HOUR_UTC="${WALG_BACKUP_HOUR_UTC:-20}"     # 20:30 UTC = 02:00 IST
BACKUP_MINUTE_UTC="${WALG_BACKUP_MINUTE_UTC:-30}"
RETAIN_FULL="${WALG_RETAIN_FULL:-14}"
log() { printf '{"ts":"%s","level":"%s","service":"walg-backup","msg":"%s"}\n' "$(date -u +%FT%TZ)" "$1" "$2"; }

trap 'log info "shutting down"; exit 0' TERM INT
until pg_isready -q; do sleep 5; done
log info "ready; daily base backup at ${BACKUP_HOUR_UTC}:${BACKUP_MINUTE_UTC} UTC, retain ${RETAIN_FULL} full"

while true; do
  now=$(date -u +%s)
  next=$(date -u -d "today ${BACKUP_HOUR_UTC}:${BACKUP_MINUTE_UTC}" +%s)
  [ "$next" -le "$now" ] && next=$(date -u -d "tomorrow ${BACKUP_HOUR_UTC}:${BACKUP_MINUTE_UTC}" +%s)
  sleep $((next - now)) &
  wait $!
  log info "base backup starting"
  if wal-g backup-push "$PGDATA"; then
    log info "base backup complete"
    wal-g delete retain FULL "$RETAIN_FULL" --confirm && log info "retention applied"
  else
    log error "base backup FAILED"
  fi
done
