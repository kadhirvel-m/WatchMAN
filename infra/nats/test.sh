#!/usr/bin/env bash
# Integration test for the NATS auth model + bootstrap (needs `nats-server` and `nats` CLI).
#   - bootstrap creates all streams/consumers/KV buckets and is idempotent (second run = updates only)
#   - each service can publish only its own subjects (contracts §1), cannot delete streams (P05/P12)
#   - notifier KV buckets match services/notifier kv.BucketConfigs; only the notifier can use them
#   - the ops credential can replay DLQ messages to any wm.* subject (docs/runbooks/dlq-replay.md)
# NATS_SERVER_BIN / NATS_BIN override the binaries (default: from PATH).
set -euo pipefail
NATS_SERVER_BIN="${NATS_SERVER_BIN:-$(command -v nats-server || true)}"
NATS_BIN="${NATS_BIN:-$(command -v nats || true)}"
if [ -z "$NATS_SERVER_BIN" ] || [ -z "$NATS_BIN" ]; then echo "skip: nats-server/nats CLI not installed (set NATS_SERVER_BIN/NATS_BIN)"; exit 0; fi
PATH="$(dirname "$NATS_BIN"):$(dirname "$NATS_SERVER_BIN"):$PATH"; export PATH
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"; PORT="${NATS_TEST_PORT:-14299}"
trap 'kill "$PID" 2>/dev/null || true; rm -rf "$WORK"' EXIT
export NATS_SERVER_NAME=test NATS_SYS_PASSWORD=sys NATS_ADMIN_PASSWORD=adm NATS_GATEWAY_PASSWORD=gw \
       NATS_NOTIFIER_PASSWORD=nt NATS_STREAM_GATEWAY_PASSWORD=sg NATS_VISION_WORKER_PASSWORD=vw NATS_AI_BRAIN_PASSWORD=ai NATS_OPS_PASSWORD=op
sed "s#/data/jetstream#$WORK/js#" "$HERE/nats.conf" > "$WORK/nats.conf"
"$NATS_SERVER_BIN" -c "$WORK/nats.conf" -p "$PORT" -m 0 >"$WORK/server.log" 2>&1 & PID=$!
sleep 1
export NATS_CONTEXT=none
URL="nats://127.0.0.1:$PORT"
fail=0
check() { if "$@"; then echo "ok   - $DESC"; else echo "FAIL - $DESC"; fail=1; fi; }

BOOT="NATS_URL=$URL NATS_USER=admin NATS_PASSWORD=adm WM_STREAM_GATEWAY_SHARDS=3 $HERE/bootstrap.sh"
DESC="bootstrap creates 7 streams + 4 KV buckets + 26 static durables + 3 shard durables"
check bash -c "$BOOT | grep -c created | grep -qx 40"
DESC="bootstrap is idempotent (second run creates nothing)"
check bash -c "! ($BOOT | grep -q created)"
DESC="bootstrap rejects a non-numeric shard count"
check bash -c "! NATS_URL=$URL NATS_USER=admin NATS_PASSWORD=adm WM_STREAM_GATEWAY_SHARDS=x $HERE/bootstrap.sh >/dev/null 2>&1"
DESC="bootstrap rejects an out-of-range notifier lease TTL"
check bash -c "! NATS_URL=$URL NATS_USER=admin NATS_PASSWORD=adm WM_NOTIFIER_LEASE_TTL_S=0 $HERE/bootstrap.sh >/dev/null 2>&1"

