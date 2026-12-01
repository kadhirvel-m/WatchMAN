#!/usr/bin/env bash
# StatefulSet canary for vision-worker (Argo Rollouts cannot manage StatefulSets).
# Runs on the office self-hosted runner (deploy workflow) AFTER the new image is committed to
# the env branch, BEFORE Argo CD syncs it:
#   1. partition = replicas-1   -> only the highest ordinal picks up the new revision
#   2. wait for Argo CD sync + canary pod Ready
#   3. AnalysisRun from AnalysisTemplate wm-vision-canary (20 min; restarts, fps, latency, event rate)
#   4. success -> partition = 0 (promote all shards); failure -> exit 1 (workflow reverts the commit)
set -euo pipefail
NS="${NS:-watchman}"
STS=vision-worker
TIMEOUT="${TIMEOUT:-1800}"
replicas="$(kubectl -n "$NS" get sts "$STS" -o jsonpath='{.spec.replicas}')"
if [[ "$replicas" -lt 2 ]]; then
  echo "single replica: canary == full rollout; relying on readiness + analysis"; canary_ord=0
else
  canary_ord=$((replicas - 1))
fi
canary_pod="$STS-$canary_ord"
mode="${1:-run}"

if [[ "$mode" == "prepare" ]]; then
  kubectl -n "$NS" patch sts "$STS" --type merge -p "{\"spec\":{\"updateStrategy\":{\"rollingUpdate\":{\"partition\":$canary_ord}}}}"
  echo "partition set to $canary_ord"; exit 0
fi

want="$(kubectl -n "$NS" get sts "$STS" -o jsonpath='{.status.updateRevision}')"
echo "waiting for $canary_pod to run revision $want"
deadline=$(( $(date +%s) + 900 ))
until [[ "$(kubectl -n "$NS" get pod "$canary_pod" -o jsonpath='{.metadata.labels.controller-revision-hash}' 2>/dev/null)" == "$want" ]] \
   && kubectl -n "$NS" wait --for=condition=Ready "pod/$canary_pod" --timeout=10s >/dev/null 2>&1; do
  [[ $(date +%s) -gt $deadline ]] && { echo "canary pod never became ready" >&2; exit 1; }
  sleep 10
done

baseline_regex="$STS-[0-$(( canary_ord > 0 ? canary_ord - 1 : 0 ))]"
run="vision-canary-$(date +%s)"
kubectl -n "$NS" create -f - <<YAML
apiVersion: argoproj.io/v1alpha1
kind: AnalysisRun
metadata: { name: $run, namespace: $NS, labels: { app.kubernetes.io/name: vision-worker-canary } }
spec:
  args:
    - { name: canary-pod, value: $canary_pod }
    - { name: baseline-regex, value: "$baseline_regex" }
  metrics: $(kubectl -n "$NS" get analysistemplate wm-vision-canary -o json | python3 -c 'import json,sys;print(json.dumps(json.load(sys.stdin)["spec"]["metrics"]))')
YAML

deadline=$(( $(date +%s) + TIMEOUT ))
while true; do
  phase="$(kubectl -n "$NS" get analysisrun "$run" -o jsonpath='{.status.phase}')"
  case "$phase" in
    Successful) echo "canary analysis passed"; break ;;
    Failed|Error|Inconclusive) echo "canary analysis $phase" >&2; kubectl -n "$NS" get analysisrun "$run" -o yaml | tail -40 >&2; exit 1 ;;
  esac
  [[ $(date +%s) -gt $deadline ]] && { echo "analysis timed out" >&2; exit 1; }
  sleep 20
done
kubectl -n "$NS" patch sts "$STS" --type merge -p '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":0}}}}'
kubectl -n "$NS" rollout status "sts/$STS" --timeout=30m
echo "vision-worker promoted to all shards"
