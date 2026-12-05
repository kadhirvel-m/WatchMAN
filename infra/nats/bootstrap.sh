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
# Contract v1.2: WM_CMD also carries wm.cmd.escrow.keyframe.> (durable
# gateway-escrow-keyframe: the gateway bridges hints to the owning shard's
# POST /v1/cameras/{id}/escrow/hints), wm.cmd.deterrence.> and wm.cmd.face.enrol.>;
# WM_CTRL also fans out wm.cmd.suppression.> to vision-worker replicas.
# wm.cmd.rule_test.request.<tenant> is core NATS (queue group vision-worker-rule-test).
#
# KV buckets (contracts §1): WM_NOTIFIER_JOBS, WM_NOTIFIER_LEASES (TTL = notifier
# WM_JOB_LEASE_TTL), WM_NOTIFIER_STATE (TTL 8 d) are provisioned here from kv/*.json as their
# backing streams KV_<bucket>, byte-identical to services/notifier kv.BucketConfigs; WM_RATELIMIT
# (history 1, TTL 25 h) is shared by gateway + ai-brain (WM_RATE_LIMIT_BACKEND=nats).
#
# env: NATS_URL (default nats://nats:4222), NATS_USER/NATS_PASSWORD (admin),
#      WM_NATS_REPLICAS (default 1; 3 in prod), BOOTSTRAP_DIR (default script dir),
#      WM_STREAM_GATEWAY_SHARDS (default 1; MUST equal the stream-gateway StatefulSet replicas),
#      WM_NOTIFIER_LEASE_TTL_S (default 60; MUST equal the notifier WM_JOB_LEASE_TTL)
set -eu

NATS_URL="${NATS_URL:-nats://nats:4222}"
REPLICAS="${WM_NATS_REPLICAS:-1}"
DIR="${BOOTSTRAP_DIR:-$(cd "$(dirname "$0")" && pwd)}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

SHARDS="${WM_STREAM_GATEWAY_SHARDS:-1}"
case "$SHARDS" in ''|*[!0-9]*) echo "WM_STREAM_GATEWAY_SHARDS must be a positive integer" >&2; exit 2 ;; esac
if [ "$SHARDS" -lt 1 ] || [ "$SHARDS" -gt 64 ]; then echo "WM_STREAM_GATEWAY_SHARDS must be 1..64" >&2; exit 2; fi
LEASE_TTL_S="${WM_NOTIFIER_LEASE_TTL_S:-60}"
case "$LEASE_TTL_S" in ''|*[!0-9]*) echo "WM_NOTIFIER_LEASE_TTL_S must be a positive integer (seconds)" >&2; exit 2 ;; esac
if [ "$LEASE_TTL_S" -lt 5 ] || [ "$LEASE_TTL_S" -gt 3600 ]; then echo "WM_NOTIFIER_LEASE_TTL_S must be 5..3600" >&2; exit 2; fi
LEASE_TTL_NS="${LEASE_TTL_S}000000000"
# KV semantics (nats.go): duplicate window = min(2 min, TTL)
if [ "$LEASE_TTL_S" -lt 120 ]; then LEASE_DUP_NS="$LEASE_TTL_NS"; else LEASE_DUP_NS=120000000000; fi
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
log "connected to $NATS_URL (replicas=$REPLICAS, stream-gateway shards=$SHARDS, notifier lease ttl=${LEASE_TTL_S}s)"

# apply_stream <kind> <name> <rendered config>: create or update in place.
apply_stream() {
  if nats stream info "$2" >/dev/null 2>&1; then
    if ! nats stream edit "$2" --config "$3" --force >/dev/null; then
      echo "$1 $2 cannot be updated in place (retention/storage are immutable); see docs/runbooks/nats-rebuild.md" >&2
      exit 1
    fi
    log "$1 $2 updated"
  else
    nats stream add "$2" --config "$3" >/dev/null
    log "$1 $2 created"
  fi
}

render() {
  sed -e "s/\"num_replicas\": 1/\"num_replicas\": $REPLICAS/" -e "s/@SHARDS@/$SHARDS/g" \
      -e "s/@LEASE_TTL_NS@/$LEASE_TTL_NS/g" -e "s/@LEASE_DUP_NS@/$LEASE_DUP_NS/g" "$1" > "$2"
}

for f in "$DIR"/streams/*.json; do
  name="$(basename "$f" .json)"
  render "$f" "$TMP/$name.json"
  apply_stream stream "$name" "$TMP/$name.json"
done

# KV buckets (backing stream KV_<bucket>); services only bind them in prod.
for f in "$DIR"/kv/*.json "$DIR"/kv/*.json.tmpl; do
  [ -e "$f" ] || continue
  bucket="$(basename "$f")"; bucket="${bucket%.tmpl}"; bucket="${bucket%.json}"
  render "$f" "$TMP/KV_$bucket.json"
  apply_stream "kv bucket" "KV_$bucket" "$TMP/KV_$bucket.json"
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
