# WatchMAN office network, power and site connectivity

This is the design for the network that runs the WatchMAN production k3s cluster in the
office (ADR-0001: processing happens centrally in the office). It covers failure modes
**P01** (office ISP failure) and **P02** (office power failure). The external watchdog that
covers a complete office outage lives in [`../watchdog`](../watchdog).

> Safety rule (homelab-network-readiness): every change below is staged and reversible.
> Keep console access to OPNsense (serial/VGA) and a laptop on the MGMT access port before
> you touch VLANs, trunks, default policies or the WAN gateway group. Snapshot the OPNsense
> config (System > Configuration > Backups) before each step.

## 1. Topology

```
 ISP1 fibre (static 203.0.113.10) ─┐                         ┌─ UPS 3 kVA online (NUT server on MGMT)
 ISP2 fibre/RF (static 198.51.100.20) ─┤ OPNsense (mini PC, 4x 2.5GbE)
                                    │   WAN1 igc0, WAN2 igc1, LAN trunk igc2 (VLAN 10/20/30/40/99), spare igc3
                                    └── managed switch (trunk) ──┬─ VLAN 10 SERVERS   GPU server + 2 k3s nodes + NAS
                                                                 ├─ VLAN 20 CAMLAB    lab DVRs/NVRs/cameras (untrusted)
                                                                 ├─ VLAN 30 STAFF     laptops
                                                                 ├─ VLAN 40 GUEST     visitors (internet only)
                                                                 └─ VLAN 99 MGMT      switch, AP, UPS/NUT, IPMI, OPNsense GUI
 Native/untagged VLAN on trunks = 999 (unused, blackholed) to stop VLAN hopping.
```

| VLAN | Name | Subnet | Gateway | DHCP | Purpose |
|---|---|---|---|---|---|
| 10 | SERVERS | 10.10.10.0/24 | .1 | static only | k3s nodes (.11 GPU, .12/.13 control-plane+NATS), NAS .20 |
| 20 | CAMLAB | 10.10.20.0/24 | .1 | .100-.199 | XMEye/Dahua lab kit, test cameras |
| 30 | STAFF | 10.10.30.0/24 | .1 | .100-.199 | founder/engineer laptops (.10/.11 reserved = ADMIN_HOSTS) |
| 40 | GUEST | 10.10.40.0/24 | .1 | .100-.250 | internet only |
| 99 | MGMT | 10.10.99.0/24 | .1 | static only | OPNsense GUI, switch, AP controller, UPS NUT server .20, IPMI |
| — | WG tunnel | 10.199.0.0/16 | hub .255.254 | — | one /32 per customer connector |
| — | WG sites | 10.200.0.0/16 | — | — | one routed /28 per site, DNAT'd to DVRs on the connector |
| — | k3s pods/services | 10.42.0.0/16 / 10.43.0.0/16 | — | — | cluster internal |

Aliases for all of these: [`opnsense/aliases.json`](opnsense/aliases.json).

## 2. Firewall policy (OPNsense, first match wins, default deny between zones)

