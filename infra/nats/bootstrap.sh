#!/bin/sh
# Idempotent JetStream bootstrap: creates or updates every stream and durable
# consumer defined in contracts/README.md §1 from the JSON files next to this script.
# Used by the compose `nats-bootstrap` service and the k8s `nats-bootstrap` Job.
#
# Contract v1.1 (contracts/RESOLUTIONS-v1.1.md R1/R9): WM_CMD is a work-queue for
# wm.cmd.clip.request.<tenant>.<camera> only. The stream's subject transform appends
# partition(fnv1a(camera_id) % WM_STREAM_GATEWAY_SHARDS) and one durable per
# stream-gateway shard (stream-gateway-clip-request-<n>) filters its partition.
# WM_CTRL (limits, 24h) fans out config.changed / emergency / clip.ready.
#
# env: NATS_URL (default nats://nats:4222), NATS_USER/NATS_PASSWORD (admin),
#      WM_NATS_REPLICAS (default 1; 3 in prod), BOOTSTRAP_DIR (default script dir),
#      WM_STREAM_GATEWAY_SHARDS (default 1; MUST equal the stream-gateway StatefulSet replicas)
set -eu

NATS_URL="${NATS_URL:-nats://nats:4222}"
REPLICAS="${WM_NATS_REPLICAS:-1}"
DIR="${BOOTSTRAP_DIR:-$(cd "$(dirname "$0")" && pwd)}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

SHARDS="${WM_STREAM_GATEWAY_SHARDS:-1}"
case "$SHARDS" in ''|*[!0-9]*) echo "WM_STREAM_GATEWAY_SHARDS must be a positive integer" >&2; exit 2 ;; esac
if [ "$SHARDS" -lt 1 ] || [ "$SHARDS" -gt 64 ]; then echo "WM_STREAM_GATEWAY_SHARDS must be 1..64" >&2; exit 2; fi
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
log "connected to $NATS_URL (replicas=$REPLICAS, stream-gateway shards=$SHARDS)"

for f in "$DIR"/streams/*.json; do
  name="$(basename "$f" .json)"
  sed -e "s/\"num_replicas\": 1/\"num_replicas\": $REPLICAS/" -e "s/@SHARDS@/$SHARDS/g" "$f" > "$TMP/$name.json"
  if nats stream info "$name" >/dev/null 2>&1; then
    if ! nats stream edit "$name" --config "$TMP/$name.json" --force >/dev/null; then
      echo "stream $name cannot be updated in place (retention/storage are immutable); see docs/runbooks/nats-rebuild.md" >&2
      exit 1
    fi
    log "stream $name updated"
  else
    nats stream add "$name" --config "$TMP/$name.json" >/dev/null
    log "stream $name created"
  fi
done

# Expand per-shard templates (@SHARD@ = 0..SHARDS-1) next to the static definitions.
mkdir -p "$TMP/consumers"
cp "$DIR"/consumers/*.json "$TMP/consumers/"
for t in "$DIR"/consumers/*.json.tmpl; do
  [ -e "$t" ] || continue
  tbase="$(basename "$t" .json.tmpl)"
  n=0
  while [ "$n" -lt "$SHARDS" ]; do
    sed -e "s/@SHARD@/$n/g" -e "s/@SHARDS@/$SHARDS/g" "$t" > "$TMP/consumers/$tbase-$n.json"
    n=$((n + 1))
  done
done

for f in "$TMP"/consumers/*.json; do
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
