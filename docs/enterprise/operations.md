# WatchMAN Operations

How WatchMAN is run in production: SLOs and error budgets, on-call, incident severity, change
management, DR drills and capacity planning. Tooling lives in `infra/` (see [infra/README.md](../../infra/README.md)).

## 1. SLOs (blueprint §4) and how they are measured

All SLOs are defined in one place — `infra/observability/build.py` — which generates recording rules,
burn-rate alerts (`infra/observability/prometheus/rules/slo.rules.yml`) and the Grafana dashboards.

| SLO | Target | SLI (Prometheus) | Error budget (30 d) |
|---|---|---|---|
| Critical alert event → WhatsApp delivered | p95 ≤ 30 s, p99 ≤ 60 s | `wm_alert_delivery_latency_seconds` (gateway: event `detected_at` → first `delivered` receipt), buckets at 30 and 60 s | 5% of critical alerts > 30 s; 1% > 60 s |
| Stream availability (excl. customer power/internet loss) | ≥ 99.0% per camera per month | stream-gateway `wm_sg_camera_state`: bad = `offline`; excluded = `unreachable`/`auth_failed` (customer side) → `wm:camera_sli_bad:gauge` | 7.2 h per camera per month |
| API availability | 99.9% | non-5xx ratio of `wm_gateway_http_requests_total` (`status` label) | 43 min / month |
| False alerts | ≤ 2 per analysed camera per day (after tuning) | `wm:false_alerts_per_camera:1d` from ❌ feedback | ticket when exceeded for 2 h |
| Assistant answer latency | p95 ≤ 15 s text, ≤ 25 s voice | ai-brain `wm_agent_latency_seconds{channel="whatsapp"|"whatsapp_voice"}` | 5% |
| RPO / RTO | ≤ 15 min / ≤ 1 h | `pg_stat_archiver_last_archive_age`; nightly restore test (heartbeat age, duration) | any breach pages |

Burn-rate alerting (Google SRE workbook): page at 14.4× over 1 h/5 m and 6× over 6 h/30 m; ticket at
3× over 1 d/2 h and 1× over 3 d/6 h. Policy when a budget is exhausted: feature freeze for that
component; only reliability work merges until the 30-day window recovers.

## 2. On-call

- **Rota**: founder + engineer(s), weekly, handover Monday 10:00 IST with a review of the past week's
  alerts. Secondary = founder during the first year.
- **Paging channels**: Alertmanager → notifier ops endpoint → WhatsApp + SMS to on-call; email copy.
  External watchdog pages directly (separate WhatsApp number + SMS) when the office is dark.
- **Response targets**: SEV1 acknowledge 5 min, SEV2 15 min, SEV3 next business day.
- **Tools on the phone**: Cloudflare Access to Grafana/Argo CD; WireGuard/WARP profile for kubectl;
  runbooks render on GitHub mobile.
- **Toil budget**: any alert that needed no action twice in a week gets fixed or deleted.

## 3. Incident severity

| Sev | Definition | Examples | Who / comms |
|---|---|---|---|
| **SEV1** | Customers not protected or data at risk | office down; no alerts delivered; DB down > 15 min; security incident; cross-tenant leak | incident lead + scribe; customer status message ≤ 30 min; CERT-In ≤ 6 h if security |
| **SEV2** | Degraded protection or SLO burning fast | WhatsApp failing with SMS fallback; one GPU down; mass DVR outage on our side; AI all-providers down | on-call leads; affected tenants informed if > 30 min |
| **SEV3** | Limited impact, workaround exists | single provider circuit open; one site's DVR auth failed; slow burn ticket | business hours |
| **SEV4** | Cosmetic / internal | dashboard bug | backlog |

Every SEV1/SEV2 gets a blameless post-incident review within 3–5 working days: timeline, impact
(alerts delayed/missed, minutes, tenants), root cause, what went well, action items with owners.

## 4. Change management

- **Code**: PR → CI (lint, tests, security, licence) → CODEOWNERS review → squash-merge with a
  Conventional Commit title. Main deploys to **staging** automatically (images.yml → deploy.yml).
- **Production**: semver tag `vX.Y.Z` → images built, signed → deploy workflow waits for approval in
  the `production` GitHub environment → env/prod branch → Argo CD → canary (Rollouts for gateway/ai-brain,
  partition canary for vision-worker) with automatic abort + revert.
- **Change windows**: production deploys Mon–Thu 11:00–16:00 IST (shops open, staff available);
  no deploys during festival peaks (Diwali/Akshaya Tritiya/Pongal weeks for jewellery) without founder sign-off.
- **Database**: expand → migrate → contract; migrations are backward compatible with the running
  version; db-migrate runs as an Argo CD PreSync hook.
