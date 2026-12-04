"""Message bus abstraction over NATS JetStream: publish with ack, and per-replica fan-out of commands.

Contract v1.1 R1: ``wm.cmd.config.changed.>`` / ``wm.cmd.emergency.>`` live in the ``WM_CTRL``
limits stream; every replica reads them through an *ephemeral ordered consumer* (DeliverNew), which
survives reconnects without gaps. If JetStream is unavailable the bus falls back to a core NATS
subscription (same subjects, live delivery only) so hot reload and emergencies keep working.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

import structlog

log = structlog.get_logger(__name__)

Handler = Callable[[str, bytes, dict[str, str]], Awaitable[None]]


@dataclass(frozen=True)
class Disposition:
    """What a work-queue handler wants done with its message (durable pull consumers)."""

    kind: str  # "ack" | "nak" | "term"
    delay_s: float | None = None
    reason: str = ""

    @staticmethod
    def ack() -> Disposition:
        return Disposition("ack")

    @staticmethod
    def nak(delay_s: float | None = None, reason: str = "") -> Disposition:
        return Disposition("nak", delay_s, reason)

    @staticmethod
    def term(reason: str = "") -> Disposition:
        return Disposition("term", None, reason)


WorkHandler = Callable[[str, bytes, dict[str, str], int], Awaitable[Disposition]]
"""``(subject, data, headers, num_delivered) -> Disposition``."""


class BusUnavailable(RuntimeError):
    pass


class Bus(Protocol):
    @property
    def connected(self) -> bool: ...

    async def publish(self, subject: str, data: bytes, headers: dict[str, str] | None = None) -> None:
        """Durable publish (JetStream ack). Raises :class:`BusUnavailable` on failure."""
        ...

    async def subscribe(
        self, subject: str, handler: Handler, stream: str | None = None, queue: str | None = None
    ) -> None:
        """``queue``: core-NATS queue group (one replica of the group gets each message; used for
        request/response jobs such as rule test-on-clip, no stream involved).

        Fan-out subscription (every worker replica receives every message); ``stream`` selects an
        ephemeral ordered JetStream consumer on that stream."""
        ...

    async def consume(self, subject: str, durable: str, stream: str, handler: WorkHandler) -> None:
        """Work-queue consumption through an existing durable pull consumer (``infra/nats/consumers``):
        exactly one replica gets each message; the handler's :class:`Disposition` acks, naks (with
        redelivery delay) or terminates it. Long handlers are kept alive with ``in_progress``."""
        ...

    async def close(self) -> None: ...


class NatsBus:
    def __init__(
        self,
        servers: list[str],
        name: str,
        publish_timeout_s: float = 2.0,
        token: str | None = None,
        creds_file: str | None = None,
        on_reconnect: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        self._servers = servers
        self._name = name
        self._timeout = publish_timeout_s
        self._token = token
        self._creds = creds_file
        self._on_reconnect = on_reconnect
        self._nc: Any = None
        self._js: Any = None
        self._subs_wanted: list[tuple[str, Handler, str | None, str | None]] = []
        self._consumers_wanted: list[tuple[str, str, str, WorkHandler]] = []
        self._pull_tasks: dict[str, asyncio.Task[None]] = {}
        self._retry_task: asyncio.Task[None] | None = None
        self._connect_budget_s = 8.0

    @property
    def connected(self) -> bool:
        return bool(self._nc is not None and self._nc.is_connected)

    async def connect(self) -> None:
        """Connect without ever blocking startup: if NATS is down the worker keeps detecting and
        spooling (P04) while a background task retries the initial connection."""
        if await self._try_connect():
            return
        if self._retry_task is None or self._retry_task.done():
            self._retry_task = asyncio.create_task(self._retry_loop(), name="nats-initial-connect")

    def _options(self) -> dict[str, Any]:
        async def _err(e: Exception) -> None:
            log.warning("nats_error", error=str(e))

        async def _disc() -> None:
            log.warning("nats_disconnected")

        async def _reconn() -> None:
            log.info("nats_reconnected")
            if self._on_reconnect:
                await self._on_reconnect()

        opts: dict[str, Any] = {
            "servers": self._servers,
            "name": self._name,
            "allow_reconnect": True,
            "max_reconnect_attempts": -1,
            "reconnect_time_wait": 1.0,
            "connect_timeout": 3,
            "ping_interval": 10,
            "max_outstanding_pings": 3,
            "error_cb": _err,
            "disconnected_cb": _disc,
            "reconnected_cb": _reconn,
        }
        if self._token:
            opts["token"] = self._token
        if self._creds:
            opts["user_credentials"] = self._creds
        return opts

    async def _try_connect(self) -> bool:
        import nats

        try:
            # nats-py keeps retrying the *initial* connect when allow_reconnect is set; bound it.
            nc = await asyncio.wait_for(nats.connect(**self._options()), timeout=self._connect_budget_s)
        except (TimeoutError, OSError, Exception) as e:
            log.error("nats_connect_failed", error=str(e) or type(e).__name__)
            return False
        self._nc = nc
        self._js = nc.jetstream(timeout=self._timeout)
        for subject, handler, stream, queue in list(self._subs_wanted):
            await self._do_subscribe(subject, handler, stream, queue)
        for subject, durable, stream, work in list(self._consumers_wanted):
            self._start_pull(subject, durable, stream, work)
        return True

    async def _retry_loop(self) -> None:
        delay = 2.0
        while not self.connected:
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30.0)
            if await self._try_connect():
                log.info("nats_connected_after_retry")
                if self._on_reconnect:
                    await self._on_reconnect()
                return

    async def publish(self, subject: str, data: bytes, headers: dict[str, str] | None = None) -> None:
        if not self.connected or self._js is None:
            raise BusUnavailable("not connected")
        try:
            ack = await self._js.publish(subject, data, timeout=self._timeout, headers=headers or None)
        except Exception as e:
            raise BusUnavailable(f"publish failed: {type(e).__name__}: {e}") from e
        if getattr(ack, "duplicate", False):
            log.debug("nats_duplicate_ack", subject=subject)

    async def subscribe(
        self, subject: str, handler: Handler, stream: str | None = None, queue: str | None = None
    ) -> None:
        self._subs_wanted.append((subject, handler, stream, queue))
        if self._nc is not None:
            await self._do_subscribe(subject, handler, stream, queue)

    async def _do_subscribe(
        self, subject: str, handler: Handler, stream: str | None = None, queue: str | None = None
    ) -> None:
        async def _cb(msg: Any) -> None:
            try:
                await handler(msg.subject, msg.data, dict(msg.headers or {}))
            except Exception:
                log.exception("subscription_handler_failed", subject=msg.subject)

        if queue is not None:
            await self._nc.subscribe(subject, queue=queue, cb=_cb)
            log.info("queue_subscription_started", subject=subject, queue=queue)
            return
        if stream is not None and self._js is not None:
            from nats.js.api import DeliverPolicy

            try:
                await self._js.subscribe(
                    subject,
                    stream=stream,
                    cb=_cb,
                    ordered_consumer=True,
                    deliver_policy=DeliverPolicy.NEW,
                    idle_heartbeat=5.0,
                )
                log.info("ordered_consumer_started", subject=subject, stream=stream)
                return
            except Exception as e:
                log.warning(
                    "ordered_consumer_unavailable_falling_back_to_core",
                    subject=subject,
                    stream=stream,
                    error=str(e) or type(e).__name__,
                )
        await self._nc.subscribe(subject, cb=_cb)

    async def consume(self, subject: str, durable: str, stream: str, handler: WorkHandler) -> None:
        self._consumers_wanted.append((subject, durable, stream, handler))
        if self._js is not None:
            self._start_pull(subject, durable, stream, handler)

    def _start_pull(self, subject: str, durable: str, stream: str, handler: WorkHandler) -> None:
        t = self._pull_tasks.get(durable)
        if t is not None and not t.done():
            return
        self._pull_tasks[durable] = asyncio.create_task(
            self._pull_loop(subject, durable, stream, handler), name=f"pull-{durable}"
        )

    async def _pull_loop(self, subject: str, durable: str, stream: str, handler: WorkHandler) -> None:
        import nats.errors

        backoff = 1.0
        while True:
            try:
                sub = await self._js.pull_subscribe_bind(durable=durable, stream=stream)
                log.info("pull_consumer_started", subject=subject, durable=durable, stream=stream)
                backoff = 1.0
                while True:
                    try:
                        msgs = await sub.fetch(batch=1, timeout=5.0)
                    except (TimeoutError, nats.errors.TimeoutError):
                        continue
                    for msg in msgs:
                        await _dispatch_work(msg, handler)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.warning("pull_consumer_error", durable=durable, error=str(e) or type(e).__name__)
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 30.0)

    async def close(self) -> None:
        for t in self._pull_tasks.values():
            t.cancel()
        for t in self._pull_tasks.values():
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await t
        if self._retry_task is not None:
            self._retry_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._retry_task
        if self._nc is not None:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self._nc.drain(), timeout=5)


async def _dispatch_work(msg: Any, handler: WorkHandler, keepalive_s: float = 10.0) -> None:
    """Run one work item, heartbeating ``in_progress`` so a long job does not hit ``ack_wait``."""
    delivered = 1
    with contextlib.suppress(Exception):
        delivered = int(msg.metadata.num_delivered)

    async def _keepalive() -> None:
        while True:
            await asyncio.sleep(keepalive_s)
            with contextlib.suppress(Exception):
                await msg.in_progress()

    ka = asyncio.create_task(_keepalive())
    try:
        d = await handler(msg.subject, msg.data, dict(msg.headers or {}), delivered)
    except Exception:
        log.exception("work_handler_failed", subject=msg.subject)
        d = Disposition.nak(30.0, "handler crashed")
    finally:
        ka.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await ka
    try:
        if d.kind == "ack":
            await msg.ack()
        elif d.kind == "term":
            log.warning("work_terminated", subject=msg.subject, reason=d.reason)
            await msg.term()
        else:
            await msg.nak(delay=d.delay_s)
    except Exception as e:
        log.warning("work_ack_failed", subject=msg.subject, error=str(e) or type(e).__name__)


@dataclass
class InMemoryBus:
    """Test double: records publishes, supports wildcard subscriptions and simulated outages."""

    published: list[tuple[str, bytes, dict[str, str]]] = field(default_factory=list)
    up: bool = True
    _subs: list[tuple[str, Handler]] = field(default_factory=list)
    _seen_ids: set[str] = field(default_factory=set)
    streams: dict[str, str] = field(default_factory=dict)
    queues: dict[str, str] = field(default_factory=dict)
    consumers: dict[str, tuple[str, str, WorkHandler]] = field(default_factory=dict)

    @property
    def connected(self) -> bool:
        return self.up

    async def publish(self, subject: str, data: bytes, headers: dict[str, str] | None = None) -> None:
        if not self.up:
            raise BusUnavailable("simulated outage")
        hdrs = dict(headers or {})
        mid = hdrs.get("Nats-Msg-Id")
        if mid and mid in self._seen_ids:  # JetStream dedupe window semantics
            return
        if mid:
            self._seen_ids.add(mid)
        self.published.append((subject, data, hdrs))
        await self.deliver(subject, data, hdrs)

    async def deliver(self, subject: str, data: bytes, headers: dict[str, str] | None = None) -> None:
        for pattern, h in list(self._subs):
            if subject_matches(pattern, subject):
                await h(subject, data, dict(headers or {}))

    async def subscribe(
        self, subject: str, handler: Handler, stream: str | None = None, queue: str | None = None
    ) -> None:
        self._subs.append((subject, handler))
        if stream is not None:
            self.streams[subject] = stream
        if queue is not None:
            self.queues[subject] = queue

    async def consume(self, subject: str, durable: str, stream: str, handler: WorkHandler) -> None:
        self.consumers[durable] = (subject, stream, handler)

    async def deliver_work(
        self, subject: str, data: bytes, headers: dict[str, str] | None = None, num_delivered: int = 1
    ) -> list[Disposition]:
        """Hand a work-queue message to every durable whose filter matches (test helper)."""
        out: list[Disposition] = []
        for pattern, _stream, h in list(self.consumers.values()):
            if subject_matches(pattern, subject):
                out.append(await h(subject, data, dict(headers or {}), num_delivered))
        return out

    async def close(self) -> None:
        self.up = False

    def subjects(self, prefix: str = "") -> list[str]:
        return [s for s, _, _ in self.published if s.startswith(prefix)]


def subject_matches(pattern: str, subject: str) -> bool:
    """NATS wildcard semantics: ``*`` one token, ``>`` one-or-more trailing tokens."""
    p = pattern.split(".")
    s = subject.split(".")
    for i, tok in enumerate(p):
        if tok == ">":
            return len(s) > i
        if i >= len(s):
            return False
        if tok != "*" and tok != s[i]:
            return False
    return len(p) == len(s)


__all__ = [
    "Bus",
    "BusUnavailable",
    "Disposition",
    "InMemoryBus",
    "NatsBus",
    "WorkHandler",
    "subject_matches",
]
