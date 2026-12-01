#!/bin/bash
# upssched command handler (installed at /usr/local/sbin/wm-upssched-cmd.sh, mode 0750 root:nut).
set -euo pipefail
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
log() { logger -t wm-ups "$*"; }
notify() {  # page on-call through the in-cluster notifier ops endpoint (best effort)
  local token; token="$(cat /etc/watchman/ops-token 2>/dev/null || true)"
  [ -n "$token" ] || return 0
  curl -fsS -m 5 -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    -d "{\"alerts\":[{\"status\":\"firing\",\"labels\":{\"alertname\":\"$1\",\"severity\":\"page\"},\"annotations\":{\"summary\":\"$2\"}}]}" \
    http://notifier.watchman.svc.cluster.local:8081/internal/v1/ops-alerts >/dev/null 2>&1 || true
}
case "${1:-}" in
  on-battery)      log "mains lost"; notify OfficeOnBattery "Office mains power lost; running on UPS" ;;
  power-restored)  log "mains restored"; notify OfficePowerRestored "Office mains power restored"
                   kubectl -n watchman scale sts/vision-worker --replicas="$(cat /var/lib/watchman/vision-replicas 2>/dev/null || echo 1)" || true ;;
  early-shed)      log "10 min on battery: shedding GPU inference"
                   kubectl -n watchman get sts vision-worker -o jsonpath='{.spec.replicas}' > /var/lib/watchman/vision-replicas || true
                   kubectl -n watchman scale sts/vision-worker --replicas=0 || true
                   notify OfficeLoadShed "UPS: GPU inference paused to extend runtime; events buffer in JetStream" ;;
  low-battery)     log "low battery"; notify OfficeLowBattery "UPS low battery: graceful k3s shutdown starting" ;;
esac
