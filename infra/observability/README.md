# Observability (shared by docker-compose and k8s)

One source of truth for SLOs, alerts and dashboards (ADR-0008).

| Path | What |
|---|---|
| `build.py` | SLO definitions, metric names, dashboard builder; generates the files below (`make obs-gen`, CI runs `--check`) |
| `prometheus/rules/slo.rules.yml` | **generated**: SLI recording rules + multi-window multi-burn-rate alerts for every blueprint SLO |
| `prometheus/rules/platform.rules.yml` | hand-written operational alerts (services, cameras, NATS, notify, AI, GPU, data, edge) — each with `runbook_url` |
| `prometheus/tests/slo_test.yml` | promtool unit tests (burn rate pages, healthy does not, camera SLI exclusions, latency page, RPO) |
| `prometheus/prometheus.yml` | compose scrape config (k8s uses ServiceMonitors in `infra/k8s/base/monitoring.yaml`) |
| `alertmanager/` | routing (page → notifier ops webhook + email; ticket → email), inhibitions |
| `grafana/dashboards/*.json` | **generated**: platform, alert SLO, camera fleet, tenants, AI providers, NATS/DLQ, GPU, Postgres, logs |
| `grafana/provisioning/` | datasources (Prometheus, Loki, Tempo, Alertmanager) with trace↔log links |
| `loki/`, `tempo/`, `otel/`, `alloy/` | dev configs; prod values in `infra/k8s/platform/values/` |

Generated k8s copies: `infra/k8s/base/generated/{prometheusrules,grafana-dashboards,nats-bootstrap,supabase-db-init}.yaml`.

## SLOs → rules

| SLO (blueprint §4) | SLI | Alerts |
|---|---|---|
| Event → WhatsApp p95 ≤ 30 s / p99 ≤ 60 s (critical) | `wm_alert_delivery_latency_seconds` buckets le=30/60 | `SLOBurnAlertLatencyP95_{1h,6h,1d,3d}`, `..P99_*`, `AlertLatencyP95Above30s` |
| Stream availability ≥ 99% / camera / month | `wm_sg_camera_state`: bad=`offline`, excluded=`unreachable`/`auth_failed` | `SLOBurnStreamAvailability_*`, `CameraStreamMonthlySLOBreached` |
| API availability 99.9% | `wm_gateway_http_requests_total{status=~"5.."}` | `SLOBurnApiAvailability_*` |
| False alerts ≤ 2 / camera / day | `wm_alert_feedback_total{action="false_alarm"}` / analysed cameras | `FalseAlertRateAboveTarget` |
| Assistant p95 ≤ 15 s text / 25 s voice | `wm_agent_latency_seconds{channel}` le=15/25 | `SLOBurnAssistantLatency{Text,Voice}_*` |
| RPO ≤ 15 min, RTO ≤ 1 h | `pg_stat_archiver_last_archive_age`, restore-test CronJob | `WalArchiveRPOAtRisk/Breached`, `BackupRestoreVerificationStale` |

Burn windows: 1h/5m ×14.4 (page), 6h/30m ×6 (page), 1d/2h ×3 (ticket), 3d/6h ×1 (ticket).

## Metrics contract

Names verified against the service sources at the time of writing; the scrape config adds the
`service` label (compose static labels, k8s ServiceMonitor relabel) and `pod`/`shard` in k8s.

| Metric | Type / labels | Emitted by | Status |
|---|---|---|---|
| `wm_<svc>_http_requests_total` | counter `{route,method,status}` | gateway (`wm_gateway_`) | present; ai-brain/notifier/stream-gateway/web should expose the same shape |
| `wm_<svc>_http_request_duration_seconds` | histogram `{route,method}` | gateway | present |
| `wm_gateway_alerts_raised_total` / `_suppressed_total` | counter `{severity}` / `{reason}` | gateway | present |
| `wm_sg_camera_state` | gauge 0/1 `{tenant_id,camera_id,state}` | stream-gateway | present |
| `wm_sg_camera_fps_in`, `wm_sg_camera_bitrate_kbps`, `wm_sg_camera_reconnects_total`, `wm_sg_disk_usage_ratio`, `wm_sg_spool_bytes` | | stream-gateway | present |
| `wm_vw_frames_analysed_total`, `wm_vw_inference_seconds`, `wm_vw_cameras_assigned`, `wm_vw_events_published_total`, `wm_vw_alert_storms_total`, `wm_vw_spool_bytes` | | vision-worker | present |
| `wm_ai_requests_total{provider,task,outcome}`, `wm_ai_latency_seconds`, `wm_ai_cost_paise_total`, `wm_ai_circuit_state`, `wm_ai_fallbacks_total`, `wm_ai_budget_events_total`, `wm_agent_latency_seconds{channel}` | | ai-brain | present |
| `wm_alert_delivery_latency_seconds` | histogram `{severity,channel}`, buckets must include 30 and 60; observed once per alert at first `delivered` receipt, value = delivered_at − event `detected_at` | **gateway** (persists alert.delivery) | **requested** |
| `wm_alert_feedback_total` | counter `{tenant_id,rule_id,action}` from alert.ack | gateway | **requested** |
| `wm_notify_messages_total{channel,status}`, `wm_notify_dlq_total`, `wm_notify_escalations_total{level}`, `wm_whatsapp_quality_rating` (2/1/0) | | notifier | **requested** |
| `wm_agent_latency_seconds{channel="whatsapp_voice"}` | voice answers labelled separately from text (`whatsapp`) | ai-brain | **requested** |
| `tenant_id` on `wm_ai_cost_paise_total` | per-tenant spend panel | ai-brain | **requested** |

Logs: JSON lines per contracts §0; Alloy promotes only `level` to a label (tenant_id/trace_id as
structured metadata) and masks phone numbers/DVR passwords as defence in depth.
Traces: OTLP to the collector (`WM_OTEL_EXPORTER_OTLP_ENDPOINT`); set span attribute
`wm.pipeline=alert` on the alert path so tail sampling keeps 100% of those traces.
