#!/bin/sh
# Idempotent JetStream bootstrap: creates or updates every stream and durable
# consumer defined in contracts/README.md §1 from the JSON files next to this script.
# Used by the compose `nats-bootstrap` service and the k8s `nats-bootstrap` Job.
#
# env: NATS_URL (default nats://nats:4222), NATS_USER/NATS_PASSWORD (admin),
#      WM_NATS_REPLICAS (default 1; 3 in prod), BOOTSTRAP_DIR (default script dir)
set -eu

NATS_URL="${NATS_URL:-nats://nats:4222}"
REPLICAS="${WM_NATS_REPLICAS:-1}"
DIR="${BOOTSTRAP_DIR:-$(cd "$(dirname "$0")" && pwd)}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

case "$REPLICAS" in 1|3|5) ;; *) echo "WM_NATS_REPLICAS must be 1, 3 or 5" >&2; exit 2 ;; esac
: "${NATS_USER:?NATS_USER required}"
: "${NATS_PASSWORD:?NATS_PASSWORD required}"
export NATS_URL NATS_USER NATS_PASSWORD

log() { printf '{"ts":"%s","level":"info","service":"nats-bootstrap","msg":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

i=0
until nats server check jetstream >/dev/null 2>&1 || nats account info >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -ge 60 ] && { echo "NATS not reachable at $NATS_URL" >&2; exit 1; }
  sleep 2
done
log "connected to $NATS_URL (replicas=$REPLICAS)"

for f in "$DIR"/streams/*.json; do
  name="$(basename "$f" .json)"
  sed "s/\"num_replicas\": 1/\"num_replicas\": $REPLICAS/" "$f" > "$TMP/$name.json"
  if nats stream info "$name" >/dev/null 2>&1; then
    nats stream edit "$name" --config "$TMP/$name.json" --force >/dev/null
    log "stream $name updated"
  else
    nats stream add "$name" --config "$TMP/$name.json" >/dev/null
    log "stream $name created"
  fi
done

for f in "$DIR"/consumers/*.json; do
  base="$(basename "$f" .json)"
  stream="${base%%__*}"
  consumer="${base#*__}"
  if nats consumer info "$stream" "$consumer" >/dev/null 2>&1; then
    if nats consumer edit "$stream" "$consumer" --config "$f" --force >/dev/null 2>&1; then
      log "consumer $stream/$consumer updated"
    else
      log "consumer $stream/$consumer unchanged (immutable fields differ; recreate per docs/runbooks/nats-rebuild.md)"
    fi
  else
    nats consumer add "$stream" "$consumer" --config "$f" >/dev/null
    log "consumer $stream/$consumer created"
  fi
done

log "bootstrap complete: $(nats stream ls --names | tr '\n' ' ')"
