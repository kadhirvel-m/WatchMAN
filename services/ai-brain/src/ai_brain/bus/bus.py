"""Event bus abstraction: NATS JetStream in production, in-memory for tests.

Contract v1.1 R1:
- Work that must be processed once (``wm.event.detected.>``, ``wm.chat.inbound.>``) is pulled from
  the durable consumers created by the infra bootstrap (``ai-brain-events``,
  ``ai-brain-chat-inbound``): explicit ack, ``max_deliver=8``, backoff 5s..600s. ai-brain never
  creates durables or streams in production (dev may, with ``WM_NATS_AUTO_CREATE=true``, using the
  identical definition). Long handlers send in-progress acks below the effective ack wait.
- Per-replica fan-out (``wm.cmd.config.changed.>``, ``wm.cmd.clip.ready.>``) uses ephemeral ordered
  consumers on ``WM_CTRL`` (DeliverNew); a core-NATS subscription is the fallback.

Handlers must be idempotent; after the last delivery attempt the message is wrapped and published to
``wm.dlq.<origin_subject>``.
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
BACKOFF_S = [5, 15, 30, 60, 120, 300, 600]
ACK_WAIT_S = 30
# In-progress acks while a handler runs: below backoff[0], which the server uses as the ack wait.
PROGRESS_INTERVAL_S = 2.0
CTRL_STREAM = "WM_CTRL"
# Stream that holds each durable's subjects (infra/nats/streams).
STREAM_FOR_PREFIX = {
    "wm.event.": "WM_EVENTS",
    "wm.chat.": "WM_CHAT",
    "wm.alert.": "WM_ALERTS",
    "wm.health.": "WM_HEALTH",
    "wm.cmd.clip.request.": "WM_CMD",
    "wm.cmd.": CTRL_STREAM,
}


def stream_for(subject: str) -> str:
    for prefix, stream in STREAM_FOR_PREFIX.items():
        if subject.startswith(prefix):
            return stream
    raise ValueError(f"no stream holds {subject!r}")


def durable_config(subject: str, durable: str) -> Any:
    """The infra/nats consumer definition (dev auto-create only)."""
    from nats.js.api import AckPolicy, ConsumerConfig, DeliverPolicy

    return ConsumerConfig(
        durable_name=durable,
        description=f"{durable} on {subject}",
        filter_subject=subject,
        deliver_policy=DeliverPolicy.ALL,
        ack_policy=AckPolicy.EXPLICIT,
        ack_wait=ACK_WAIT_S,
        max_deliver=MAX_DELIVER,
        backoff=[float(b) for b in BACKOFF_S],
        max_ack_pending=1000,
        max_waiting=512,
    )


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
    ) -> None:
        """``ephemeral=False``: bind to the bootstrap durable ``durable``. ``ephemeral=True``:
        per-replica fan-out (ordered consumer on WM_CTRL); ``durable`` is then only a label."""
        ...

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

    def __init__(
        self,
        url: str,
        metrics: Metrics,
        name: str = "ai-brain",
        *,
        auto_create: bool = False,
        fetch_batch: int = 16,
    ) -> None:
        self._url = url
        self._metrics = metrics
        self._name = name
        self._auto_create = auto_create
        self._fetch_batch = fetch_batch
        self._nc: Any = None
        self._js: Any = None
        self._subs: list[Any] = []
        self._tasks: set[asyncio.Task[None]] = set()
        self._closing = asyncio.Event()

    @property
    def connected(self) -> bool:
        return bool(self._nc is not None and self._nc.is_connected)

    @property
    def jetstream(self) -> Any:
        """JetStream context (None before connect); used by the shared rate limiter's KV."""
        return self._js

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
        if ephemeral:
            await self._subscribe_fanout(subject, durable, handler)
        else:
            await self._subscribe_durable(subject, durable, handler)

    # ------------------------------------------------------------------ durable (work) consumers
    async def _subscribe_durable(self, subject: str, durable: str, handler: Handler) -> None:
        stream = stream_for(subject)
        if self._auto_create:
            psub = await self._js.pull_subscribe(
                subject, durable=durable, stream=stream, config=durable_config(subject, durable)
            )
        else:
            # R1: bind to the durable defined by infra/nats; fails loudly if bootstrap did not run.
            await self._js.consumer_info(stream, durable)
            psub = await self._js.pull_subscribe_bind(durable=durable, stream=stream)
        self._subs.append(psub)
        task = asyncio.create_task(self._pull_loop(psub, durable, handler), name=f"pull-{durable}")
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        log.info("durable_consumer_bound", durable=durable, stream=stream, subject=subject)

    async def _pull_loop(self, psub: Any, durable: str, handler: Handler) -> None:
        from nats.errors import TimeoutError as NatsTimeout

        while not self._closing.is_set():
            try:
                msgs = await psub.fetch(self._fetch_batch, timeout=5)
            except (NatsTimeout, TimeoutError):
                continue
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log.warning("nats_fetch_failed", durable=durable, error=type(exc).__name__)
                await asyncio.sleep(1)
                continue
            await asyncio.gather(*(self._process(m, durable, handler) for m in msgs))

    async def _process(self, msg: Any, durable: str, handler: Handler) -> None:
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

        async def keepalive() -> None:
            while True:
                await asyncio.sleep(PROGRESS_INTERVAL_S)
                try:
                    await msg.in_progress()
                except Exception as exc:
                    log.debug("in_progress_ack_failed", error=type(exc).__name__)

        ka = asyncio.create_task(keepalive())
        try:
            outcome = await dispatch(self, env, handler, self._metrics, durable)
        finally:
            ka.cancel()
        try:
            if outcome == "retry":
                await msg.nak(delay=BACKOFF_S[min(attempt - 1, len(BACKOFF_S) - 1)])
            elif outcome == "dlq":
                await msg.term()
            else:
                await msg.ack()
        except Exception as exc:  # redelivered after ack wait; handlers are idempotent
            log.warning("nats_ack_failed", durable=durable, error=type(exc).__name__)

    # ------------------------------------------------------------------ per-replica fan-out
    async def _subscribe_fanout(self, subject: str, label: str, handler: Handler) -> None:
        async def cb(msg: Any) -> None:
            try:
                data = json.loads(msg.data)
            except ValueError:
                return
            if isinstance(data, dict):
                # Fan-out messages are not redelivered: a single attempt, failures are logged.
                await dispatch(
                    self,
                    Envelope(msg.subject, data, dict(msg.headers or {}), MAX_DELIVER),
                    handler,
                    self._metrics,
                    label,
                )

        try:
            from nats.js.api import DeliverPolicy

            sub = await self._js.subscribe(
                subject,
                stream=stream_for(subject),
                cb=cb,
                ordered_consumer=True,
                deliver_policy=DeliverPolicy.NEW,
                idle_heartbeat=5.0,
            )
            log.info("ordered_consumer_started", subject=subject, label=label)
        except Exception as exc:
            log.warning(
                "ordered_consumer_unavailable_falling_back_to_core",
                subject=subject,
                error=type(exc).__name__,
            )
            sub = await self._nc.subscribe(subject, cb=cb)
        self._subs.append(sub)

    async def close(self) -> None:
        self._closing.set()
        for t in list(self._tasks):
            t.cancel()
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