- **Infrastructure**: Terraform plan on PR, apply of the saved, reviewed plan (`infra-apply` approval);
  helmfile diff reviewed before apply; OPNsense changes follow infra/office/README.md change sequence.
- **Models (A08)**: shadow evaluation on the replay set → per-tenant canary pin → fleet; rollback = re-pin.
- **Emergency changes**: allowed for SEV1 with retroactive PR within 24 h.

## 5. DR and resilience drills

| Drill | Frequency | Pass criteria |
|---|---|---|
| Restore test (automated `backup-verify`) | nightly | RPO heartbeat ≤ 15 min, RLS intact, restore ≤ 1 h |
| Manual PITR to a timestamp in staging | quarterly | data at target time, services resume, < 1 h |
| ISP failover (pull WAN1) | monthly | no SEV1; alert latency p95 < 60 s during switch |
| Power cut (UPS on battery → early shed → controlled shutdown → restart) | twice a year (before monsoon, before summer) | clean Postgres shutdown, no lost events, recovery < 20 min after power |
| NATS rebuild from bootstrap in staging | quarterly | streams/consumers recreated, no duplicates visible to users |
| GPU node loss (cordon GPU node; cloud overflow on) | twice a year | inference restored < 30 min |
| Watchdog end-to-end (block tunnel in staging) | quarterly | founder paged ≤ 4 min, recovery message |
| Full office-loss DR to GCP asia-south1 | yearly | critical tenants alerting again ≤ 4 h |
| Security tabletop (ransomware + CERT-In 6 h) | yearly | report drafted ≤ 6 h; backups proven immutable |

## 6. Capacity planning

### Cameras per GPU (planning numbers; the lab test in week 2 replaces them)
Substreams decoded with NVDEC, analysed at 2–5 fps with an RF-DETR/D-FINE class detector (TensorRT
FP16, 640 px) + ByteTrack; pose/OCR/face only on triggered crops; VLM verification is remote/on-demand.

| GPU | Detector throughput (FP16, batch 16) | Cameras @ 3 fps avg | Cameras @ 5 fps | Notes |
|---|---|---|---|---|
| RTX 4090 24 GB | ~900–1,100 img/s | ~200–250 | ~130–150 | NVDEC sessions not the bottleneck for H.264 D1 |
| RTX 5090 32 GB | ~1,200–1,500 img/s | ~250–300 | ~170–200 | time-sliced into 2 vision-worker shards |
| L4 24 GB (cloud overflow) | ~500–650 img/s | ~110–140 | ~70–90 | g2-standard-8, asia-south1 |

Rules of thumb: keep **≤ 70% average GPU utilisation** (headroom for event bursts, re-verification and
night IR profiles); counter/ANPR cameras at 5–10 fps on main stream count as 2–3 normal cameras;
add a GPU per 150–250 cameras (docs/06 hardware BOM).

### Other resources (per 100 analysed cameras)
| Resource | Need | Source |
|---|---|---|
| Office upload/download | ~60 Mbps inbound substreams + event clips (0.6 Mbps/camera) | dual ISP ≥ 300 Mbps each |
| stream-gateway | ~1 vCPU + 1 GB RAM; segment buffer 1 GB/camera (V11 quota) | 2 shards up to ~300 cameras |
| Postgres | events ~50 MB/day; embeddings ~30 MB/day | 500 GB NVMe lasts > 1 year at 300 cameras |
| Clips (SeaweedFS) | ~2–4 GB/day (15 s clips, 30–90 d tiers) | NAS 4×8 TB RAID 6 ≈ 16 TB usable |
| JetStream | WM_EVENTS ≤ 20 GB (7 d) | 60 GB PVC per NATS node |
| AI spend | verification of ~5–10% of rule hits; captioning of alerts | per-tenant budgets (A02) |

### Triggers to add capacity
- `GPUSaturated` (> 90% for 30 min) or 7-day average > 70% → order a GPU / enable overflow pool.
- `wm_sg_disk_usage_ratio` > 0.85 sustained → disk or per-camera quota.
- JetStream storage > 70% → raise PVC or investigate consumer lag.
- Postgres > 70% of disk or p95 query > 200 ms → index/partition review (events by month).
- Office inbound > 60% of the smaller ISP link → upgrade ISP2 (failover must still carry the load).

## 7. Routine operations calendar
- Daily: glance at *Platform overview*; DLQ empty; backup-verify green.
- Weekly: on-call handover; alert noise review; dependency PRs merged.
- Monthly: ISP failover test; perimeter audit; cost review (AI spend per tenant, cloud).
- Quarterly: DR drills above; access review; firmware review of customer DVR models; capacity forecast.
