#!/bin/bash
# Graceful k3s shutdown on UPS low battery (P02). Order matters:
#   1. stop producers of new work (vision-worker, stream-gateway) so JetStream holds a clean cut
#   2. let notifier drain in-flight alerts (30 s), NATS lame-duck (flushes + fsyncs JetStream)
#   3. CHECKPOINT + fast shutdown Postgres (WAL archived by WAL-G before power is lost)
#   4. k3s-killall, then poweroff.
# On power return: BIOS "restore on AC power loss = ON", k3s starts at boot, StatefulSets
# come back in order, services resume from durable JetStream consumers (no events lost).
set -uo pipefail
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
log() { logger -t wm-shutdown "$*"; echo "$*"; }
k() { local t="$1"; shift; timeout "$t" kubectl "$@" || log "WARN: kubectl $* failed"; }

log "graceful shutdown: stopping ingest and inference"
k 45 -n watchman scale sts/vision-worker sts/stream-gateway --replicas=0
k 45 -n watchman wait --for=delete pod -l app.kubernetes.io/name=vision-worker --timeout=40s

log "draining alert path"
sleep 30
k 20 -n nats exec sts/nats -c nats -- nats-server --signal ldm
sleep 15

log "checkpointing postgres"
k 60 -n watchman-data exec sts/supabase-db -c postgres -- psql -U supabase_admin -d postgres -c CHECKPOINT
k 30 -n watchman-data exec sts/supabase-db -c postgres -- psql -U supabase_admin -d postgres -c "SELECT pg_switch_wal()"
sleep 10
k 90 -n watchman-data exec sts/supabase-db -c postgres -- pg_ctl -D /var/lib/postgresql/data/pgdata -m fast stop

log "stopping k3s"
/usr/local/bin/k3s-killall.sh || true
sync
log "powering off"
/sbin/shutdown -h +0 "WatchMAN UPS low battery"
