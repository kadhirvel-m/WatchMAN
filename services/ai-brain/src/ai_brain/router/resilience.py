"""Per-provider circuit breaker and a TTL/LRU response cache."""

from __future__ import annotations

import enum
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any


class BreakerState(enum.IntEnum):
    CLOSED = 0
    HALF_OPEN = 1
    OPEN = 2


@dataclass
class CircuitBreaker:
    """Opens after ``failure_threshold`` failures within ``window_s``; half-opens after ``cooldown_s``.

    Auth failures open the breaker for ``auth_cooldown_s`` immediately (no point hammering a
    provider with a revoked key).
    """

    name: str
    failure_threshold: int = 5
    window_s: float = 60.0
    cooldown_s: float = 30.0
    auth_cooldown_s: float = 300.0
    clock: Callable[[], float] = time.monotonic
    state: BreakerState = BreakerState.CLOSED
    _failures: deque[float] = field(default_factory=deque)
    _opened_at: float = 0.0
    _open_for: float = 0.0
    _half_open_inflight: bool = False
    last_error: str | None = None

    def allow(self) -> bool:
        now = self.clock()
        if self.state is BreakerState.OPEN:
            if now - self._opened_at >= self._open_for:
                self.state = BreakerState.HALF_OPEN
                self._half_open_inflight = False
            else:
                return False
        if self.state is BreakerState.HALF_OPEN:
            if self._half_open_inflight:
                return False
            self._half_open_inflight = True
        return True

    def record_success(self) -> None:
        self.state = BreakerState.CLOSED
        self._failures.clear()
        self._half_open_inflight = False

    def record_failure(self, error: str, *, auth: bool = False) -> None:
        now = self.clock()
        self.last_error = error[:200]
        if auth:
            self._open(now, self.auth_cooldown_s)
            return
        if self.state is BreakerState.HALF_OPEN:
            self._open(now, self.cooldown_s)
            return
        self._failures.append(now)
        while self._failures and now - self._failures[0] > self.window_s:
            self._failures.popleft()
        if len(self._failures) >= self.failure_threshold:
            self._open(now, self.cooldown_s)

    def _open(self, now: float, duration: float) -> None:
        self.state = BreakerState.OPEN
        self._opened_at = now
        self._open_for = duration
        self._half_open_inflight = False
        self._failures.clear()

    def snapshot(self) -> dict[str, Any]:
        return {"state": self.state.name.lower(), "last_error": self.last_error}


class TTLCache:
    """Small in-process LRU with per-entry TTL. Keys must already include tenant scope."""

    def __init__(self, max_entries: int = 2048, clock: Callable[[], float] = time.monotonic) -> None:
        self._data: OrderedDict[str, tuple[float, Any]] = OrderedDict()
        self._max = max_entries
        self._clock = clock

    def get(self, key: str) -> Any | None:
        item = self._data.get(key)
        if item is None:
            return None
        exp, value = item
        if exp < self._clock():
            self._data.pop(key, None)
            return None
        self._data.move_to_end(key)
        return value

    def set(self, key: str, value: Any, ttl_s: float) -> None:
        if ttl_s <= 0:
            return
        self._data[key] = (self._clock() + ttl_s, value)
        self._data.move_to_end(key)
        while len(self._data) > self._max:
            self._data.popitem(last=False)

    def clear(self) -> None:
        self._data.clear()

    def __len__(self) -> int:
        return len(self._data)
