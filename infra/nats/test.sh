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

DESC="bootstrap creates 6 streams + 13 consumers"
check bash -c "NATS_URL=$URL NATS_USER=admin NATS_PASSWORD=adm $HERE/bootstrap.sh | grep -c created | grep -qx 19"
DESC="bootstrap is idempotent (second run creates nothing)"
check bash -c "! (NATS_URL=$URL NATS_USER=admin NATS_PASSWORD=adm $HERE/bootstrap.sh | grep -q created)"

# shellcheck disable=SC2317  # invoked via check/declare -f
pub() { timeout 5 nats -s "nats://$1@127.0.0.1:$PORT" req "$2" '{}' -H "Nats-Msg-Id:$RANDOM$RANDOM" --timeout 2s >/dev/null 2>&1; }
DESC="vision-worker may publish wm.event.detected.*";   check pub vision-worker:vw wm.event.detected.t1
DESC="vision-worker may NOT publish wm.alert.raise.*";  check bash -c "! $(declare -f pub); PORT=$PORT; pub vision-worker:vw wm.alert.raise.t1"
DESC="gateway may publish wm.alert.raise.*";            check pub gateway:gw wm.alert.raise.t1
DESC="notifier may NOT publish wm.chat.inbound.*";      check bash -c "! $(declare -f pub); PORT=$PORT; pub notifier:nt wm.chat.inbound.t1"
DESC="ai-brain may publish wm.chat.outbound.*";          check pub ai-brain:ai wm.chat.outbound.t1
DESC="stream-gateway may publish wm.health.camera.*";   check pub stream-gateway:sg wm.health.camera.t1
DESC="gateway can NOT delete a stream"
check bash -c "! timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT stream rm WM_EVENTS -f >/dev/null 2>&1"
DESC="gateway can pull from its durable consumer"
check bash -c "timeout 5 nats -s nats://gateway:gw@127.0.0.1:$PORT consumer next WM_EVENTS gateway-events --count 1 >/dev/null 2>&1"
DESC="duplicate Nats-Msg-Id is de-duplicated (A06)"
check bash -c "for i in 1 2; do timeout 5 nats -s nats://vision-worker:vw@127.0.0.1:$PORT req wm.event.detected.t2 '{}' -H Nats-Msg-Id:dup-1 >/dev/null 2>&1; done; \
  [ \$(timeout 5 nats -s nats://admin:adm@127.0.0.1:$PORT stream subjects WM_EVENTS 'wm.event.detected.t2' --json 2>/dev/null | python3 -c 'import json,sys;print(json.load(sys.stdin)[\"wm.event.detected.t2\"])') = 1 ]"
exit $fail
