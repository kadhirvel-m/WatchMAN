"""Cluster-wide user rate limiting backed by NATS JetStream KV, with local fallback.

The in-process :class:`~ai_brain.agent.chat_service.RateLimiter` only sees the traffic of one
replica, so N replicas allow N x the configured rate. :class:`SharedRateLimiter` keeps fixed-window
counters (per minute and per day) in a JetStream KV bucket shared by every replica, using
compare-and-set updates (``create`` / ``update(last=revision)``). The bucket (default
``WM_RATELIMIT``, ``max_age`` >= 25 h, history 1) is infra-provisioned like every other bucket;
``WM_NATS_AUTO_CREATE=true`` creates it in dev/test only.

Any KV failure or timeout falls back to the local limiter (never fail open to unlimited, never
fail closed for everyone) and the shared path is skipped for a short cool-down so a NATS outage
does not add latency to every request.
"""

from __future__ import annotations

import asyncio
import hashlib
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from ai_brain.agent.chat_service import RateLimiter
from ai_brain.observability import get_logger

log = get_logger(__name__)

DEFAULT_BUCKET = "WM_RATELIMIT"


class CounterStore(Protocol):
    async def incr_below(self, key: str, limit: int) -> bool:
        """Atomically increments ``key`` if its value is below ``limit``; False when at the limit."""
        ...


class CounterContention(Exception):
    pass


class NatsKVCounter:
    """Fixed-window counters in a JetStream KV bucket (CAS on the entry revision)."""

    def __init__(self, js: Any, bucket: str = DEFAULT_BUCKET, *, auto_create: bool = False, retries: int = 6):
        self._js = js
        self._bucket = bucket
        self._auto_create = auto_create
        self._retries = retries
        self._kv: Any = None
        self._lock = asyncio.Lock()

    async def _store(self) -> Any:
        if self._kv is None:
            async with self._lock:
                if self._kv is None:
                    try:
                        self._kv = await self._js.key_value(self._bucket)
                    except Exception:
                        if not self._auto_create:
                            raise
                        from nats.js.api import KeyValueConfig

                        self._kv = await self._js.create_key_value(
                            KeyValueConfig(bucket=self._bucket, history=1, ttl=25 * 3600)
                        )
        return self._kv

    async def incr_below(self, key: str, limit: int) -> bool:
        from nats.js.errors import KeyNotFoundError, KeyWrongLastSequenceError

        kv = await self._store()
        for _ in range(self._retries):
            try:
                entry = await kv.get(key)
            except KeyNotFoundError:
                try:
                    await kv.create(key, b"1")
                    return True
                except KeyWrongLastSequenceError:
                    continue  # another replica created it first
            n = int(entry.value or b"0")
            if n >= limit:
                return False
            try:
                await kv.update(key, str(n + 1).encode(), last=entry.revision)
                return True
            except KeyWrongLastSequenceError:
                continue  # lost the race; re-read
        raise CounterContention(key)


@dataclass
class SharedRateLimiter(RateLimiter):
    """Per-user limits shared by all replicas; local limits when the shared store is unavailable."""

    store: CounterStore | None = None
    timeout_s: float = 0.25
    cooldown_s: float = 10.0
    wall: Callable[[], float] = time.time
    on_fallback: Callable[[str], None] | None = None
    _skip_until: float = field(default=0.0, repr=False)

    def _hash(self, key: str) -> str:
        return hashlib.sha256(key.encode()).hexdigest()[:32]

    async def allow_async(self, key: str) -> bool:
        if self.store is None or self.clock() < self._skip_until:
            return self.allow(key)
        now = self.wall()
        h = self._hash(key)
        try:
            async with asyncio.timeout(self.timeout_s):
                ok = await self.store.incr_below(f"rl.{h}.m.{int(now // 60)}", self.per_min)
                if ok:
                    ok = await self.store.incr_below(f"rl.{h}.d.{int(now // 86400)}", self.per_day)
        except Exception as exc:  # NATS down, bucket missing, timeout, contention
            self._skip_until = self.clock() + self.cooldown_s
            log.warning("rate_limit_shared_unavailable_using_local", error=type(exc).__name__)
            if self.on_fallback is not None:
                self.on_fallback(type(exc).__name__)
            return self.allow(key)
        if ok:
            self.allow(key)  # mirror locally so a later fallback starts with this replica's history
        return ok
