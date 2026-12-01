# ISP failover / tunnel flapping

**Covers:** P01. **Severity:** SEV3 if failover worked, SEV2 if alerts were delayed, SEV1 if both down.
**Detect:** `CloudflareTunnelDown` (HA connections < 2), OPNsense gateway alarm, `MassDvrOutage`
(port-forward sites drop when egress IP changes unexpectedly), WireGuard handshakes stale.

## Stabilise
1. OPNsense *System > Gateways > Status*: which WAN is down, is `WAN_FAILOVER` on tier 2?
2. If WAN1 down and traffic not moved: *Firewall > Diagnostics > States* → reset states;
   confirm "Kill states on gateway failure" is enabled.
3. cloudflared: `k -n watchman-edge logs deploy/cloudflared | tail` → should show reconnects to 4 edges.

## Diagnose
- ONT lights / ISP status page / call ISP NOC (numbers in the ops vault). Log ticket number.
- Partial loss (packet loss, high RTT) → dpinger thresholds may need tuning; force failover by
  marking WAN1 down (*Gateways > edit > Mark as down*).
- WireGuard sites: connectors re-resolve `vpn.<domain>` (both WAN IPs); check
  `wireguard_latest_handshake_seconds` recovering within 2–3 min.
- Port-forward customers (option B): they allow both office IPs; if one customer still fails, their
  router has only one IP allow-listed → fix during business hours.

## Both ISPs down
1. Enable WAN3 (4G/5G USB modem on OPNsense) — pre-provisioned, data cap monitored.
2. Raise `vision-worker` frame interval to cut WireGuard bandwidth if WAN3 is slow:
   gateway emergency API `pause_analysis` for low-priority sites (non-jewellery-counter).
3. If no connectivity at all → [office-down.md](office-down.md).

## Verify / follow up
Tunnel HA = 4, `SLOBurnAlertLatencyP95_1h` not firing, camera fleet recovered. Record outage minutes
per ISP for the monthly ISP review (switch providers if > 2 outages/month).
