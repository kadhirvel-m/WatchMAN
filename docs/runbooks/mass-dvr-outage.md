# Mass DVR / camera outage

**Covers:** V01/V12 at scale (many sites offline together), WireGuard hub problems, office egress IP
change, regional ISP outage, a bad stream-gateway release. **Severity:** SEV2 (SEV1 if > 50% of sites).
**Detect:** `MassDvrOutage` (> 20% of ≥ 5 sites), `SLOBurnStreamAvailability_*`, `CameraFleetDegraded`,
WireGuard handshakes stale, customer calls.

## Triage: is it us or them?
| Signal | Likely cause |
|---|---|
| Only option-A (WireGuard) sites down | hub down / office WAN IP changed / OPNsense rule change |
| Only option-B (port-forward) sites down | office egress moved to a non-allow-listed IP (outbound NAT/gateway group) |
| Sites of one ISP/region down | regional ISP outage → customer power/internet (counts as customer outage, V12) |
| All sites, right after a deploy | stream-gateway regression → [bad-deploy-rollback.md](bad-deploy-rollback.md) |
| `auth_failed` spike | DVR firmware/cloud reset or credential store problem → stop! retries already stopped (V02); do not mass-retry |

## Actions
1. Grafana *Camera fleet*: statuses, sites in customer outage, reconnect rates.
2. Hub: OPNsense *VPN > WireGuard > Status* (handshakes), `wg show` on the hub; WAN status
   ([isp-failover.md](isp-failover.md)).
3. stream-gateway: `k -n watchman logs sts/stream-gateway --since=15m | grep -E 'unreachable|453|401'`.
   Do **not** restart all shards at once (reconnect storms trigger DVR lockouts and 453s, V03).
4. Customer messages: stream-gateway/gateway already send per-site "DVR offline / power or internet
   likely down" WhatsApp (V01/V12, cooldown 30 min). If the cause is on our side, send a WatchMAN
   status message instead and suppress per-site noise (`mute` platform.health for affected tenants).

## Verify
Online cameras back to baseline; stream availability burn alerts resolve; no lockouts created.
