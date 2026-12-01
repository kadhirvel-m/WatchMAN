# Office down (whole cluster unreachable)

**Covers:** P01 (both ISPs down), P02 (power exhausted), cluster crash. **Severity:** SEV1.
**Detect:** external watchdog WhatsApp/SMS "OFFICE DOWN" (infra/watchdog); Cloudflare shows tunnel
down; customers report no alerts. Alertmanager cannot page you: it is inside the office.

## Stabilise (first 15 min)
1. Acknowledge in the on-call group; name an incident lead (founder by default) and start a timeline
   (`incidents` doc template in operations.md).
2. Find out which: **power** (UPS/inverter status, building), **network** (both ISP ONTs/routers,
   OPNsense console), or **cluster** (power on but tunnel down).
3. Customers: the watchdog notifies opted-in contacts automatically after 10 min. If outage > 30 min,
   send the manual status message (template `watchman_service_status`) and tell jewellery customers to
   keep DVR recording and staff vigilance.

## Diagnose & recover
| Finding | Action |
|---|---|
| Mains + UPS exhausted | follow [power-cut.md](power-cut.md) restart section |
| Both ISPs down | [isp-failover.md](isp-failover.md) §both down: 4G/5G USB modem on OPNsense spare port as WAN3 (pre-configured, disabled by default) |
| Power and internet OK, tunnel down | on a node: `k -n watchman-edge get pods`; `k logs deploy/cloudflared`; check token not revoked in Cloudflare Zero Trust; restart: `k -n watchman-edge rollout restart deploy/cloudflared` |
| k3s down | `systemctl status k3s`; `journalctl -u k3s -n 200`; disk full? (`df -h /var/lib/rancher`) → clear `/var/lib/rancher/k3s/agent/containerd` images (`k3s crictl rmi --prune`) |
| Hardware failure (GPU server) | cluster runs without inference: enable cloud GPU overflow ([gpu-node-failure.md](gpu-node-failure.md)) |

Extended outage (> 4 h, e.g. flood/fire): DR to cloud — `terraform apply` gcp with `gpu_overflow`,
restore DB from WAL-G into a cloud VM ([db-restore-pitr.md](db-restore-pitr.md) §DR), point
Cloudflare tunnel to the cloud cloudflared, reconnect WireGuard sites to the cloud hub.

## Verify
- Watchdog sends RECOVERED; Grafana *Platform overview*: services up, NATS pending draining,
  `wm:alert_latency_seconds:p95_5m` < 30 s.
- JetStream backlog consumed (no events lost: producers spooled to disk, P04).
- Camera fleet: online count back to pre-incident (stream-gateway reconnects with backoff).

## Communicate
Customers: "back online" (automatic if they were notified). If > 1 h or SLA impacted: service-credit
note per contract. Internal: post-incident review within 3 working days.

## Follow up
Was the watchdog page timely? Did dual WAN/UPS behave as designed? Add actions to the reliability backlog.
