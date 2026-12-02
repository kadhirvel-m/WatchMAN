#!/usr/bin/env python3
"""Single source of truth for WatchMAN SLOs, Grafana dashboards and generated k8s manifests.

Generates (commit the output; CI fails if it is stale: `make obs-gen && git diff --exit-code`):
  infra/observability/prometheus/rules/slo.rules.yml        SLO recording rules + multi-window burn-rate alerts
  infra/observability/grafana/dashboards/*.json            provisioned dashboards
  infra/k8s/base/generated/prometheusrules.yaml            PrometheusRule CRs (kube-prometheus-stack)
  infra/k8s/base/generated/grafana-dashboards.yaml         dashboard ConfigMaps (grafana sidecar)
  infra/k8s/base/generated/nats-bootstrap.yaml             ConfigMap with infra/nats stream/consumer/KV JSON
  infra/k8s/base/generated/supabase-db-init.yaml           ConfigMap with infra/compose/supabase/*.sql init scripts

Metric names are the WatchMAN metrics contract (infra/observability/README.md); change
them here only, then regenerate.

Stdlib + PyYAML only.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent
INFRA = ROOT.parent
RULES_DIR = ROOT / "prometheus" / "rules"
DASH_DIR = ROOT / "grafana" / "dashboards"
GEN_DIR = INFRA / "k8s" / "base" / "generated"
RUNBOOK = "https://github.com/watchman-ai/watchman/blob/main/docs/runbooks"

# --------------------------------------------------------------------------------------
# Metrics contract (names used by services). Keep in sync with README.md.
# --------------------------------------------------------------------------------------
M = {
    # --- emitted today by the services (names verified against their source) ---
    "gw_http_requests": "wm_gateway_http_requests_total",          # gateway {route,method,status}
    "gw_http_duration": "wm_gateway_http_request_duration_seconds",  # gateway histogram {route,method}
    "alerts_raised": "wm_gateway_alerts_raised_total",             # gateway {severity}
    "camera_state": "wm_sg_camera_state",                          # stream-gateway gauge 0/1 {tenant_id,camera_id,state}
    "camera_fps": "wm_sg_camera_fps_in",                           # {tenant_id,camera_id}
    "camera_bitrate": "wm_sg_camera_bitrate_kbps",
    "camera_reconnects": "wm_sg_camera_reconnects_total",
    "segment_disk_ratio": "wm_sg_disk_usage_ratio",                # V11 ring-buffer disk usage
    "events": "wm_vw_events_published_total",                      # vision-worker {rule_id,severity}
    "vision_frames": "wm_vw_frames_analysed_total",                # {camera_id} (+ pod/shard from scrape)
    "vision_infer": "wm_vw_inference_seconds",                     # histogram {model}
    "vision_shard_cameras": "wm_vw_cameras_assigned",
    "vision_storms": "wm_vw_alert_storms_total",                   # A05 storm collapses
    "assistant_latency": "wm_agent_latency_seconds",               # ai-brain histogram {channel}, buckets incl. 15, 25
    "ai_requests": "wm_ai_requests_total",                         # {provider,task,outcome}
    "ai_latency": "wm_ai_latency_seconds",                         # histogram {provider,task}
    "ai_cost": "wm_ai_cost_paise_total",                           # {provider,task}
    "ai_circuit": "wm_ai_circuit_state",                           # 0 closed, 1 half-open, 2 open {provider}
    "ai_fallbacks": "wm_ai_fallbacks_total",                       # {task}
    "ai_budget_events": "wm_ai_budget_events_total",               # {kind}
    # --- requested from services (contract additions; see infra/observability/README.md) ---
    "alert_latency": "wm_alert_delivery_latency_seconds",          # histogram {severity,channel}: event detected_at -> delivered
    "alert_feedback": "wm_alert_feedback_total",                   # {tenant_id,rule_id,action}
    "notify_messages": "wm_notify_messages_total",                 # notifier {channel,status}
    "notify_dlq": "wm_notify_dlq_total",
    "notify_escalations": "wm_notify_escalations_total",           # {level}
    "wa_quality": "wm_whatsapp_quality_rating",                    # 2 green, 1 yellow, 0 red
}
# Selectors spanning every service's HTTP metrics (each service prefixes its own namespace;
# the scrape config adds the `service` label).
HTTP_REQ = '{__name__=~"wm_.*http_requests_total"'
HTTP_DUR = '{__name__=~"wm_.*http_request_duration_seconds_bucket"'
SPOOL = '{__name__=~"wm_(vw|sg)_spool_bytes"}'
BUS = '{__name__=~"wm_.*(bus|consumer)_messages_total"}'

WINDOWS = ["5m", "30m", "1h", "2h", "6h", "1d", "3d", "30d"]

# Each SLO: error-ratio expression template with {w} for the window.
SLOS = [
    {
        "slo": "alert-latency-p95",
        "objective": 0.95,
        "desc": "Critical alert event -> WhatsApp delivered within 30 s (p95 <= 30 s)",
        "runbook": "whatsapp-number-ban.md",
        "error": f"1 - (sum(rate({M['alert_latency']}_bucket{{severity=\"critical\",le=\"30\"}}[{{w}}])) / sum(rate({M['alert_latency']}_count{{severity=\"critical\"}}[{{w}}])))",
    },
    {
        "slo": "alert-latency-p99",
        "objective": 0.99,
        "desc": "Critical alert event -> WhatsApp delivered within 60 s (p99 <= 60 s)",
        "runbook": "whatsapp-number-ban.md",
        "error": f"1 - (sum(rate({M['alert_latency']}_bucket{{severity=\"critical\",le=\"60\"}}[{{w}}])) / sum(rate({M['alert_latency']}_count{{severity=\"critical\"}}[{{w}}])))",
    },
    {
        "slo": "api-availability",
        "objective": 0.999,
        "desc": "Gateway API non-5xx ratio >= 99.9%",
        "runbook": "bad-deploy-rollback.md",
        "error": f"sum(rate({M['gw_http_requests']}{{status=~\"5..\"}}[{{w}}])) / sum(rate({M['gw_http_requests']}[{{w}}]))",
    },
    {
        "slo": "assistant-latency-text",
        "objective": 0.95,
        "desc": "WhatsApp assistant text answers within 15 s (p95)",
        "runbook": "ai-provider-outage.md",
        "error": f"1 - (sum(rate({M['assistant_latency']}_bucket{{channel=\"whatsapp\",le=\"15\"}}[{{w}}])) / sum(rate({M['assistant_latency']}_count{{channel=\"whatsapp\"}}[{{w}}])))",
    },
    {
        "slo": "assistant-latency-voice",
        "objective": 0.95,
        "desc": "WhatsApp assistant voice answers within 25 s (p95)",
        "runbook": "ai-provider-outage.md",
        "error": f"1 - (sum(rate({M['assistant_latency']}_bucket{{channel=\"whatsapp_voice\",le=\"25\"}}[{{w}}])) / sum(rate({M['assistant_latency']}_count{{channel=\"whatsapp_voice\"}}[{{w}}])))",
    },
    {
        "slo": "stream-availability",
        "objective": 0.99,
        "desc": "Camera streams available >= 99% (excluding customer power/internet loss), fleet average",
        "runbook": "mass-dvr-outage.md",
        "error": "avg(avg_over_time(wm:camera_sli_bad:gauge[{w}]))",
    },
]

# Multi-window multi-burn-rate (Google SRE workbook, 30-day budget).
BURN = [
    # (long, short, factor, severity, for)
    ("1h", "5m", 14.4, "page", "2m"),
    ("6h", "30m", 6, "page", "15m"),
    ("1d", "2h", 3, "ticket", "1h"),
    ("3d", "6h", 1, "ticket", "3h"),
]


def slo_rules() -> dict:
    st = M["camera_state"]
    rec = [
        # Stream SLI per camera: bad = stream lost while the DVR is reachable ("offline").
        # Excluded from the SLO (customer side, V01/V02/V12): unreachable, auth_failed.
        # Good: online, degraded, tampered (stream works; tamper is a separate alert).
        {"record": "wm:camera_sli_bad:gauge", "expr": f"max by (tenant_id, camera_id) ({st}{{state=\"offline\"}})"},
        {"record": "wm:camera_up:gauge", "expr": f"max by (tenant_id, camera_id) ({st}{{state=~\"online|degraded|tampered\"}})"},
        {"record": "wm:camera_customer_outage:gauge", "expr": f"max by (tenant_id, camera_id) ({st}{{state=~\"unreachable|auth_failed\"}})"},
        {"record": "wm:analysed_cameras:count", "expr": f"count by (tenant_id) (max by (tenant_id, camera_id) ({st}))"},
        {
            "record": "wm:false_alerts_per_camera:1d",
            "expr": f"sum by (tenant_id) (increase({M['alert_feedback']}{{action=\"false_alarm\"}}[1d])) / clamp_min(wm:analysed_cameras:count, 1)",
        },
        {
            "record": "wm:alert_latency_seconds:p95_5m",
            "expr": f"histogram_quantile(0.95, sum by (le) (rate({M['alert_latency']}_bucket{{severity=\"critical\"}}[5m])))",
        },
        {
            "record": "wm:alert_latency_seconds:p99_5m",
            "expr": f"histogram_quantile(0.99, sum by (le) (rate({M['alert_latency']}_bucket{{severity=\"critical\"}}[5m])))",
        },
    ]
    for s in SLOS:
        for w in WINDOWS:
            rec.append({"record": f"slo:sli_error:ratio_rate{w}", "expr": s["error"].replace("{w}", w), "labels": {"slo": s["slo"]}})
        rec.append({"record": "slo:objective:ratio", "expr": f"vector({s['objective']})", "labels": {"slo": s["slo"]}})
    alerts = []
    for s in SLOS:
        budget = round(1 - s["objective"], 6)
        for long, short, factor, sev, dur in BURN:
            thr = round(factor * budget, 6)
            name = "SLOBurn" + "".join(p.capitalize() for p in s["slo"].split("-")) + "_" + long
            alerts.append(
                {
                    "alert": name,
                    "expr": f"slo:sli_error:ratio_rate{long}{{slo=\"{s['slo']}\"}} > {thr} and slo:sli_error:ratio_rate{short}{{slo=\"{s['slo']}\"}} > {thr}",
                    "for": dur,
                    "labels": {"severity": sev, "slo": s["slo"], "burn_window": f"{long}/{short}"},
                    "annotations": {
                        "summary": f"{s['slo']}: burning error budget {factor}x ({long}/{short})",
                        "description": f"{s['desc']}. Error ratio over {long} is {{{{ $value | humanizePercentage }}}} (budget {budget:.3%}).",
                        "runbook_url": f"{RUNBOOK}/{s['runbook']}",
                        "dashboard": "/d/wm-alert-slo",
                    },
                }
            )
    alerts += [
        {
            "alert": "CameraStreamMonthlySLOBreached",
            "expr": "avg_over_time(wm:camera_sli_bad:gauge[30d]) > 0.01",
            "for": "1h",
            "labels": {"severity": "ticket", "slo": "stream-availability"},
            "annotations": {
                "summary": "Camera {{ $labels.camera_id }} (tenant {{ $labels.tenant_id }}) below 99% monthly stream availability",
                "description": "Unavailability not explained by customer power/internet loss is {{ $value | humanizePercentage }} over 30d.",
                "runbook_url": f"{RUNBOOK}/mass-dvr-outage.md",
            },
        },
        {
            "alert": "FalseAlertRateAboveTarget",
            "expr": "wm:false_alerts_per_camera:1d > 2",
            "for": "2h",
            "labels": {"severity": "ticket", "slo": "false-alerts"},
            "annotations": {
                "summary": "Tenant {{ $labels.tenant_id }} has {{ $value | humanize }} false alerts per camera per day (target <= 2)",
                "description": "Tune rule thresholds/zones or enable verification for the noisiest rules (see Per-tenant usage dashboard).",
                "runbook_url": f"{RUNBOOK}/customer-onboarding.md",
            },
        },
        {
            "alert": "AlertLatencyP95Above30s",
            "expr": "wm:alert_latency_seconds:p95_5m > 30",
            "for": "10m",
            "labels": {"severity": "page", "slo": "alert-latency-p95"},
            "annotations": {
                "summary": "Critical alert p95 latency {{ $value | humanizeDuration }} (> 30 s)",
                "runbook_url": f"{RUNBOOK}/whatsapp-number-ban.md",
            },
        },
        {
            "alert": "WalArchiveRPOAtRisk",
            "expr": "pg_stat_archiver_last_archive_age > 600",
            "for": "2m",
            "labels": {"severity": "ticket", "slo": "rpo"},
            "annotations": {
                "summary": "Last WAL segment archived {{ $value | humanizeDuration }} ago (RPO target 15 min)",
                "runbook_url": f"{RUNBOOK}/db-restore-pitr.md",
            },
        },
        {
            "alert": "WalArchiveRPOBreached",
            "expr": "pg_stat_archiver_last_archive_age > 900 or rate(pg_stat_archiver_failed_count[10m]) > 0",
            "for": "1m",
            "labels": {"severity": "page", "slo": "rpo"},
            "annotations": {
                "summary": "WAL archiving stalled or failing: RPO 15 min breached",
                "runbook_url": f"{RUNBOOK}/db-restore-pitr.md",
            },
        },
        {
            "alert": "BackupRestoreVerificationStale",
            "expr": "time() - max(kube_cronjob_status_last_successful_time{cronjob=\"backup-verify\"}) > 26 * 3600",
            "for": "15m",
            "labels": {"severity": "ticket", "slo": "rto"},
            "annotations": {
                "summary": "Nightly restore test has not succeeded for > 26 h (RTO 1 h cannot be asserted)",
                "runbook_url": f"{RUNBOOK}/db-restore-pitr.md",
            },
        },
    ]
    return {
        "groups": [
            {"name": "wm-slo-recording", "interval": "1m", "rules": rec},
            {"name": "wm-slo-alerts", "rules": alerts},
        ]
    }


# --------------------------------------------------------------------------------------
# Grafana dashboards
# --------------------------------------------------------------------------------------
PROM = {"type": "prometheus", "uid": "prometheus"}
LOKI = {"type": "loki", "uid": "loki"}


class Dash:
    def __init__(self, uid: str, title: str, tags: list[str], variables: list[dict] | None = None):
        self.uid, self.title, self.tags = uid, title, tags
        self.panels: list[dict] = []
        self.variables = variables or []
        self.y = 0
        self.x = 0
        self.row_h = 0
        self.next_id = 1

    def _place(self, w: int, h: int) -> dict:
        if self.x + w > 24:
            self.x = 0
            self.y += self.row_h
            self.row_h = 0
        pos = {"x": self.x, "y": self.y, "w": w, "h": h}
        self.x += w
        self.row_h = max(self.row_h, h)
        return pos

    def row(self, title: str) -> "Dash":
        if self.x:
            self.x = 0
            self.y += self.row_h
            self.row_h = 0
        self.panels.append({"id": self.next_id, "type": "row", "title": title, "collapsed": False,
                            "gridPos": {"x": 0, "y": self.y, "w": 24, "h": 1}, "panels": []})
        self.next_id += 1
        self.y += 1
        return self

    def panel(self, kind: str, title: str, targets: list[tuple[str, str]] | list[str], w: int = 12, h: int = 8,
              unit: str = "short", thresholds: list[tuple[str, float | None]] | None = None, ds: dict = PROM,
              desc: str = "", extra: dict | None = None) -> "Dash":
        tg = []
        for i, t in enumerate(targets):
            expr, legend = (t, "") if isinstance(t, str) else t
            tgt = {"refId": chr(65 + i), "datasource": ds, "expr": expr, "legendFormat": legend}
            if kind == "table":
                tgt.update({"format": "table", "instant": True})
            tg.append(tgt)
        steps = [{"color": c, "value": v} for c, v in (thresholds or [("green", None)])]
        p = {
            "id": self.next_id,
            "type": kind,
            "title": title,
            "description": desc,
            "datasource": ds,
            "gridPos": self._place(w, h),
            "targets": tg,
            "fieldConfig": {"defaults": {"unit": unit, "thresholds": {"mode": "absolute", "steps": steps}}, "overrides": []},
            "options": {},
        }
        if kind == "timeseries":
            p["options"] = {"legend": {"displayMode": "table", "placement": "bottom", "calcs": ["lastNotNull", "max"]},
                            "tooltip": {"mode": "multi"}}
        if kind == "stat":
            p["options"] = {"reduceOptions": {"calcs": ["lastNotNull"]}, "colorMode": "background", "graphMode": "area"}
        if kind == "logs":
            p["options"] = {"showTime": True, "wrapLogMessage": True, "sortOrder": "Descending"}
        if extra:
            p.update(extra)
        self.next_id += 1
        self.panels.append(p)
        return self

    def json(self) -> dict:
        return {
            "uid": self.uid,
            "title": self.title,
            "tags": ["watchman"] + self.tags,
            "timezone": "Asia/Kolkata",
            "schemaVersion": 39,
            "version": 1,
            "editable": False,
            "graphTooltip": 1,
            "refresh": "30s",
            "time": {"from": "now-6h", "to": "now"},
            "templating": {"list": self.variables},
            "annotations": {"list": [{
                "name": "Deploys", "datasource": PROM, "enable": True, "iconColor": "purple",
                "expr": "changes(kube_deployment_status_observed_generation{namespace=~\"watchman.*\"}[2m]) > 0",
                "titleFormat": "deploy {{deployment}}",
            }]},
            "links": [{"title": "Runbooks", "type": "link", "url": RUNBOOK, "targetBlank": True}],
            "panels": self.panels,
        }


def var(name: str, query: str, label: str | None = None, multi: bool = True) -> dict:
    return {
        "name": name, "label": label or name, "type": "query", "datasource": PROM,
        "query": {"query": query, "refId": name}, "refresh": 2, "includeAll": True, "multi": multi,
        "current": {"selected": True, "text": "All", "value": "$__all"}, "sort": 1,
    }


TENANT = var("tenant_id", "label_values(wm:analysed_cameras:count, tenant_id)", "Tenant")
SERVICE = var("service", 'label_values({__name__=~"wm_.*http_requests_total"}, service)', "Service")
RED_GREEN = [("red", None), ("orange", 0.99), ("green", 0.999)]


def dashboards() -> list[Dash]:
    d: list[Dash] = []
    st = M["camera_state"]

    # 1. Platform overview -----------------------------------------------------------
    p = Dash("wm-platform", "WatchMAN / Platform overview", ["overview"], [SERVICE])
    p.row("Golden signals")
    p.panel("stat", "API availability (30d)", ["1 - slo:sli_error:ratio_rate30d{slo=\"api-availability\"}"], w=6, h=5,
            unit="percentunit", thresholds=RED_GREEN)
    p.panel("stat", "Critical alert p95 (5m)", ["wm:alert_latency_seconds:p95_5m"], w=6, h=5, unit="s",
            thresholds=[("green", None), ("orange", 20), ("red", 30)])
    p.panel("stat", "Cameras streaming", ["sum(wm:camera_up:gauge)"], w=6, h=5)
    p.panel("stat", "Targets up", ["sum(up{job=~\"wm-.*\"}) / count(up{job=~\"wm-.*\"})"], w=6, h=5,
            unit="percentunit", thresholds=[("red", None), ("orange", 0.9), ("green", 1)])
    p.panel("timeseries", "Request rate by service", [(f"sum by (service) (rate({HTTP_REQ},service=~\"$service\"}}[5m]))", "{{service}}")], unit="reqps")
    p.panel("timeseries", "5xx ratio by service", [(f"sum by (service) (rate({HTTP_REQ},service=~\"$service\",status=~\"5..\"}}[5m])) / sum by (service) (rate({HTTP_REQ},service=~\"$service\"}}[5m]))", "{{service}}")], unit="percentunit")
    p.panel("timeseries", "p95 latency by service", [(f"histogram_quantile(0.95, sum by (service, le) (rate({HTTP_DUR},service=~\"$service\"}}[5m])))", "{{service}}")], unit="s")
    p.panel("timeseries", "Pod restarts (15m)", [("sum by (container) (increase(kube_pod_container_status_restarts_total{namespace=~\"watchman.*\"}[15m]))", "{{container}}")])
    p.row("Pipeline")
    p.panel("timeseries", "Events published / alerts raised per min", [(f"sum(rate({M['events']}[5m]))*60", "events"), (f"sum(rate({M['alerts_raised']}[5m]))*60", "alerts")])
    p.panel("timeseries", "NATS consumer pending", [("sum by (consumer_name) (jetstream_consumer_num_pending)", "{{consumer_name}}")])
    p.row("Firing alerts")
    p.panel("table", "Firing alerts", ["ALERTS{alertstate=\"firing\"}"], w=24, h=8)
    d.append(p)

    # 2. Alert pipeline SLO ----------------------------------------------------------
    a = Dash("wm-alert-slo", "WatchMAN / Alert pipeline latency SLO", ["slo", "alerts"])
    a.row("Event -> WhatsApp delivered (critical)")
    a.panel("stat", "p95 (5m) target <= 30 s", ["wm:alert_latency_seconds:p95_5m"], w=6, h=5, unit="s",
            thresholds=[("green", None), ("orange", 20), ("red", 30)])
    a.panel("stat", "p99 (5m) target <= 60 s", ["wm:alert_latency_seconds:p99_5m"], w=6, h=5, unit="s",
            thresholds=[("green", None), ("orange", 45), ("red", 60)])
    a.panel("stat", "p95 SLO budget remaining (30d)", ["1 - (slo:sli_error:ratio_rate30d{slo=\"alert-latency-p95\"} / 0.05)"], w=6, h=5,
            unit="percentunit", thresholds=[("red", None), ("orange", 0.25), ("green", 0.5)])
    a.panel("stat", "p99 SLO budget remaining (30d)", ["1 - (slo:sli_error:ratio_rate30d{slo=\"alert-latency-p99\"} / 0.01)"], w=6, h=5,
            unit="percentunit", thresholds=[("red", None), ("orange", 0.25), ("green", 0.5)])
    a.panel("timeseries", "Latency quantiles", [
        (f"histogram_quantile(0.50, sum by (le) (rate({M['alert_latency']}_bucket{{severity=\"critical\"}}[5m])))", "p50"),
        ("wm:alert_latency_seconds:p95_5m", "p95"), ("wm:alert_latency_seconds:p99_5m", "p99")], unit="s", w=12)
    a.panel("timeseries", "Burn rate (1h / 6h) p95 SLO", [
        ("slo:sli_error:ratio_rate1h{slo=\"alert-latency-p95\"} / 0.05", "1h"),
        ("slo:sli_error:ratio_rate6h{slo=\"alert-latency-p95\"} / 0.05", "6h")], w=12,
        thresholds=[("green", None), ("orange", 6), ("red", 14.4)])
    a.panel("timeseries", "Latency by channel (p95)", [(f"histogram_quantile(0.95, sum by (channel, le) (rate({M['alert_latency']}_bucket[5m])))", "{{channel}}")], unit="s")
    a.panel("timeseries", "Deliveries by status", [(f"sum by (channel, status) (rate({M['notify_messages']}[5m]))*60", "{{channel}} {{status}}")])
    a.panel("timeseries", "Escalations by level", [(f"sum by (level) (increase({M['notify_escalations']}[15m]))", "L{{level}}")])
    a.panel("timeseries", "Dead letters", [(f"sum(increase({M['notify_dlq']}[15m]))", "notifier dlq/15m"), ("sum(jetstream_consumer_num_pending{consumer_name=\"ops-dlq\"})", "WM_DLQ pending")])
    a.panel("stat", "WhatsApp quality rating", [M["wa_quality"]], w=6, h=5,
            thresholds=[("red", None), ("orange", 1), ("green", 2)],
            extra={"fieldConfig": {"defaults": {"mappings": [{"type": "value", "options": {"0": {"text": "RED"}, "1": {"text": "YELLOW"}, "2": {"text": "GREEN"}}}],
                                                "thresholds": {"mode": "absolute", "steps": [{"color": "red", "value": None}, {"color": "orange", "value": 1}, {"color": "green", "value": 2}]}}, "overrides": []}})
    a.panel("stat", "Alerts suppressed (24h)", ["sum(increase(wm_gateway_alerts_suppressed_total[24h]))"], w=6, h=5)
    d.append(a)

    # 3. Camera fleet health ---------------------------------------------------------
    c = Dash("wm-cameras", "WatchMAN / Camera fleet health", ["cameras", "stream-gateway"], [TENANT])
    sel = 'tenant_id=~"$tenant_id"'
    c.row("Fleet")
    for stt, col in [("online", "green"), ("degraded", "orange"), ("offline", "red"), ("tampered", "red"), ("auth_failed", "purple"), ("unreachable", "red")]:
        c.panel("stat", stt, [f"sum({st}{{{sel},state=\"{stt}\"}}) or vector(0)"], w=4, h=5,
                thresholds=[("green", None)] if stt == "online" else [("green", None), (col, 1)])
    c.panel("stat", "Stream availability 30d (SLO 99%)", ["1 - slo:sli_error:ratio_rate30d{slo=\"stream-availability\"}"], w=6, h=5,
            unit="percentunit", thresholds=[("red", None), ("orange", 0.99), ("green", 0.995)])
    c.panel("stat", "Cameras in customer outage (V01/V02/V12)", [f"sum(wm:camera_customer_outage:gauge{{{sel}}}) or vector(0)"], w=6, h=5,
            thresholds=[("green", None), ("orange", 1)])
    c.panel("timeseries", "Cameras by state", [(f"sum by (state) ({st}{{{sel}}})", "{{state}}")], w=12)
    c.panel("timeseries", "Reconnects / 15m (top 10)", [(f"topk(10, sum by (camera_id) (increase({M['camera_reconnects']}{{{sel}}}[15m])))", "{{camera_id}}")])
    c.panel("timeseries", "Input fps (bottom 10)", [(f"bottomk(10, {M['camera_fps']}{{{sel}}})", "{{camera_id}}")])
    c.panel("timeseries", "Bitrate kbps (bottom 10, V09)", [(f"bottomk(10, {M['camera_bitrate']}{{{sel}}})", "{{camera_id}}")])
    c.panel("timeseries", "Segment buffer disk usage (V11, alert at 85%)", [(f"max by (pod) ({M['segment_disk_ratio']})", "{{pod}}")], unit="percentunit",
            thresholds=[("green", None), ("orange", 0.85), ("red", 0.95)])
    c.panel("table", "Cameras not streaming", [f"{st}{{{sel},state!~\"online|degraded\"}} == 1"], w=12)
    c.panel("logs", "stream-gateway warnings", ['{service="stream-gateway"} | json | level=~"warn|error"'], w=24, ds=LOKI)
    d.append(c)

    # 4. Per-tenant usage ------------------------------------------------------------
    t = Dash("wm-tenants", "WatchMAN / Per-tenant usage", ["tenants", "billing"], [TENANT])
    tsel = 'tenant_id=~"$tenant_id"'
    t.panel("table", "Analysed cameras", [f"wm:analysed_cameras:count{{{tsel}}}"], w=8)
    t.panel("table", "False alerts / camera / day (target <= 2)", [f"wm:false_alerts_per_camera:1d{{{tsel}}}"], w=8)
    t.panel("table", "Cameras not streaming", [f"count by (tenant_id) ({st}{{{tsel},state!~\"online|degraded\"}} == 1)"], w=8)
    t.panel("timeseries", "Events by rule (top 15, 1h)", [(f"topk(15, sum by (rule_id) (increase({M['events']}[1h])))", "{{rule_id}}")])
    t.panel("timeseries", "Alert feedback", [(f"sum by (action) (increase({M['alert_feedback']}{{{tsel}}}[1h]))", "{{action}}")])
    t.panel("timeseries", "AI spend by task (INR/day)", [(f"sum by (task) (increase({M['ai_cost']}[1d])) / 100", "{{task}}")], unit="currencyINR",
            desc="Per-tenant split needs tenant_id on wm_ai_cost_paise_total (requested contract addition).")
    t.panel("timeseries", "AI budget events (A02)", [(f"sum by (kind) (increase({M['ai_budget_events']}[1h]))", "{{kind}}")])
    t.panel("timeseries", "WhatsApp messages by status", [(f"sum by (status) (increase({M['notify_messages']}{{channel=\"whatsapp\"}}[1h]))", "{{status}}")])
    d.append(t)

    # 5. AI providers ----------------------------------------------------------------
    prov = var("provider", f"label_values({M['ai_requests']}, provider)", "Provider")
    ai = Dash("wm-ai", "WatchMAN / AI providers latency, cost, errors", ["ai", "ai-brain"], [prov])
    psel = 'provider=~"$provider"'
    ai.panel("timeseries", "Requests by provider/outcome", [(f"sum by (provider, outcome) (rate({M['ai_requests']}{{{psel}}}[5m]))", "{{provider}} {{outcome}}")], unit="reqps")
    ai.panel("timeseries", "Error ratio by provider", [(f"sum by (provider) (rate({M['ai_requests']}{{{psel},outcome!=\"ok\"}}[5m])) / sum by (provider) (rate({M['ai_requests']}{{{psel}}}[5m]))", "{{provider}}")], unit="percentunit")
    ai.panel("timeseries", "p95 latency by provider/task", [(f"histogram_quantile(0.95, sum by (provider, task, le) (rate({M['ai_latency']}_bucket{{{psel}}}[5m])))", "{{provider}} {{task}}")], unit="s")
    ai.panel("timeseries", "Circuit breaker state (2=open)", [(f"{M['ai_circuit']}{{{psel}}}", "{{provider}}")], thresholds=[("green", None), ("orange", 1), ("red", 2)])
    ai.panel("timeseries", "Fallbacks by task (A01)", [(f"sum by (task) (increase({M['ai_fallbacks']}[15m]))", "{{task}}")])
    ai.panel("timeseries", "Spend INR/hour by provider/task", [(f"sum by (provider, task) (increase({M['ai_cost']}{{{psel}}}[1h])) / 100", "{{provider}} {{task}}")], unit="currencyINR")
    ai.panel("timeseries", "Assistant answer p95 (text <= 15 s, voice <= 25 s)", [(f"histogram_quantile(0.95, sum by (channel, le) (rate({M['assistant_latency']}_bucket[5m])))", "{{channel}}")], unit="s")
    ai.panel("timeseries", "Verification outcomes", [("sum by (status) (rate(wm_verify_results_total[5m]))", "{{status}}")])
    ai.panel("logs", "ai-brain errors", ['{service="ai-brain"} | json | level="error"'], w=24, ds=LOKI)
    d.append(ai)

    # 6. NATS / DLQ --------------------------------------------------------------------
    n = Dash("wm-nats", "WatchMAN / NATS JetStream and DLQ", ["nats", "dlq"])
    n.panel("stat", "DLQ messages (WM_DLQ)", ["sum(jetstream_stream_total_messages{stream_name=\"WM_DLQ\"})"], w=6, h=5, thresholds=[("green", None), ("orange", 1), ("red", 100)])
    n.panel("stat", "Max consumer pending", ["max(jetstream_consumer_num_pending)"], w=6, h=5, thresholds=[("green", None), ("orange", 1000), ("red", 10000)])
    n.panel("stat", "JetStream storage used", ["sum(jetstream_server_total_bytes) / sum(jetstream_server_max_storage)"], w=6, h=5, unit="percentunit",
            thresholds=[("green", None), ("orange", 0.7), ("red", 0.85)])
    n.panel("stat", "Producer spool (P04)", [f"sum({SPOOL})"], w=6, h=5, unit="bytes", thresholds=[("green", None), ("orange", 1)])
    n.panel("timeseries", "Stream messages", [("sum by (stream_name) (jetstream_stream_total_messages)", "{{stream_name}}")])
    n.panel("timeseries", "Consumer pending", [("sum by (stream_name, consumer_name) (jetstream_consumer_num_pending)", "{{stream_name}}/{{consumer_name}}")])
    n.panel("timeseries", "Ack pending", [("sum by (consumer_name) (jetstream_consumer_num_ack_pending)", "{{consumer_name}}")])
    n.panel("timeseries", "Redeliveries", [("sum by (consumer_name) (rate(jetstream_consumer_num_redelivered[5m]))", "{{consumer_name}}")])
    n.panel("timeseries", "Bus messages by outcome", [(f"sum by (service, outcome) (rate({BUS}[5m]))", "{{service}} {{outcome}}")])
    n.panel("timeseries", "Connections / slow consumers", [("sum(gnatsd_varz_connections)", "connections"), ("sum(gnatsd_varz_slow_consumers)", "slow consumers")])
    d.append(n)

    # 7. GPU ---------------------------------------------------------------------------
    g = Dash("wm-gpu", "WatchMAN / GPU (DCGM) and vision workers", ["gpu", "vision-worker"])
    g.panel("timeseries", "GPU utilisation", [("avg by (Hostname, gpu) (DCGM_FI_DEV_GPU_UTIL)", "{{Hostname}} gpu{{gpu}}")], unit="percent")
    g.panel("timeseries", "GPU memory used", [("DCGM_FI_DEV_FB_USED / (DCGM_FI_DEV_FB_USED + DCGM_FI_DEV_FB_FREE)", "{{Hostname}} gpu{{gpu}}")], unit="percentunit",
            thresholds=[("green", None), ("orange", 0.85), ("red", 0.95)])
    g.panel("timeseries", "Temperature", [("DCGM_FI_DEV_GPU_TEMP", "{{Hostname}} gpu{{gpu}}")], unit="celsius", thresholds=[("green", None), ("orange", 80), ("red", 87)])
    g.panel("timeseries", "Power", [("DCGM_FI_DEV_POWER_USAGE", "{{Hostname}} gpu{{gpu}}")], unit="watt")
    g.panel("timeseries", "NVDEC utilisation", [("DCGM_FI_DEV_DEC_UTIL", "{{Hostname}} gpu{{gpu}}")], unit="percent")
    g.panel("timeseries", "XID errors", [("DCGM_FI_DEV_XID_ERRORS", "{{Hostname}} gpu{{gpu}}")])
    g.panel("timeseries", "Frames analysed / s per shard", [(f"sum by (shard) (rate({M['vision_frames']}[5m]))", "shard {{shard}}")])
    g.panel("timeseries", "Inference p95 per shard", [(f"histogram_quantile(0.95, sum by (shard, le) (rate({M['vision_infer']}_bucket[5m])))", "shard {{shard}}")], unit="s")
    g.panel("timeseries", "Cameras per shard (capacity planning)", [(f"sum by (shard) ({M['vision_shard_cameras']})", "shard {{shard}}")])
    g.panel("timeseries", "Vision worker restarts (A07)", [("sum by (pod) (increase(kube_pod_container_status_restarts_total{container=\"vision-worker\"}[15m]))", "{{pod}}")])
    d.append(g)

    # 8. Postgres ----------------------------------------------------------------------
    pg = Dash("wm-postgres", "WatchMAN / Postgres (Supabase)", ["postgres", "supabase"])
    pg.panel("stat", "Up", ["pg_up"], w=4, h=5, thresholds=[("red", None), ("green", 1)])
    pg.panel("stat", "Connections used", ["sum(pg_stat_activity_count) / max(pg_settings_max_connections)"], w=5, h=5, unit="percentunit",
             thresholds=[("green", None), ("orange", 0.7), ("red", 0.9)])
    pg.panel("stat", "WAL archive age (RPO 15 min)", ["pg_stat_archiver_last_archive_age"], w=5, h=5, unit="s",
             thresholds=[("green", None), ("orange", 600), ("red", 900)])
    pg.panel("stat", "Archive failures (24h)", ["increase(pg_stat_archiver_failed_count[24h])"], w=5, h=5, thresholds=[("green", None), ("red", 1)])
    pg.panel("stat", "DB size", ["sum(pg_database_size_bytes)"], w=5, h=5, unit="bytes")
    pg.panel("timeseries", "Transactions / s", [("sum(rate(pg_stat_database_xact_commit[5m]))", "commit"), ("sum(rate(pg_stat_database_xact_rollback[5m]))", "rollback")], unit="ops")
    pg.panel("timeseries", "Connections by state", [("sum by (state) (pg_stat_activity_count)", "{{state}}")])
    pg.panel("timeseries", "Cache hit ratio", [("sum(rate(pg_stat_database_blks_hit[5m])) / (sum(rate(pg_stat_database_blks_hit[5m])) + sum(rate(pg_stat_database_blks_read[5m])))", "hit ratio")], unit="percentunit")
    pg.panel("timeseries", "Deadlocks / conflicts", [("sum(increase(pg_stat_database_deadlocks[15m]))", "deadlocks"), ("sum(increase(pg_stat_database_conflicts[15m]))", "conflicts")])
    pg.panel("timeseries", "Longest transaction", [("max(pg_stat_activity_max_tx_duration)", "max tx s")], unit="s")
    pg.panel("timeseries", "Replication lag (if replica)", [("pg_replication_lag_seconds", "{{instance}}")], unit="s")
    d.append(pg)

    # 9. Logs & traces explorer ------------------------------------------------------
    lg = Dash("wm-logs", "WatchMAN / Logs and traces", ["logs"], [
        {"name": "svc", "label": "Service", "type": "custom", "query": "gateway,notifier,stream-gateway,vision-worker,ai-brain,web",
         "includeAll": True, "multi": True, "current": {"text": "All", "value": "$__all"}},
        {"name": "q", "label": "Search", "type": "textbox", "query": ""},
    ])
    lg.panel("timeseries", "Errors by service", [('sum by (service) (count_over_time({service=~"$svc"} | json | level="error" [5m]))', "{{service}}")], w=24, ds=LOKI)
    lg.panel("logs", "Logs", ['{service=~"$svc"} |= "$q" | json'], w=24, h=16, ds=LOKI,
             desc="JSON logs; trace_id links to Tempo via derived field. Phone numbers are masked at source (contracts §0).")
    d.append(lg)
    return d


# --------------------------------------------------------------------------------------
# k8s generated manifests
# --------------------------------------------------------------------------------------
def k8s_dashboards(dash: list[Dash]) -> list[dict]:
    return [{
        "apiVersion": "v1",
        "kind": "ConfigMap",
        "metadata": {"name": f"grafana-dashboard-{x.uid}", "namespace": "watchman", "labels": {"grafana_dashboard": "1", "app.kubernetes.io/part-of": "watchman"},
                     "annotations": {"grafana_folder": "WatchMAN"}},
        "data": {f"{x.uid}.json": json.dumps(x.json(), indent=1, sort_keys=True)},
    } for x in dash]


def k8s_db_init() -> dict:
    sup = INFRA / "compose" / "supabase"
    data = {f"99-{n}.sql": (sup / f"{n}.sql").read_text() for n in ("roles", "jwt", "realtime", "watchman")}
    return {"apiVersion": "v1", "kind": "ConfigMap",
            "metadata": {"name": "supabase-db-init", "namespace": "watchman-data", "labels": {"app.kubernetes.io/part-of": "watchman"}},
            "data": data}


def k8s_nats_bootstrap() -> dict:
    nats = INFRA / "nats"
    data = {"bootstrap.sh": (nats / "bootstrap.sh").read_text()}
    for f in sorted((nats / "streams").glob("*.json")):
        data[f"streams__{f.name}"] = f.read_text()
    for f in sorted([*(nats / "consumers").glob("*.json"), *(nats / "consumers").glob("*.json.tmpl")]):
        data[f"consumers__{f.name}"] = f.read_text()
    for f in sorted([*(nats / "kv").glob("*.json"), *(nats / "kv").glob("*.json.tmpl")]):
        data[f"kv__{f.name}"] = f.read_text()
    return {"apiVersion": "v1", "kind": "ConfigMap",
            "metadata": {"name": "nats-bootstrap", "namespace": "watchman", "labels": {"app.kubernetes.io/part-of": "watchman"}}, "data": data}


class _Dumper(yaml.SafeDumper):
    pass


def _str_presenter(dumper, data):
    if "\n" in data:
        return dumper.represent_scalar("tag:yaml.org,2002:str", data, style="|")
    return dumper.represent_scalar("tag:yaml.org,2002:str", data)


_Dumper.add_representer(str, _str_presenter)


def dump(obj) -> str:
    return yaml.dump(obj, Dumper=_Dumper, sort_keys=False, width=200, allow_unicode=True)


HEADER = "# GENERATED by infra/observability/build.py - do not edit by hand.\n"


def main() -> int:
    check = "--check" in sys.argv
    outputs: dict[Path, str] = {}
    outputs[RULES_DIR / "slo.rules.yml"] = HEADER + dump(slo_rules())
    dash = dashboards()
    for x in dash:
        outputs[DASH_DIR / f"{x.uid}.json"] = json.dumps(x.json(), indent=2, sort_keys=True) + "\n"
    rule_files = sorted(RULES_DIR.glob("*.yml"))
    if RULES_DIR / "slo.rules.yml" not in rule_files:
        rule_files.append(RULES_DIR / "slo.rules.yml")
    # build PrometheusRules from the *new* content of slo.rules.yml
    prs = []
    for f in sorted(set(rule_files)):
        text = outputs.get(f) or f.read_text()
        prs.append(k8s_prometheusrules_from_text(f, text))
    outputs[GEN_DIR / "prometheusrules.yaml"] = HEADER + "---\n".join(dump(p) for p in prs)
    outputs[GEN_DIR / "grafana-dashboards.yaml"] = HEADER + "---\n".join(dump(c) for c in k8s_dashboards(dash))
    outputs[GEN_DIR / "nats-bootstrap.yaml"] = HEADER + dump(k8s_nats_bootstrap())
    outputs[GEN_DIR / "supabase-db-init.yaml"] = HEADER + dump(k8s_db_init())

    stale = []
    for path, content in outputs.items():
        if path.exists() and path.read_text() == content:
            continue
        if check:
            stale.append(str(path.relative_to(INFRA.parent)))
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        print(f"wrote {path.relative_to(INFRA.parent)}")
    if stale:
        print("stale generated files (run `make obs-gen`):\n  " + "\n  ".join(stale), file=sys.stderr)
        return 1
    return 0


def k8s_prometheusrules_from_text(f: Path, text: str) -> dict:
    doc = yaml.safe_load(text)
    return {
        "apiVersion": "monitoring.coreos.com/v1",
        "kind": "PrometheusRule",
        "metadata": {"name": f"wm-{f.name.split('.')[0]}", "namespace": "watchman", "labels": {"app.kubernetes.io/part-of": "watchman", "release": "kube-prometheus-stack"}},
        "spec": doc,
    }


if __name__ == "__main__":
    sys.exit(main())
