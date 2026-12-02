#!/usr/bin/env bash
# Integration test for the NATS auth model + bootstrap (needs `nats-server` and `nats` CLI on PATH).
#   - bootstrap creates all streams/consumers and is idempotent (second run = updates only)
#   - each service can publish only its own subjects (contracts §1), cannot delete streams (P05/P12)
set -euo pipefail
if ! command -v nats-server >/dev/null || ! command -v nats >/dev/null; then echo "skip: nats-server/nats CLI not installed"; exit 0; fi
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"; PORT="${NATS_TEST_PORT:-14299}"
trap 'kill "$PID" 2>/dev/null || true; rm -rf "$WORK"' EXIT
export NATS_SERVER_NAME=test NATS_SYS_PASSWORD=sys NATS_ADMIN_PASSWORD=adm NATS_GATEWAY_PASSWORD=gw \
       NATS_NOTIFIER_PASSWORD=nt NATS_STREAM_GATEWAY_PASSWORD=sg NATS_VISION_WORKER_PASSWORD=vw NATS_AI_BRAIN_PASSWORD=ai
sed "s#/data/jetstream#$WORK/js#" "$HERE/nats.conf" > "$WORK/nats.conf"
nats-server -c "$WORK/nats.conf" -p "$PORT" -m 0 >"$WORK/server.log" 2>&1 & PID=$!
sleep 1
export NATS_CONTEXT=none
URL="nats://127.0.0.1:$PORT"
fail=0
check() { if "$@"; then echo "ok   - $DESC"; else echo "FAIL - $DESC"; fail=1; fi; }

BOOT="NATS_URL=$URL NATS_USER=admin NATS_PASSWORD=adm WM_STREAM_GATEWAY_SHARDS=3 $HERE/bootstrap.sh"
DESC="bootstrap creates 7 streams + 11 static durables + 3 shard durables"
check bash -c "$BOOT | grep -c created | grep -qx 21"
DESC="bootstrap is idempotent (second run creates nothing)"
check bash -c "! ($BOOT | grep -q created)"
DESC="bootstrap rejects a non-numeric shard count"
check bash -c "! NATS_URL=$URL NATS_USER=admin NATS_PASSWORD=adm WM_STREAM_GATEWAY_SHARDS=x $HERE/bootstrap.sh >/dev/null 2>&1"

# shellcheck disable=SC2317  # invoked via declare -f
adm() { timeout 5 nats -s "nats://admin:adm@127.0.0.1:$PORT" "$@"; }
# shellcheck disable=SC2317  # invoked via declare -f
jq_py() { python3 -c "import json,sys;d=json.load(sys.stdin);print($1)"; }
DESC="R1: WM_CMD is a work-queue limited to wm.cmd.clip.request.>"
check bash -c "[ \"\$($(declare -f adm jq_py); PORT=$PORT; adm stream info WM_CMD --json | jq_py 'd[\"config\"][\"retention\"]+\" \"+\",\".join(d[\"config\"][\"subjects\"])')\" = 'workqueue wm.cmd.clip.request.>' ]"
DESC="R1: WM_CTRL is limits retention, 24h, config/emergency/clip.ready"
check bash -c "[ \"\$($(declare -f adm jq_py); PORT=$PORT; adm stream info WM_CTRL --json | jq_py 'd[\"config\"][\"retention\"]+\" \"+str(d[\"config\"][\"max_age\"])+\" \"+\",\".join(sorted(d[\"config\"][\"subjects\"]))')\" = 'limits 86400000000000 wm.cmd.clip.ready.>,wm.cmd.config.changed.>,wm.cmd.emergency.>' ]"
DESC="R1: durables use max_deliver 8 and backoff 5s..600s"
check bash -c "[ \"\$($(declare -f adm jq_py); PORT=$PORT; adm consumer info WM_EVENTS gateway-events --json | jq_py 'str(d[\"config\"][\"max_deliver\"])+\" \"+\",\".join(str(b//10**9) for b in d[\"config\"][\"backoff\"])')\" = '8 5,15,30,60,120,300,600' ]"
DESC="R1: gateway-clip-ready durable lives on WM_CTRL"
check bash -c "$(declare -f adm); PORT=$PORT; adm consumer info WM_CTRL gateway-clip-ready >/dev/null 2>&1"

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
exit $fail
