"""OpenTelemetry tracing (OTLP gRPC when ``WM_OTEL_EXPORTER_OTLP_ENDPOINT`` is set, no-op otherwise)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from opentelemetry import propagate, trace

_tracer = trace.get_tracer("vision-worker")


def setup_tracing(service_name: str, endpoint: str | None, instance: str) -> None:
    if not endpoint:
        return
    from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    provider = TracerProvider(
        resource=Resource.create({"service.name": service_name, "service.instance.id": instance})
    )
    provider.add_span_processor(
        BatchSpanProcessor(OTLPSpanExporter(endpoint=endpoint, insecure=endpoint.startswith("http://")))
    )
    trace.set_tracer_provider(provider)
    global _tracer
    _tracer = trace.get_tracer("vision-worker")


@contextmanager
def span(name: str, **attrs: Any) -> Iterator[Any]:
    with _tracer.start_as_current_span(name) as s:
        for k, v in attrs.items():
            if v is not None:
                s.set_attribute(k, v)
        yield s


def current_traceparent() -> str | None:
    carrier: dict[str, str] = {}
    propagate.inject(carrier)
    tp = carrier.get("traceparent")
    if tp and not tp.startswith("00-00000000000000000000000000000000"):
        return tp
    return None


def extract_context(headers: dict[str, str]) -> Any:
    return propagate.extract(headers)