# shellcheck disable=SC2317  # invoked via declare -f
adm() { timeout 5 nats -s "nats://admin:adm@127.0.0.1:$PORT" "$@"; }
# shellcheck disable=SC2317  # invoked via declare -f
jq_py() { python3 -c "import json,sys;d=json.load(sys.stdin);print($1)"; }
DESC="R1/v1.2: WM_CMD is a work-queue for clip requests, escrow keyframes, deterrence and face enrolment"
check bash -c "[ \"\$($(declare -f adm jq_py); PORT=$PORT; adm stream info WM_CMD --json | jq_py 'd[\"config\"][\"retention\"]+\" \"+\",\".join(d[\"config\"][\"subjects\"])')\" = 'workqueue wm.cmd.clip.request.>,wm.cmd.escrow.keyframe.>,wm.cmd.deterrence.>,wm.cmd.face.enrol.>' ]"
DESC="R1/v1.2: WM_CTRL is limits retention, 24h, config/emergency/clip.ready/suppression"
check bash -c "[ \"\$($(declare -f adm jq_py); PORT=$PORT; adm stream info WM_CTRL --json | jq_py 'd[\"config\"][\"retention\"]+\" \"+str(d[\"config\"][\"max_age\"])+\" \"+\",\".join(sorted(d[\"config\"][\"subjects\"]))')\" = 'limits 86400000000000 wm.cmd.clip.ready.>,wm.cmd.config.changed.>,wm.cmd.emergency.>,wm.cmd.suppression.>' ]"
DESC="R1: durables use max_deliver 8 and backoff 5s..600s"
check bash -c "[ \"\$($(declare -f adm jq_py); PORT=$PORT; adm consumer info WM_EVENTS gateway-events --json | jq_py 'str(d[\"config\"][\"max_deliver\"])+\" \"+\",\".join(str(b//10**9) for b in d[\"config\"][\"backoff\"])')\" = '8 5,15,30,60,120,300,600' ]"
DESC="R1: gateway-clip-ready durable lives on WM_CTRL"
check bash -c "$(declare -f adm); PORT=$PORT; adm consumer info WM_CTRL gateway-clip-ready >/dev/null 2>&1"

# Notifier KV buckets (contracts §1; services/notifier/internal/adapters/kv BucketConfigs).
# shellcheck disable=SC2317  # invoked via declare -f
kvcfg() { timeout 5 nats -s "nats://admin:adm@127.0.0.1:$PORT" stream info "KV_$1" --json | python3 -c 'import json,sys;c=json.load(sys.stdin)["config"];print(c["subjects"][0],c["max_msgs_per_subject"],c["max_age"]//10**9,c["duplicate_window"]//10**9,c["discard"],c["allow_rollup_hdrs"],c["deny_delete"],c["allow_direct"])'; }
DESC="KV WM_NOTIFIER_JOBS: history 1, no TTL"
check bash -c "[ \"\$($(declare -f kvcfg); PORT=$PORT; kvcfg WM_NOTIFIER_JOBS)\" = '\$KV.WM_NOTIFIER_JOBS.> 1 0 120 new True True True' ]"
DESC="KV WM_NOTIFIER_LEASES: TTL = lease (60s default), dup window = TTL"
check bash -c "[ \"\$($(declare -f kvcfg); PORT=$PORT; kvcfg WM_NOTIFIER_LEASES)\" = '\$KV.WM_NOTIFIER_LEASES.> 1 60 60 new True True True' ]"
DESC="KV WM_NOTIFIER_STATE: TTL 8d"
check bash -c "[ \"\$($(declare -f kvcfg); PORT=$PORT; kvcfg WM_NOTIFIER_STATE)\" = '\$KV.WM_NOTIFIER_STATE.> 1 691200 120 new True True True' ]"
DESC="KV WM_RATELIMIT: history 1, TTL 25h (>= daily windows)"
check bash -c "[ \"\$($(declare -f kvcfg); PORT=$PORT; kvcfg WM_RATELIMIT)\" = '\$KV.WM_RATELIMIT.> 1 90000 120 new True True True' ]"
DESC="gateway and ai-brain share the WM_RATELIMIT bucket"
check bash -c "timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT kv put WM_RATELIMIT ip_1 a >/dev/null 2>&1 && timeout 5 nats -s nats://ai-brain:ai@127.0.0.1:$PORT kv put WM_RATELIMIT user_1 b >/dev/null 2>&1 && timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT kv get WM_RATELIMIT user_1 --raw 2>/dev/null | grep -qx b"
DESC="notifier / vision-worker can NOT touch WM_RATELIMIT"
check bash -c "! timeout 5 nats -s nats://notifier:nt@127.0.0.1:$PORT kv get WM_RATELIMIT ip_1 --raw >/dev/null 2>&1 && ! timeout 5 nats -s nats://vision-worker:vw@127.0.0.1:$PORT kv put WM_RATELIMIT x y >/dev/null 2>&1"
DESC="notifier can put/get its KV buckets"
check bash -c "timeout 5 nats -s nats://notifier:nt@127.0.0.1:$PORT kv put WM_NOTIFIER_STATE probe v1 >/dev/null 2>&1 && timeout 5 nats -s nats://notifier:nt@127.0.0.1:$PORT kv get WM_NOTIFIER_STATE probe --raw 2>/dev/null | grep -qx v1"
DESC="notifier can watch its jobs bucket (ordered consumer)"
check bash -c "timeout 5 nats -s nats://notifier:nt@127.0.0.1:$PORT kv put WM_NOTIFIER_JOBS j1 x >/dev/null 2>&1 && timeout 3 nats -s nats://notifier:nt@127.0.0.1:$PORT kv watch WM_NOTIFIER_JOBS 2>&1 | grep -q j1"
DESC="gateway can NOT read notifier KV state (P05)"
check bash -c "! timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT kv get WM_NOTIFIER_STATE probe --raw >/dev/null 2>&1"
DESC="ai-brain can NOT write notifier KV jobs"
check bash -c "! timeout 5 nats -s nats://ai-brain:ai@127.0.0.1:$PORT kv put WM_NOTIFIER_JOBS evil x >/dev/null 2>&1"
DESC="bootstrap re-run with a new lease TTL updates KV_WM_NOTIFIER_LEASES in place"
check bash -c "NATS_URL=$URL NATS_USER=admin NATS_PASSWORD=adm WM_STREAM_GATEWAY_SHARDS=3 WM_NOTIFIER_LEASE_TTL_S=90 $HERE/bootstrap.sh | grep -q 'kv bucket KV_WM_NOTIFIER_LEASES updated' && [ \"\$($(declare -f kvcfg); PORT=$PORT; kvcfg WM_NOTIFIER_LEASES)\" = '\$KV.WM_NOTIFIER_LEASES.> 1 90 90 new True True True' ]"

