# WatchMAN infrastructure

Everything needed to run WatchMAN on a laptop, in the office k3s cluster, and at the edge.

| Directory | Purpose | Details |
|---|---|---|
| [`compose/`](compose/README.md) | full local dev stack (all services, NATS, Supabase, fake DVRs, observability) | `make dev-up` |
| [`nats/`](nats) | JetStream streams/consumers (contract v1.1 R1: `WM_CMD` work-queue for `wm.cmd.clip.request.<tenant>.<camera>` partitioned per stream-gateway shard via a `partition(fnv1a)` subject transform + one durable per shard; `WM_CTRL` limits/24 h fan-out for config/emergency/clip.ready; durables ack_wait 30 s, backoff 5 s..600 s, max_deliver 8) + per-service auth | idempotent `bootstrap.sh` (compose job + k8s Job; `WM_STREAM_GATEWAY_SHARDS` = stream-gateway replicas); `nats/test.sh` runs a real `nats-server` |
| [`observability/`](observability/README.md) | SLOs, alert rules, dashboards, collectors | `make obs-gen`, `make obs-validate` |
| [`k8s/`](k8s/README.md) | Kustomize base + staging/prod overlays, platform helmfile, Argo CD apps, images, scripts | `make k8s-validate` |
| [`terraform/`](terraform/README.md) | Cloudflare (tunnel, Access, WAF, rate limits, Turnstile), GCP (Vertex SA, backups, WIF, GPU overflow), Supabase dev project | `make tf-validate` |
| [`office/`](office/README.md) | office network (OPNsense dual WAN, VLANs, firewall), WireGuard hub + per-site generator, UPS/NUT shutdown | P01/P02 |
| [`watchdog/`](watchdog/README.md) | Cloudflare Worker that pages when the office is dark | P01 |

## Architecture in one picture

```
 Customer site ──(WireGuard, outbound)──► OPNsense ──► k3s (office)
                                                     ├─ watchman-edge: cloudflared ◄──(outbound tunnel)── Cloudflare (WAF, Access, Turnstile) ◄── users / WhatsApp
                                                     ├─ watchman: gateway · notifier · ai-brain · web · stream-gateway (sts) · vision-worker (GPU sts)
                                                     ├─ watchman-data: Postgres (Supabase image + WAL-G) · Supabase services · backup-verify
                                                     ├─ nats: JetStream (R3 in prod)
                                                     └─ monitoring: Prometheus · Alertmanager · Grafana · Loki · Tempo · Alloy · OTel
 Off-site: GCS asia-south1 (WAL-G, Velero; CMEK, retention lock) · Vertex AI asia-south1 · Cloudflare watchdog
```

## Failure-mode coverage (infra-owned rows + infra support for others)

| ID | Implementation | Verified by |
|---|---|---|
| P01 office ISP failure | dual-WAN gateway groups + failover notes (office/README §3), cloudflared HA, both WAN IPs in DNS, external watchdog Worker, Alertmanager dead-man's switch | `infra/watchdog/test/logic.test.js` (6 P01 tests); `CloudflareTunnelDown` rule |
| P02 office power failure | NUT upsmon/upssched, early GPU shed, graceful drain script (NATS lame-duck, Postgres checkpoint), auto restart; JetStream durable consumers resume | shellcheck; runbook power-cut drill |
| P03 database down | JetStream 7-day buffers, readiness gating, WAL-G PITR, nightly restore test | promtool RPO test; `restore-verify.sh` |
| P04 NATS down | producer spool PVCs (vision-worker/stream-gateway), `ProducerSpoolActive` alert | rule check |
| P05 cross-tenant | default-deny NetworkPolicies, per-service NATS subject permissions, per-service DB roles, CI asserts RLS on every table | `infra/k8s/tests` (default-deny/PSS), `infra/nats/test.sh` (per-service subject permissions, KV isolation, `ops` DLQ user; `NATS_SERVER_BIN`/`NATS_BIN` override binaries), ci-supabase |
| P07 brute force | Cloudflare login rate limit, Turnstile, geo challenge | terraform validate |
| P12 secrets leak | gitleaks (full history), SealedSecrets + SOPS/age, `.gitignore`, rotation runbook | security.yml |
| V02/V03 DVR lockout / session limit | fake DVRs reproduce both (dvr-sim) for stream-gateway integration tests | `infra/compose/dvr-sim/test_dvr_sim.py` (`test_V02_*`, `test_V03_*`) |
| V04/V05/V08/V01 | fake camera channels: frozen (ch5), black (ch6), H.265 (ch7), flapping (ch8) | manual ffprobe run (see compose README) |

## Validation (all offline-capable; CI: `.github/workflows/ci-infra.yml`)

```
make obs-check obs-validate compose-validate k8s-validate tf-validate infra-test
actionlint && find infra -name '*.sh' -print0 | xargs -0 shellcheck
```
