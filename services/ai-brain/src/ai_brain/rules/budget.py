"""BL-11 runtime cap: per-tenant daily VLM spend of prompt-compiled rules (A02)."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from ai_brain.repo.features import FeatureStore


class PromptRuleSpend:
    """Spend is accounted per tenant and local day in ``prompt_rule_vlm_spend``.

    ``allow`` is checked before each verify call of a prompt rule; once the cap is reached the
    rule's triggers are passed on ``unverified`` (no VLM call), so cost is bounded while a
    high-severity custom rule still alerts (fail-open for safety, A01).
    """

    def __init__(
        self,
        features: FeatureStore,
        cap_paise: int,
        timezone: str = "Asia/Kolkata",
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._features = features
        self._cap = cap_paise
        self._tz = ZoneInfo(timezone)
        self._clock = clock

    def _day(self) -> date:
        return self._clock().astimezone(self._tz).date()

    async def spent(self, tenant_id: str) -> int:
        return await self._features.prompt_rule_spend(tenant_id, self._day())

    async def allow(self, tenant_id: str) -> bool:
        return await self.spent(tenant_id) < self._cap

    async def add(self, tenant_id: str, paise: int) -> None:
        await self._features.add_prompt_rule_spend(tenant_id, self._day(), paise)

    @property
    def cap_paise(self) -> int:
        return self._cap