| # | Interface | Source | Destination | Port | Action | Why |
|---|---|---|---|---|---|---|
| 1 | WAN1/WAN2 | any | WAN address | udp/51820 | pass | WireGuard hub: the **only** inbound port (HTTP ingress is Cloudflare Tunnel, outbound-only) |
| 2 | WAN1/WAN2 | any | any | any | block (log) | zero open inbound ports otherwise (ADR-0007) |
| 3 | SERVERS | SERVERS_NET, K3S_PODS | WG_SITES | DVR_PORTS | pass | stream-gateway → option A DVRs |
| 4 | SERVERS | SERVERS_NET, K3S_PODS | PORTFWD_CUSTOMERS | PORTFWD_DVR_PORTS | pass, gateway group **WAN_DVR** | stream-gateway → option B/C DVRs, always sourced from an office static IP |
| 5 | SERVERS | SERVERS_NET | any | tcp/443, udp/443, tcp+udp/7844 | pass, gateway group **WAN_FAILOVER** | APIs, Cloudflare Tunnel (QUIC 7844), registries |
| 6 | SERVERS | SERVERS_NET | MGMT_NET | udp/3493 (NUT), tcp/9199 | pass | UPS status for graceful shutdown |
| 7 | SERVERS | SERVERS_NET | any (RFC1918) | any | block | servers never initiate into staff/guest/lab |
| 8 | WG (wg0) | WG_TUNNEL, WG_SITES | any | any | block (log) | **sites can never initiate into the office** |
| 9 | CAMLAB | CAMLAB_NET | any (RFC1918) | any | block | lab devices are as untrusted as customer DVRs |
| 10 | CAMLAB | CAMLAB_NET | ! RFC1918 | ntp | pass | lab DVRs get time only (P2P/cloud disabled) |
| 11 | SERVERS | SERVERS_NET, K3S_PODS | CAMLAB_NET | DVR_PORTS | pass | stream-gateway → lab kit (staging fake fleet) |
| 12 | STAFF | ADMIN_HOSTS | MGMT_NET | tcp/443, tcp/22 | pass | admin GUI/SSH from named workstations only |
| 13 | STAFF | STAFF_NET | SERVERS_NET | tcp/6443 | pass | kubectl (prefer Cloudflare Access + WARP when remote) |
| 14 | STAFF | STAFF_NET | ! RFC1918 | any | pass, WAN_FAILOVER | internet |
| 15 | GUEST | GUEST_NET | ! RFC1918 | tcp/80,443, udp/53 to OPNsense | pass | internet only, client isolation on the AP |
| 16 | MGMT | MGMT_NET | MGMT_NET | any | pass | intra-mgmt |
| 17 | any | any | any | any | block (log) | implicit default deny |

### Port-forward customers (connection options B/C)
* Customer router forwards a **non-default** external port (10000–65535) to the DVR's RTSP
  port and **restricts the source to both office static IPs** (`OFFICE_WAN_IPS`). Without a
  source restriction we do not onboard the site (signed risk acknowledgement, see
  `docs/runbooks/dvr-hardening-checklist.md`).
* Outbound NAT on OPNsense pins rule 4 traffic to gateway group `WAN_DVR` = WAN1 (tier 1) →
  WAN2 (tier 2), so DVR traffic always leaves from one of the two allow-listed static IPs, never
  from a dynamic IP.
* The public IP list of these DVRs is the `PORTFWD_CUSTOMERS` URL-table alias fed from the
  ops inventory; anything not on it is unreachable even if a camera row in the DB points at it.

## 3. Dual-WAN failover (P01)

* System > Gateways: `WAN1_GW` monitor IP 1.1.1.1, `WAN2_GW` monitor IP 8.8.8.8 (different
  monitor IPs so one upstream DNS outage does not mark both down). dpinger: interval 1 s,
  loss threshold 10–20 %, latency 300–500 ms, "down" after 10 s.
