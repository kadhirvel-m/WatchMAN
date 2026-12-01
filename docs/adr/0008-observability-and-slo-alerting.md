# ADR-0008: Observability from day one — OTel, Prometheus, Loki, Tempo, Grafana, SLO burn-rate alerts

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Platform engineering

## Context
The promise to customers is an SLO (event→WhatsApp p95 ≤ 30 s). A solo operator needs alerts that
fire on user impact, not on every blip, and evidence for incident reviews and CERT-In reports.

## Decision
Every service exposes `/metrics` (WatchMAN metrics contract in infra/observability/README.md), JSON
logs (shipped by Alloy to Loki, phone numbers masked) and OTLP traces (collector scrubs secrets,
tail-samples errors/slow/alert-path). SLOs are defined once in `infra/observability/build.py`, which
generates recording rules, multi-window multi-burn-rate alerts (1h/5m 14.4×, 6h/30m 6×, 1d/2h 3×,
3d/6h 1×), dashboards and k8s PrometheusRules. Rules have promtool unit tests in CI.

## Alternatives Considered
### Hosted observability (Datadog/Grafana Cloud)
- **Why not**: cost per host/series and sending customer-adjacent telemetry abroad.
### Threshold alerts only
- **Why not**: noisy at low traffic, blind to slow budget burn.

## Consequences
### Positive
- Alerts map to SLOs and runbooks; dashboards are code-reviewed.
### Negative
- Metric names become a contract services must follow.
### Risks
- Cardinality (tenant_id/camera_id labels) → camera-level series only from stream-gateway; budgets in Prometheus retentionSize.
