"""Per-tenant, per-task AI policy (fallback chains, models, timeouts, cost caps, budgets).

Source of truth is the ``ai_provider_configs`` table; rows with ``tenant_id IS NULL`` are the
global defaults, tenant rows override per task. Policies are cached for ``ttl_s`` and invalidated
on ``wm.cmd.config.changed`` with ``kind == "ai_policy"``.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Iterable
from typing import Any, Protocol

from pydantic import BaseModel, Field, ValidationError

from ai_brain.observability import get_logger
from ai_brain.router.types import Task

log = get_logger(__name__)


class ChainEntry(BaseModel):
    provider: str
    model: str
    timeout_s: float = Field(default=15.0, gt=0, le=120)
    max_cost_paise: int | None = Field(default=None, ge=0)
    extra: dict[str, Any] = Field(default_factory=dict)


class TaskPolicy(BaseModel):
    task: Task
    chain: list[ChainEntry]
    degrade_chain: list[ChainEntry] = Field(default_factory=list)
    max_attempts_per_provider: int = Field(default=2, ge=1, le=4)
    cache_ttl_s: float = Field(default=0.0, ge=0)


class TenantPolicy(BaseModel):
    tenant_id: str | None = None
    daily_budget_paise: int = Field(default=50_000, ge=0)
    redact_pii: bool = True
    tasks: dict[Task, TaskPolicy]
    verify_calibration: dict[str, tuple[float, float]] = Field(default_factory=dict)  # provider -> (a, b)

    def for_task(self, task: Task) -> TaskPolicy:
        return self.tasks[task]


class PolicyRow(BaseModel):
    """Row shape expected from ``ai_provider_configs`` (see README)."""

    tenant_id: str | None = None
    task: Task | None = None
    chain: list[ChainEntry] | None = None
    degrade_chain: list[ChainEntry] | None = None
    cache_ttl_s: float | None = None
    daily_budget_paise: int | None = None
    redact_pii: bool | None = None
    verify_calibration: dict[str, tuple[float, float]] | None = None
    enabled: bool = True


class PolicyRepo(Protocol):
    async def load_ai_policy_rows(self, tenant_id: str | None) -> list[dict[str, Any]]: ...

    async def save_ai_policy_row(self, row: dict[str, Any]) -> None: ...


def default_policy(
    available: Iterable[str],
    *,
    daily_budget_paise: int,
    selfhosted_model: str = "qwen2.5-vl-7b-instruct",
    selfhosted_embed_model: str = "multilingual-e5-base",
    azure_deployment: str = "gpt-4.1-mini",
    bedrock_model: str = "anthropic.claude-opus-5-5",
) -> TenantPolicy:
    av = set(available)

    def c(
        provider: str, model: str, timeout: float, cap: int | None = None, **extra: Any
    ) -> list[ChainEntry]:
        return (
            [ChainEntry(provider=provider, model=model, timeout_s=timeout, max_cost_paise=cap, extra=extra)]
            if provider in av
            else []
        )

    def llm_chain(timeout: float, cap: int) -> list[ChainEntry]:
        return [
            *c("vertex-gemini", "gemini-2.5-flash", timeout, cap),
            *c("anthropic", "claude-opus-5-5", timeout, cap),
            *c("anthropic-vertex", "claude-opus-5-5", timeout, cap),
            *c("openai", "gpt-4.1-mini", timeout, cap),
            *c("azure-openai", azure_deployment, timeout, cap),
            *c("bedrock", bedrock_model, timeout, cap),
            *c("selfhosted", selfhosted_model, timeout * 2, None),
            *c("fake", "fake-1", timeout, None),
        ]

    local = [*c("selfhosted", selfhosted_model, 30.0), *c("fake", "fake-1", 5.0), *c("rules", "rules-1", 5.0)]
    tasks = {
        Task.VERIFY: TaskPolicy(task=Task.VERIFY, chain=llm_chain(6.0, 60), degrade_chain=local),
        Task.CHAT: TaskPolicy(
            task=Task.CHAT, chain=[*llm_chain(12.0, 80), *c("rules", "rules-1", 5.0)], degrade_chain=local
        ),
        Task.CAPTION: TaskPolicy(
            task=Task.CAPTION, chain=llm_chain(10.0, 20), degrade_chain=local, cache_ttl_s=86400
        ),
        Task.SUMMARY: TaskPolicy(task=Task.SUMMARY, chain=llm_chain(20.0, 120), degrade_chain=local),
        Task.EMBED: TaskPolicy(
            task=Task.EMBED,
            # One embedding space per deployment: retrieval filters rows by model, so a
            # fallback model never gets compared against another model's vectors.
            chain=[
                *c("vertex-gemini", "text-multilingual-embedding-002", 8.0, 5, dim=768),
                *c("openai", "text-embedding-3-small", 8.0, 5, dim=768),
                *c("selfhosted", selfhosted_embed_model, 8.0, None, dim=768),
                *c("fake", "fake-embed-768", 2.0, None, dim=768),
            ][:1],
            cache_ttl_s=3600,
        ),
        Task.STT: TaskPolicy(
            task=Task.STT, chain=[*c("sarvam", "saarika:v2.5", 20.0), *c("fake", "fake-stt", 2.0)]
        ),
        Task.TTS: TaskPolicy(
            task=Task.TTS, chain=[*c("sarvam", "bulbul:v2", 15.0), *c("fake", "fake-tts", 2.0)]
        ),
        Task.TRANSLATE: TaskPolicy(
            task=Task.TRANSLATE,
            chain=[*c("sarvam", "mayura:v1", 10.0), *llm_chain(10.0, 10)],
            cache_ttl_s=86400,
        ),
    }
    return TenantPolicy(tenant_id=None, daily_budget_paise=daily_budget_paise, tasks=tasks)


def merge_rows(base: TenantPolicy, rows: list[dict[str, Any]], tenant_id: str | None) -> TenantPolicy:
    """Apply global (tenant_id NULL) rows then tenant rows on top of ``base``."""
    pol = base.model_copy(deep=True)
    pol.tenant_id = tenant_id
    parsed: list[PolicyRow] = []
    for raw in rows:
        try:
            parsed.append(PolicyRow.model_validate(raw))
        except ValidationError as exc:
            log.warning("ai_policy_row_invalid", tenant_id=tenant_id, error=str(exc)[:200])
    parsed.sort(key=lambda r: r.tenant_id is not None)  # global first, tenant overrides after
    for r in parsed:
        if not r.enabled:
            continue
        if r.daily_budget_paise is not None:
            pol.daily_budget_paise = r.daily_budget_paise
        if r.redact_pii is not None:
            pol.redact_pii = r.redact_pii
        if r.verify_calibration:
            pol.verify_calibration.update(r.verify_calibration)
        if r.task is not None:
            tp = pol.tasks.get(r.task) or TaskPolicy(task=r.task, chain=[])
            if r.chain:
                tp.chain = r.chain
            if r.degrade_chain is not None:
                tp.degrade_chain = r.degrade_chain
            if r.cache_ttl_s is not None:
                tp.cache_ttl_s = r.cache_ttl_s
            pol.tasks[r.task] = tp
    return pol


class PolicyStore:
    def __init__(
        self,
        repo: PolicyRepo | None,
        base: TenantPolicy,
        ttl_s: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._repo = repo
        self._base = base
        self._ttl = ttl_s
        self._clock = clock
        self._cache: dict[str | None, tuple[float, TenantPolicy]] = {}
        self._lock = asyncio.Lock()

    @property
    def base(self) -> TenantPolicy:
        return self._base

    async def get(self, tenant_id: str | None) -> TenantPolicy:
        hit = self._cache.get(tenant_id)
        if hit and self._clock() - hit[0] < self._ttl:
            return hit[1]
        async with self._lock:
            rows: list[dict[str, Any]] = []
            if self._repo is not None:
                try:
                    rows = await self._repo.load_ai_policy_rows(tenant_id)
                except Exception as exc:  # DB down (P03): keep serving last known / base policy
                    log.warning("ai_policy_load_failed", tenant_id=tenant_id, error=type(exc).__name__)
                    if hit:
                        return hit[1]
            pol = merge_rows(self._base, rows, tenant_id)
            self._cache[tenant_id] = (self._clock(), pol)
            return pol

    def invalidate(self, tenant_id: str | None = None) -> None:
        if tenant_id is None:
            self._cache.clear()
        else:
            self._cache.pop(tenant_id, None)

    async def set_default(
        self, task: Task, provider: str, model: str, tenant_id: str | None, timeout_s: float | None = None
    ) -> TenantPolicy:
        """Move ``provider`` to the head of the task's chain (admin "switch default")."""
        pol = await self.get(tenant_id)
        tp = pol.for_task(task)
        rest = [e for e in tp.chain if e.provider != provider]
        head = ChainEntry(
            provider=provider,
            model=model,
            timeout_s=timeout_s or (tp.chain[0].timeout_s if tp.chain else 15.0),
        )
        new_chain = [head, *rest]
        row = {
            "tenant_id": tenant_id,
            "task": task.value,
            "chain": [e.model_dump() for e in new_chain],
            "enabled": True,
        }
        if self._repo is not None:
            await self._repo.save_ai_policy_row(row)
        if tenant_id is None:
            self._base.tasks[task] = TaskPolicy(
                task=task,
                chain=new_chain,
                degrade_chain=tp.degrade_chain,
                max_attempts_per_provider=tp.max_attempts_per_provider,
                cache_ttl_s=tp.cache_ttl_s,
            )
        self.invalidate(None if tenant_id is None else tenant_id)
        return await self.get(tenant_id)