* Gateway groups: `WAN_FAILOVER` (WAN1 tier 1, WAN2 tier 2, trigger "packet loss or high
  latency"), `WAN_DVR` (same tiers). Enable *System > Settings > General > Gateway switching*
  and *Kill states on gateway failure* so long-lived RTSP/QUIC flows re-establish on WAN2.
* cloudflared keeps 4 HA connections to two Cloudflare colos; on WAN switch it reconnects in
  ~5–20 s. The `CloudflareTunnelDown` alert fires if < 2 connections for 3 min.
* WireGuard: connectors resolve `vpn.<domain>`, which has **both** WAN IPs as A records
  (Cloudflare DNS, not proxied, TTL 60). WireGuard re-resolves on handshake failure on GL.iNet
  firmware ≥ 4.x; PersistentKeepalive 25 s gives recovery < 2 min.
* Port-forward customers allow both static IPs, so no customer-side change on failover.
* Test monthly (operations.md DR drills): pull WAN1, confirm alerts keep flowing, measure
  event→WhatsApp latency during the switch, restore.

## 4. WireGuard hub for customer connectors (option A)

* Hub: OPNsense `os-wireguard` instance on udp/51820 ([`wireguard/hub-wg0.conf.tmpl`](wireguard/hub-wg0.conf.tmpl)).
* Per-site material: [`scripts/new-site.sh`](scripts/new-site.sh) `<site#> <slug> <dvr-ip,...>`
  generates a unique keypair + PSK, the connector config, an nftables include that DNATs
  `10.200.x.(y+1..)` → the listed DVR LAN IPs only, and the hub `[Peer]` block. Keys are written
  outside the repo (`$WM_SITES_DIR`, mode 700). `wg` is used when installed, otherwise the
  stdlib X25519 implementation in [`scripts/wgkey.py`](scripts/wgkey.py) (RFC 7748 vectors
  verified).
* Why DNAT per site: almost every shop LAN is 192.168.1.0/24. Mapping each site into its own
  /28 makes routing unambiguous, and only explicitly listed DVR/NVR IPs and ports are reachable.
  The office can never reach the rest of the shop LAN; the shop can never initiate into the
  office (firewall rule 8).
* Revocation: delete the `[Peer]` on the hub (instant). Rotation: regenerate, re-provision.
* GL.iNet provisioning steps: [`wireguard/glinet-setup.md`](wireguard/glinet-setup.md).

## 5. Power: UPS, NUT and graceful k3s shutdown (P02)

* 3 kVA online UPS with 30–60 min runtime feeds OPNsense, switch, ONT/routers of both ISPs,
  and all k3s nodes. The NUT server (on the UPS USB/SNMP card, MGMT .20) is primary; every k3s
  node runs `upsmon` as secondary ([`nut/upsmon.conf`](nut/upsmon.conf)).
* [`nut/upssched.conf`](nut/upssched.conf) + [`nut/wm-upssched-cmd.sh`](nut/wm-upssched-cmd.sh):
  page on battery; after 10 min shed the GPU inference (largest load) while DB, NATS and the
  notifier keep running so customers still get "WatchMAN office on battery" status; restore
  replicas when mains returns.
* On LOWBATT/FSD: [`nut/wm-k3s-graceful-shutdown.sh`](nut/wm-k3s-graceful-shutdown.sh) stops
  ingest/inference, lets the notifier drain, puts NATS into lame-duck mode (JetStream flushed),
  CHECKPOINTs and fast-stops Postgres (last WAL archived), stops k3s, powers off.
* Restart: BIOS "AC power restore = on" on every node and OPNsense; k3s starts on boot; NATS
  consumers resume from their durable positions; stream-gateway reconnects with backoff.
  `docs/runbooks/power-cut.md` has the verification checklist.
* Inverter/generator handles long cuts; the UPS only needs to bridge the changeover.

## 6. External watchdog (P01 when the whole office is dark)

[`../watchdog`](../watchdog) is a Cloudflare Worker (runs outside the office) that probes
`https://health.<domain>/healthz` through the tunnel every minute and receives Alertmanager's
dead-man's-switch heartbeat. When both go silent for 3 minutes it sends WhatsApp (and SMS
fallback) to the founder/on-call and, after 10 minutes, a status notice to customer contacts;
it sends "back online" when probes recover.

## 7. Change sequence (first install)

1. Snapshot config; connect laptop to a MGMT access port; confirm console access.
2. Create VLAN 99 + MGMT rules; move switch/AP management; verify reachability.
3. Create VLAN 10/20/30/40 interfaces and DHCP; move one test client per VLAN; verify DHCP,
   DNS, internet, and that inter-VLAN blocks work (rules 7, 9, 15).
4. Add WAN2, gateways, groups; test failover by unplugging WAN1.
5. Install k3s nodes on VLAN 10; install cloudflared via Argo CD; verify tunnel from outside.
6. Enable WireGuard hub; onboard the founder's own sites first (lab → pilot).
7. Rollback for each step: restore the OPNsense backup taken in step 1 from console.

## 8. Known limitations

* Single office = single failure domain. Phase 2: hot standby on Indian cloud GPU
  (`infra/terraform/gcp` overflow pool) for the most critical sites.
* NATS R3 and HA control plane need 3 nodes; with only the GPU server, run NATS R1 and accept
  a longer recovery (runbook nats-rebuild).
* Static-IP addresses above are RFC 5737 documentation values; replace with real ones.
