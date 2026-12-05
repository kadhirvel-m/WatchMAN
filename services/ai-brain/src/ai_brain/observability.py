"""Structured JSON logging, Prometheus metrics and OpenTelemetry tracing."""

from __future__ import annotations

import logging
import re
import sys
from collections.abc import MutableMapping
from typing import Any

import structlog
from opentelemetry import trace
from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram

SERVICE = "ai-brain"

_PHONE_RE = re.compile(r"\+?\d[\d\s-]{7,}\d")
_SECRET_KEYS = ("password", "secret", "token", "api_key", "apikey", "authorization", "key")


def mask_phone(phone: str | None) -> str | None:
    """Mask a phone number to its last 4 digits (contracts §0)."""
    if not phone:
        return phone
    digits = re.sub(r"\D", "", phone)
    return f"***{digits[-4:]}" if len(digits) >= 4 else "***"


def _scrub(_: Any, __: str, event_dict: MutableMapping[str, Any]) -> MutableMapping[str, Any]:
    for k in list(event_dict.keys()):
        lk = k.lower()
        if any(s in lk for s in _SECRET_KEYS) and lk not in ("cache_key",):
            event_dict[k] = "[REDACTED]"
        elif lk in ("phone", "phone_e164"):
            event_dict[k] = mask_phone(str(event_dict[k]))
        elif isinstance(event_dict[k], str) and lk in ("msg", "event", "error"):
            event_dict[k] = _PHONE_RE.sub(lambda m: mask_phone(m.group(0)) or "***", event_dict[k])
    return event_dict


def _add_trace(_: Any, __: str, event_dict: MutableMapping[str, Any]) -> MutableMapping[str, Any]:
    span = trace.get_current_span()
    ctx = span.get_span_context()
    if ctx.is_valid:
        event_dict.setdefault("trace_id", format(ctx.trace_id, "032x"))
    return event_dict


def _rename(_: Any, __: str, event_dict: MutableMapping[str, Any]) -> MutableMapping[str, Any]:
    event_dict["msg"] = event_dict.pop("event", "")
    event_dict["service"] = SERVICE
    return event_dict


class _JsonStdlibFormatter(logging.Formatter):
    """Third-party stdlib logs (uvicorn, mcp, nats) as JSON lines matching contracts §0."""

    def format(self, record: logging.LogRecord) -> str:
        import json
        from datetime import UTC, datetime

        d: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname.lower(),
            "service": SERVICE,
            "logger": record.name,
            "msg": _PHONE_RE.sub(lambda m: mask_phone(m.group(0)) or "***", record.getMessage()),
        }
        if record.exc_info:
            d["exc_type"] = record.exc_info[0].__name__ if record.exc_info[0] else None
        return json.dumps(d, ensure_ascii=False)


def configure_logging(level: str = "INFO") -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(_JsonStdlibFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(getattr(logging, level))
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True, key="ts"),
            _add_trace,
            _scrub,
            _rename,
            structlog.processors.format_exc_info,
            structlog.processors.JSONRenderer(ensure_ascii=False),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(getattr(logging, level)),
        logger_factory=structlog.PrintLoggerFactory(),
        cache_logger_on_first_use=False,
    )


def get_logger(name: str = SERVICE) -> Any:
    return structlog.get_logger(name)


def configure_tracing(endpoint: str | None, service_name: str = SERVICE) -> None:
    if not endpoint:
        return
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    provider = TracerProvider(resource=Resource.create({"service.name": service_name}))
    provider.add_span_processor(
        BatchSpanProcessor(OTLPSpanExporter(endpoint=f"{endpoint.rstrip('/')}/v1/traces"))
    )
    trace.set_tracer_provider(provider)


tracer = trace.get_tracer(SERVICE)


class Metrics:
    """All Prometheus metrics, bound to one registry (tests create isolated instances)."""

    def __init__(self, registry: CollectorRegistry | None = None) -> None:
        self.registry = registry or CollectorRegistry()
        r = self.registry
        self.ai_requests = Counter(
            "wm_ai_requests_total", "AI provider calls", ["provider", "task", "outcome"], registry=r
        )
        self.ai_latency = Histogram(
            "wm_ai_latency_seconds",
            "AI provider call latency",
            ["provider", "task"],
            buckets=(0.1, 0.25, 0.5, 1, 2, 4, 8, 15, 30, 60),
            registry=r,
        )
        # R8: tenant_id is a UUID (bounded by tenant count); "platform" for untenanted calls.
        self.ai_cost_paise = Counter(
            "wm_ai_cost_paise_total", "AI cost in paise", ["tenant_id", "provider", "task"], registry=r
        )
        self.http_requests = Counter(
            "wm_ai_brain_http_requests_total",
            "HTTP requests (R8)",
            ["route", "method", "status"],
            registry=r,
        )
        self.http_latency = Histogram(
            "wm_ai_brain_http_request_duration_seconds",
            "HTTP request duration (R8)",
            ["route", "method"],
            buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60),
            registry=r,
        )
        self.ai_fallbacks = Counter(
            "wm_ai_fallbacks_total", "Fallbacks to next provider", ["task"], registry=r
        )
        self.breaker_state = Gauge(
            "wm_ai_circuit_state", "Circuit state 0=closed 1=half_open 2=open", ["provider"], registry=r
        )
        self.budget_events = Counter(
            "wm_ai_budget_events_total", "Budget warnings/exceeded", ["kind"], registry=r
        )
        self.cache_hits = Counter("wm_ai_cache_hits_total", "Response cache hits", ["task"], registry=r)
        self.verify_results = Counter("wm_verify_results_total", "Verify outcomes", ["status"], registry=r)
        self.agent_queries = Counter(
            "wm_agent_queries_total", "Agent queries", ["channel", "outcome"], registry=r
        )
        self.agent_latency = Histogram(
            "wm_agent_latency_seconds",
            "Agent end-to-end latency",
            ["channel"],
            buckets=(0.5, 1, 2, 4, 8, 15, 25, 40, 60),
            registry=r,
        )
        self.agent_tool_calls = Counter(
            "wm_agent_tool_calls_total", "Agent tool calls", ["tool", "status"], registry=r
        )
        self.guardrail_blocks = Counter(
            "wm_guardrail_blocks_total", "Guardrail interventions", ["kind"], registry=r
        )
        self.rate_limit_fallbacks = Counter(
            "wm_rate_limit_shared_fallbacks_total",
            "Shared (NATS KV) rate-limit checks that fell back to the local limiter",
            ["reason"],
            registry=r,
        )
        self.bus_messages = Counter(
            "wm_bus_messages_total", "Bus messages processed", ["subject", "outcome"], registry=r
        )
        self.captions = Counter("wm_captions_total", "Event captions written", ["outcome"], registry=r)
        self.reports = Counter("wm_reports_total", "Scheduled reports sent", ["kind", "outcome"], registry=r)
        self.control_actions = Counter(
            "wm_control_actions_total", "WhatsApp control actions (BL-04)", ["kind", "status"], registry=r
        )
        self.feedback = Counter("wm_feedback_total", "False-alarm feedback published", ["label"], registry=r)
        self.rule_compiles = Counter(
            "wm_rule_compiles_total", "Prompt-rule compilations (BL-11)", ["outcome"], registry=r
        )
        self.talkdown = Counter(
            "wm_talkdown_clips_total", "Talk-down clips rendered", ["outcome"], registry=r
        )
        self.duty_prompts = Counter(
            "wm_duty_prompts_total", "Watchman / closing-checklist prompts", ["kind", "outcome"], registry=r
        )