# shellcheck disable=SC2317  # invoked via check/declare -f
pub() { timeout 5 nats -s "nats://$1@127.0.0.1:$PORT" req "$2" '{}' -H "Nats-Msg-Id:$RANDOM$RANDOM" --timeout 2s >/dev/null 2>&1; }
DESC="vision-worker may publish wm.event.detected.*";   check pub vision-worker:vw wm.event.detected.t1
DESC="vision-worker may NOT publish wm.alert.raise.*";  check bash -c "! $(declare -f pub); PORT=$PORT; pub vision-worker:vw wm.alert.raise.t1"
DESC="gateway may publish wm.alert.raise.*";            check pub gateway:gw wm.alert.raise.t1
DESC="notifier may NOT publish wm.chat.inbound.*";      check bash -c "! $(declare -f pub); PORT=$PORT; pub notifier:nt wm.chat.inbound.t1"
DESC="ai-brain may publish wm.chat.outbound.*";          check pub ai-brain:ai wm.chat.outbound.t1
DESC="stream-gateway may publish wm.health.camera.*";   check pub stream-gateway:sg wm.health.camera.t1
DESC="vision-worker may publish wm.cmd.clip.request.<tenant>.<camera>"; check pub vision-worker:vw wm.cmd.clip.request.t1.cam-a
DESC="vision-worker may NOT publish legacy wm.cmd.clip.request"; check bash -c "! $(declare -f pub); PORT=$PORT; pub vision-worker:vw wm.cmd.clip.request"
DESC="ai-brain may publish wm.alert.ack.* (R1 producer)";  check pub ai-brain:ai wm.alert.ack.t1
DESC="ai-brain may publish clip requests";               check pub ai-brain:ai wm.cmd.clip.request.t1.cam-b
DESC="stream-gateway may publish wm.cmd.clip.ready.*";   check pub stream-gateway:sg wm.cmd.clip.ready.t1
DESC="gateway may publish wm.cmd.emergency.* to WM_CTRL"; check pub gateway:gw wm.cmd.emergency.t1
DESC="gateway may publish any wm.cmd.clip.request.> (pre-partitioned)"; check pub gateway:gw wm.cmd.clip.request.t1.cam-z.0
DESC="gateway may read WM_DLQ messages by sequence (admin DLQ view)"
check bash -c "timeout 5 nats -s nats://notifier:nt@127.0.0.1:$PORT req wm.dlq.wm.event.detected.t9 '{\"origin\":\"wm.event.detected.t9\"}' >/dev/null 2>&1; timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT stream get WM_DLQ 1 >/dev/null 2>&1"
DESC="gateway may NOT publish wm.event.detected.* (replay of foreign subjects needs ops)"; check bash -c "! $(declare -f pub); PORT=$PORT; pub gateway:gw wm.event.detected.t1"
DESC="ops may replay to any wm.* origin subject";         check pub ops:op wm.event.detected.t3
DESC="ops may NOT publish into wm.dlq.> (no DLQ loops)";  check bash -c "! $(declare -f pub); PORT=$PORT; pub ops:op wm.dlq.wm.event.detected.t3"
DESC="ops can pull from the ops-dlq durable";             check bash -c "timeout 5 nats -s nats://ops:op@127.0.0.1:$PORT consumer next WM_DLQ ops-dlq --count 1 >/dev/null 2>&1"
DESC="ops can NOT delete streams or the ops-dlq durable"
check bash -c "! timeout 5 nats -s nats://ops:op@127.0.0.1:$PORT stream rm WM_DLQ -f >/dev/null 2>&1 && ! timeout 5 nats -s nats://ops:op@127.0.0.1:$PORT consumer rm WM_DLQ ops-dlq -f >/dev/null 2>&1"
DESC="ops can NOT read notifier KV state"
check bash -c "! timeout 5 nats -s nats://ops:op@127.0.0.1:$PORT kv get WM_NOTIFIER_STATE probe --raw >/dev/null 2>&1"
DESC="stream-gateway may NOT publish wm.cmd.emergency.*"; check bash -c "! $(declare -f pub); PORT=$PORT; pub stream-gateway:sg wm.cmd.emergency.t1"
# R9: the stream subject transform partitions by fnv1a32(camera_id) % shards, matching
# the stream-gateway/vision-worker ownership function. Each camera lands on exactly one shard durable.
fnv() { python3 -c "import sys
h=0x811c9dc5
for b in sys.argv[1].encode(): h=((h^b)*0x01000193)&0xffffffff
print(h%int(sys.argv[2]))" "$1" "$2"; }
for cam in cam-a cam-b; do
  want=$(fnv "$cam" 3)
  DESC="R9: clip request for $cam lands on stream-gateway-clip-request-$want (fnv1a % 3)"
  check bash -c "timeout 5 nats -s nats://stream-gateway:sg@127.0.0.1:$PORT consumer next WM_CMD stream-gateway-clip-request-$want --count 1 2>/dev/null | grep -q 'wm.cmd.clip.request.t1.$cam.$want'"
done
DESC="pre-partitioned gateway clip request is consumed by shard durable 0"
check bash -c "timeout 5 nats -s nats://stream-gateway:sg@127.0.0.1:$PORT consumer next WM_CMD stream-gateway-clip-request-0 --count 1 2>/dev/null | grep -q 'wm.cmd.clip.request.t1.cam-z.0'"
DESC="work-queue: acked clip requests are removed from WM_CMD"
check bash -c "sleep 0.5; [ \"\$($(declare -f adm jq_py); PORT=$PORT; adm stream info WM_CMD --json | jq_py 'd[\"state\"][\"messages\"]')\" = 0 ]"
DESC="stream-gateway ephemeral consumer on WM_CTRL sees emergency (fan-out)"
check bash -c "timeout 5 nats -s nats://stream-gateway:sg@127.0.0.1:$PORT sub --stream WM_CTRL --all 'wm.cmd.emergency.>' --count 1 --timeout 2s 2>&1 | grep -q 'wm.cmd.emergency.t1'"

DESC="gateway can NOT delete a stream"
check bash -c "! timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT stream rm WM_EVENTS -f >/dev/null 2>&1"
DESC="gateway can pull from its durable consumer"
check bash -c "timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT consumer next WM_EVENTS gateway-events --count 1 >/dev/null 2>&1"
DESC="duplicate Nats-Msg-Id is de-duplicated (A06)"
check bash -c "for i in 1 2; do timeout 5 nats -s nats://vision-worker:vw@127.0.0.1:$PORT req wm.event.detected.t2 '{}' -H Nats-Msg-Id:dup-1 >/dev/null 2>&1; done; \
  [ \$(timeout 5 nats -s nats://admin:adm@127.0.0.1:$PORT stream subjects WM_EVENTS 'wm.event.detected.t2' --json 2>/dev/null | python3 -c 'import json,sys;print(json.load(sys.stdin)[\"wm.event.detected.t2\"])') = 1 ]"
# contract v1.2 producers
DESC="v1.2: stream-gateway may publish wm.health.recorder / bandwidth, wm.event.escrow / detected"
check bash -c "$(declare -f pub); PORT=$PORT; pub stream-gateway:sg wm.health.recorder.t1 && pub stream-gateway:sg wm.health.bandwidth.t1 && pub stream-gateway:sg wm.event.escrow.t1 && pub stream-gateway:sg wm.event.detected.t1"
DESC="v1.2: vision-worker may publish heatmap / appearance / suppression / rule_test.result / health.quality / escrow keyframes"
check bash -c "$(declare -f pub); PORT=$PORT; pub vision-worker:vw wm.event.heatmap.t1 && pub vision-worker:vw wm.event.appearance.t1 && pub vision-worker:vw wm.event.suppression_hits.t1 && pub vision-worker:vw wm.event.suppression_proposed.t1 && pub vision-worker:vw wm.event.rule_test.result.t1 && pub vision-worker:vw wm.health.quality.t1 && pub vision-worker:vw wm.cmd.escrow.keyframe.t1.cam-a"
DESC="v1.2: vision-worker may NOT publish wm.cmd.suppression.* (gateway only)"; check bash -c "! $(declare -f pub); PORT=$PORT; pub vision-worker:vw wm.cmd.suppression.t1"
DESC="v1.2: notifier may publish wm.alert.incident.* and wm.event.feedback.*"
check bash -c "$(declare -f pub); PORT=$PORT; pub notifier:nt wm.alert.incident.t1 && pub notifier:nt wm.event.feedback.t1"
DESC="v1.2: ai-brain may publish wm.event.feedback.*"; check pub ai-brain:ai wm.event.feedback.t1
DESC="v1.2: gateway may publish wm.cmd.suppression / deterrence / face.enrol"
check bash -c "$(declare -f pub); PORT=$PORT; pub gateway:gw wm.cmd.suppression.t1 && pub gateway:gw wm.cmd.deterrence.t1 && pub gateway:gw wm.cmd.face.enrol.t1"
DESC="v1.2: gateway may publish core wm.cmd.rule_test.request.* (no stream)"
check bash -c "timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT pub wm.cmd.rule_test.request.t1 '{}' >/dev/null 2>&1"
DESC="v1.2: gateway may NOT publish wm.alert.incident.* (notifier only)"; check bash -c "! $(declare -f pub); PORT=$PORT; pub gateway:gw wm.alert.incident.t1"
DESC="v1.2: gateway-escrow-keyframe durable lives on WM_CMD"
check bash -c "$(declare -f adm); PORT=$PORT; adm consumer info WM_CMD gateway-escrow-keyframe >/dev/null 2>&1"

DESC="v1.2.1: stream-gateway may publish wm.event.deterrence.* (output results)"; check pub stream-gateway:sg wm.event.deterrence.t1
DESC="v1.2.1: vision-worker may NOT publish wm.event.deterrence.*"; check bash -c "! $(declare -f pub); PORT=$PORT; pub vision-worker:vw wm.event.deterrence.t1"
DESC="v1.2.1: gateway may publish platform-wide wm.cmd.config.changed.global"; check pub gateway:gw wm.cmd.config.changed.global
DESC="v1.2.1: stream-gateway-deterrence durable on WM_CMD delivers wm.cmd.deterrence to stream-gateway (work-queue)"
check bash -c "$(declare -f pub); PORT=$PORT; pub gateway:gw wm.cmd.deterrence.t9 && timeout 5 nats -s nats://stream-gateway:sg@127.0.0.1:$PORT consumer next WM_CMD stream-gateway-deterrence --count 2 >/dev/null 2>&1"
DESC="v1.2.1: vision-worker-face-enrol durable on WM_CMD delivers wm.cmd.face.enrol to vision-worker"
check bash -c "$(declare -f pub); PORT=$PORT; pub gateway:gw wm.cmd.face.enrol.t9 && timeout 5 nats -s nats://vision-worker:vw@127.0.0.1:$PORT consumer next WM_CMD vision-worker-face-enrol --count 1 >/dev/null 2>&1"
DESC="v1.2.1: gateway-deterrence-result durable on WM_EVENTS delivers wm.event.deterrence to the gateway"
check bash -c "$(declare -f pub); PORT=$PORT; pub stream-gateway:sg wm.event.deterrence.t9 && timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT consumer next WM_EVENTS gateway-deterrence-result --count 1 >/dev/null 2>&1"
DESC="v1.2.1: acked deterrence commands leave no pending / ack-pending work on WM_CMD"
check bash -c "timeout 5 nats -s nats://admin:adm@127.0.0.1:$PORT consumer info WM_CMD stream-gateway-deterrence --json 2>/dev/null | python3 -c 'import json,sys;d=json.load(sys.stdin);sys.exit(0 if d[\"num_pending\"]==0 and d[\"num_ack_pending\"]==0 else 1)'"
exit $fail
