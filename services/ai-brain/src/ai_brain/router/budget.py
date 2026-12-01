"""Per-tenant daily AI budget (A02) with ``ai_usage`` accounting in paise."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Protocol
from zoneinfo import ZoneInfo

from ai_brain.observability import get_logger

log = get_logger(__name__)


@dataclass(frozen=True)
class UsageRecord:
    tenant_id: str | None
    task: str
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    cached_input_tokens: int
    cost_paise: int
    latency_ms: int
    status: str  # ok | error | cache_hit
    request_id: str | None = None
    error_kind: str | None = None
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))


class UsageRepo(Protocol):
    async def record_ai_usage(self, rec: UsageRecord) -> None: ...

    async def ai_spend_since(self, tenant_id: str, since: datetime) -> int: ...


WarnHook = Callable[[str, int, int], Awaitable[None]]


class BudgetManager:
    def __init__(
        self,
        repo: UsageRepo | None,
        tz: str = "Asia/Kolkata",
        warn_ratio: float = 0.8,
        on_warn: WarnHook | None = None,
        resync_s: float = 60.0,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._repo = repo
        self._tz = ZoneInfo(tz)
        self._warn_ratio = warn_ratio
        self._on_warn = on_warn
        self._resync_s = resync_s
        self._clock = clock
        self._spent: dict[tuple[str, date], int] = {}
        self._synced_at: dict[tuple[str, date], float] = {}
        self._warned: set[tuple[str, date]] = set()
        self._exceeded_logged: set[tuple[str, date]] = set()
        self._lock = asyncio.Lock()

    def _day(self) -> tuple[date, datetime]:
        local = self._clock().astimezone(self._tz)
        start_local = datetime.combine(local.date(), datetime.min.time(), tzinfo=self._tz)
        return local.date(), start_local.astimezone(UTC)

    async def spent(self, tenant_id: str) -> int:
        day, since = self._day()
        key = (tenant_id, day)
        now = time.monotonic()
        if self._repo is not None and (
            key not in self._spent or now - self._synced_at.get(key, 0) > self._resync_s
        ):
            try:
                db_val = await self._repo.ai_spend_since(tenant_id, since)
                # other replicas also spend; take the max of local view and DB.
                self._spent[key] = max(self._spent.get(key, 0), int(db_val))
                self._synced_at[key] = now
            except Exception as exc:
                log.warning("ai_budget_sync_failed", tenant_id=tenant_id, error=type(exc).__name__)
        return self._spent.get(key, 0)

    async def remaining(self, tenant_id: str, limit: int) -> int:
        return limit - await self.spent(tenant_id)

    async def is_exceeded(self, tenant_id: str, limit: int) -> bool:
        spent = await self.spent(tenant_id)
        exceeded = spent >= limit
        day = self._day()[0]
        if exceeded and (tenant_id, day) not in self._exceeded_logged:
            self._exceeded_logged.add((tenant_id, day))
            log.warning("ai_budget_exceeded", tenant_id=tenant_id, spent_paise=spent, limit_paise=limit)
        return exceeded

    async def add(self, tenant_id: str, paise: int, limit: int) -> None:
        day = self._day()[0]
        key = (tenant_id, day)
        async with self._lock:
            self._spent[key] = self._spent.get(key, 0) + max(0, paise)
            total = self._spent[key]
        if limit > 0 and total >= self._warn_ratio * limit and key not in self._warned:
            self._warned.add(key)
            log.warning("ai_budget_warning", tenant_id=tenant_id, spent_paise=total, limit_paise=limit)
            if self._on_warn is not None:
                try:
                    await self._on_warn(tenant_id, total, limit)
                except Exception as exc:
                    log.warning("ai_budget_warn_hook_failed", error=type(exc).__name__)

    def prune(self) -> None:
        cutoff = self._day()[0] - timedelta(days=2)
        for d in (self._spent, self._synced_at):
            for k in [k for k in d if k[1] < cutoff]:
                d.pop(k, None)
