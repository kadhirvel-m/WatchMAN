"""Event bus abstraction: NATS JetStream in production, in-memory for tests.

Consumers are durable with explicit ack, ``max_deliver=8`` and backoff 1s,5s,15s,30s,60s
(contracts §1). Handlers must be idempotent; after the last delivery attempt the message is
wrapped and published to ``wm.dlq.<origin_subject>``.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from ai_brain.contracts import iso, utcnow
from ai_brain.observability import Metrics, get_logger

log = get_logger(__name__)

MAX_DELIVER = 8
BACKOFF_S = [1, 5, 15, 30, 60, 60, 60]


class PermanentError(Exception):
    """Handler signals the message can never succeed (bad payload) -> straight to DLQ."""


@dataclass
class Envelope:
    subject: str
    data: dict[str, Any]
    headers: dict[str, str] = field(default_factory=dict)
    attempt: int = 1


Handler = Callable[[Envelope], Awaitable[None]]


class Bus(Protocol):
    async def publish(
        self,
        subject: str,
        payload: dict[str, Any],
        *,
        msg_id: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> None: ...

    async def subscribe(
        self, subject: str, durable: str, handler: Handler, *, ephemeral: bool = False
    ) -> None: ...

    @property
    def connected(self) -> bool: ...

    async def close(self) -> None: ...


async def dispatch(bus: Bus, env: Envelope, handler: Handler, metrics: Metrics | None, consumer: str) -> str:
    """Run a handler and decide ack / nak / dlq. Returns the outcome string."""
    try:
        await handler(env)
    except PermanentError as exc:
        await _to_dlq(bus, env, f"permanent: {exc}"[:500], consumer)
        outcome = "dlq"
    except Exception as exc:
        if env.attempt >= MAX_DELIVER:
            await _to_dlq(bus, env, f"{type(exc).__name__}: {exc}"[:500], consumer)
            outcome = "dlq"
        else:
            log.warning(
                "bus_handler_failed", subject=env.subject, attempt=env.attempt, error=type(exc).__name__
            )
            outcome = "retry"
    else:
        outcome = "ack"
    if metrics is not None:
        metrics.bus_messages.labels(
            env.subject.split(".")[1] if "." in env.subject else env.subject, outcome
        ).inc()
    return outcome


async def _to_dlq(bus: Bus, env: Envelope, error: str, consumer: str) -> None:
    payload = {
        "schema_version": 1,
        "tenant_id": env.data.get("tenant_id"),
        "origin_subject": env.subject,
        "msg_id": env.headers.get("Nats-Msg-Id"),
        "consumer": consumer,
        "error": error,
        "attempts": env.attempt,
        "payload": env.data,
        "at": iso(utcnow()),
    }
    log.error("bus_message_dead_lettered", subject=env.subject, attempts=env.attempt, error=error[:200])
    try:
        await bus.publish(f"wm.dlq.{env.subject}", payload)
    except Exception as exc:
        log.error("dlq_publish_failed", error=type(exc).__name__)


class InMemoryBus:
    """Synchronous-dispatch bus for tests. Records every publish."""

    def __init__(self, metrics: Metrics | None = None) -> None:
        self.published: list[tuple[str, dict[str, Any], dict[str, str]]] = []
        self._subs: list[tuple[str, Handler, str]] = []
        self._metrics = metrics
        self.fail_publish = False

    @property
    def connected(self) -> bool:
        return True

    async def publish(
        self,
        subject: str,
        payload: dict[str, Any],
        *,
        msg_id: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        if self.fail_publish:
            raise ConnectionError("bus down")
        h = dict(headers or {})
        if msg_id:
            h["Nats-Msg-Id"] = msg_id
        data = json.loads(json.dumps(payload, default=str))
        self.published.append((subject, data, h))
        for pattern, handler, durable in list(self._subs):
            if _match(pattern, subject):
                env = Envelope(subject, data, h)
                for attempt in range(1, MAX_DELIVER + 1):
                    env.attempt = attempt
                    outcome = await dispatch(self, env, handler, self._metrics, durable)
                    if outcome != "retry":
                        break

    async def subscribe(
        self, subject: str, durable: str, handler: Handler, *, ephemeral: bool = False
    ) -> None:
        self._subs.append((subject, handler, durable))

    def on(self, subject_prefix: str) -> list[dict[str, Any]]:
        return [p for s, p, _ in self.published if s.startswith(subject_prefix)]

    async def close(self) -> None:
        return None


def _match(pattern: str, subject: str) -> bool:
    p, s = pattern.split("."), subject.split(".")
    for i, tok in enumerate(p):
        if tok == ">":
            return len(s) > i
        if i >= len(s) or (tok != "*" and tok != s[i]):
            return False
    return len(p) == len(s)


class NatsBus:
    """NATS JetStream implementation (nats-py)."""

    def __init__(self, url: str, metrics: Metrics, name: str = "ai-brain") -> None:
        self._url = url
        self._metrics = metrics
        self._name = name
        self._nc: Any = None
        self._js: Any = None
        self._subs: list[Any] = []
        self._tasks: set[asyncio.Task[None]] = set()

    @property
    def connected(self) -> bool:
        return bool(self._nc is not None and self._nc.is_connected)

    async def connect(self) -> None:
        import nats

        async def _err(e: Exception) -> None:
            log.warning("nats_error", error=type(e).__name__)

        self._nc = await nats.connect(
            self._url,
            name=self._name,
            max_reconnect_attempts=-1,
            reconnect_time_wait=2,
            error_cb=_err,
            connect_timeout=5,
        )
        self._js = self._nc.jetstream()

    async def publish(
        self,
        subject: str,
        payload: dict[str, Any],
        *,
        msg_id: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        h = dict(headers or {})
        if msg_id:
            h["Nats-Msg-Id"] = msg_id
        data = json.dumps(payload, ensure_ascii=False, default=str).encode()
        await self._js.publish(subject, data, headers=h or None, timeout=5)

    async def subscribe(
        self, subject: str, durable: str, handler: Handler, *, ephemeral: bool = False
    ) -> None:
        from nats.js.api import AckPolicy, ConsumerConfig

        async def cb(msg: Any) -> None:
            attempt = int(getattr(msg.metadata, "num_delivered", 1) or 1)
            try:
                data = json.loads(msg.data)
                if not isinstance(data, dict):
                    raise ValueError("payload must be an object")
            except ValueError:
                env = Envelope(
                    msg.subject, {"raw": msg.data[:2000].decode("utf-8", "replace")}, dict(msg.headers or {})
                )
                await _to_dlq(self, env, "invalid JSON", durable)
                await msg.term()
                return
            env = Envelope(msg.subject, data, dict(msg.headers or {}), attempt)
            outcome = await dispatch(self, env, handler, self._metrics, durable)
            if outcome == "retry":
                await msg.nak(delay=BACKOFF_S[min(attempt - 1, len(BACKOFF_S) - 1)])
            elif outcome == "dlq":
                await msg.term()
            else:
                await msg.ack()

        if ephemeral:
            # Core NATS fan-out (every replica sees every message). WM_CMD is a work-queue stream,
            # so a second JetStream consumer on the same subjects would be rejected / steal messages.
            async def core_cb(msg: Any) -> None:
                try:
                    data = json.loads(msg.data)
                except ValueError:
                    return
                if isinstance(data, dict):
                    await dispatch(
                        self,
                        Envelope(msg.subject, data, dict(msg.headers or {}), MAX_DELIVER),
                        handler,
                        self._metrics,
                        durable,
                    )

            self._subs.append(await self._nc.subscribe(subject, cb=core_cb))
            return
        else:
            cfg = ConsumerConfig(
                durable_name=durable,
                ack_policy=AckPolicy.EXPLICIT,
                max_deliver=MAX_DELIVER,
                ack_wait=90,
                max_ack_pending=64,
            )
            sub = await self._js.subscribe(subject, durable=durable, cb=cb, manual_ack=True, config=cfg)
        self._subs.append(sub)

    async def close(self) -> None:
        for sub in self._subs:
            try:
                await sub.unsubscribe()
            except Exception as exc:
                log.debug("nats_unsubscribe_failed", error=type(exc).__name__)
        if self._nc is not None:
            try:
                await self._nc.drain()
            except Exception as exc:
                log.warning("nats_drain_failed", error=type(exc).__name__)
