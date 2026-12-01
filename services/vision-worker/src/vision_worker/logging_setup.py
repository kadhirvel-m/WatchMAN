"""Structured JSON logs (contracts §0): ``ts, level, service, msg, tenant_id?, site_id?, camera_id?,
trace_id?``. Secrets / phone numbers / embeddings are scrubbed defensively."""

from __future__ import annotations

import logging
import re
import sys
from collections.abc import MutableMapping
from typing import Any

import structlog

# standalone digit runs only: never inside UUIDs / ids / hex tokens
_PHONE = re.compile(r"(?<![\w-])\+?\d[\d\s-]{8,}\d(?![\w-])")
_SECRET_KEYS = (
    "password",
    "secret",
    "token",
    "authorization",
    "apikey",
    "api_key",
    "service_role",
    "embedding",
)


def _mask_match(mm: re.Match[str]) -> str:
    digits = re.sub(r"\D", "", mm.group())
    if len(digits) < 10:
        return mm.group()
    return "***" + digits[-4:]


def _mask(v: Any) -> Any:
    if isinstance(v, str):
        return _PHONE.sub(_mask_match, v)
    return v


def scrub(_: Any, __: str, event: MutableMapping[str, Any]) -> MutableMapping[str, Any]:
    for k in list(event):
        if any(s in k.lower() for s in _SECRET_KEYS):
            event[k] = "[redacted]"
        elif k.endswith("_id") or k in ("ts", "trace_id"):
            continue
        else:
            event[k] = _mask(event[k])
    return event


def _rename(_: Any, __: str, event: MutableMapping[str, Any]) -> MutableMapping[str, Any]:
    event["msg"] = event.pop("event", "")
    return event


def setup_logging(service: str, level: str = "INFO") -> None:
    lvl = getattr(logging, level.upper(), logging.INFO)
    shared: list[Any] = [
        structlog.contextvars.merge_contextvars,
        structlog.processors.add_log_level,
        structlog.processors.TimeStamper(fmt="iso", utc=True, key="ts"),
        lambda _l, _m, e: {**e, "service": service},
        scrub,
    ]
    structlog.configure(
        processors=[
            *shared,
            structlog.processors.StackInfoRenderer(),
            structlog.processors.format_exc_info,
            _rename,
            structlog.processors.JSONRenderer(),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(lvl),
        logger_factory=structlog.PrintLoggerFactory(file=sys.stdout),
        cache_logger_on_first_use=True,
    )
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(
        structlog.stdlib.ProcessorFormatter(
            foreign_pre_chain=shared,
            processors=[
                structlog.stdlib.ProcessorFormatter.remove_processors_meta,
                _rename,
                structlog.processors.JSONRenderer(),
            ],
        )
    )
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(lvl)
    for noisy in ("httpx", "httpcore", "nats"):
        logging.getLogger(noisy).setLevel(max(lvl, logging.WARNING))
