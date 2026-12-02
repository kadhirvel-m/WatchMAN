"""The AI router: every LLM/VLM/embedding/speech call goes through here (ADR 5).

Responsibilities: per-tenant/per-task policy, ordered fallback chain (A01), per-provider circuit
breakers, narrow retries (transient errors only), budget enforcement + degrade to local model
(A02), PII redaction before external calls, response caching, usage accounting in paise.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import random
import time
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from ai_brain.observability import Metrics, get_logger, tracer
from ai_brain.router.budget import BudgetManager, UsageRecord, UsageRepo
from ai_brain.router.policy import ChainEntry, PolicyStore, TaskPolicy, TenantPolicy
from ai_brain.router.pricing import Price, cost_paise, price_for
from ai_brain.router.redaction import Redactor
from ai_brain.router.resilience import BreakerState, CircuitBreaker, TTLCache
from ai_brain.router.types import (
    TASK_CAPABILITY,
    AllProvidersFailed,
    BudgetExceeded,
    CallOptions,
    Capability,
    ChatRequest,
    ChatResult,
    EmbedResult,
    ErrorKind,
    Message,
    Provider,
    ProviderError,
    SttResult,
    Task,
    TranslateResult,
    TtsResult,
    Usage,
)

log = get_logger(__name__)
T = TypeVar("T", ChatResult, EmbedResult, SttResult, TtsResult, TranslateResult)

Validator = Callable[[ChatResult], None]


class InvalidOutput(Exception):
    """Raised by a validator when the model output does not satisfy the expected schema."""


class AIRouter:
    def __init__(
        self,
        providers: dict[str, Provider],
        policies: PolicyStore,
        budget: BudgetManager,
        usage_repo: UsageRepo | None,
        metrics: Metrics,
        *,
        usd_inr: float = 88.0,
        price_overrides: dict[str, Price] | None = None,
        breaker_factory: Callable[[str], CircuitBreaker] | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.providers = providers
        self.policies = policies
        self.budget = budget
        self._usage = usage_repo
        self.metrics = metrics
        self._usd_inr = usd_inr
        self._prices = price_overrides or {}
        mk = breaker_factory or (lambda n: CircuitBreaker(name=n))
        self.breakers: dict[str, CircuitBreaker] = {name: mk(name) for name in providers}
        self.cache = TTLCache()
        self._sleep = sleep

    # ----------------------------------------------------------------------------- public API
    async def chat(
        self,
        task: Task,
        tenant_id: str | None,
        req: ChatRequest,
        *,
        redactor: Redactor | None = None,
        validate: Validator | None = None,
        request_id: str | None = None,
        max_cost_paise: int | None = None,
    ) -> ChatResult:
        pol = await self.policies.get(tenant_id)
        needs_vision = any(m.images for m in req.messages)
        cap = Capability.VISION if needs_vision else TASK_CAPABILITY.get(task, Capability.CHAT)
        if cap == Capability.VISION and task in (Task.CHAT, Task.CAPTION, Task.SUMMARY) and not needs_vision:
            cap = Capability.CHAT
        tp = pol.for_task(task)
        cache_key = (
            self._cache_key(tenant_id, task, req.model_dump(mode="json")) if tp.cache_ttl_s > 0 else None
        )
        if cache_key and (hit := self.cache.get(cache_key)) is not None:
            self.metrics.cache_hits.labels(task.value).inc()
            cached_chat: ChatResult = hit.model_copy(update={"cached": True, "cost_paise": 0})
            return cached_chat

        async def call(p: Provider, entry: ChainEntry, external: bool) -> ChatResult:
            r = req
            if external and pol.redact_pii and redactor is not None:
                r = _redact_request(req, redactor)
            opts = CallOptions(model=entry.model, timeout_s=entry.timeout_s, extra=entry.extra)
            estimate = self._estimate_cost(p.name, entry.model, r)
            ceiling = (
                min(x for x in (entry.max_cost_paise, max_cost_paise) if x is not None)
                if (entry.max_cost_paise is not None or max_cost_paise is not None)
                else None
            )
            if ceiling is not None and estimate > ceiling:
                raise ProviderError(
                    p.name, ErrorKind.BAD_REQUEST, f"estimated cost {estimate}p exceeds cap {ceiling}p"
                )
            result = await p.chat(r, opts)
            if validate is not None:
                try:
                    validate(result)
                except InvalidOutput as exc:
                    # one corrective retry on the same provider, then fall back
                    fix = r.model_copy(deep=True)
                    fix.messages.append(Message(role="assistant", text=result.text[:2000]))
                    fix.messages.append(
                        Message(
                            role="user",
                            text=f"Your previous reply was invalid: {str(exc)[:200]}. "
                            "Reply again with ONLY valid JSON matching the schema.",
                        )
                    )
                    second = await p.chat(fix, opts)
                    second.usage = _add_usage(result.usage, second.usage)
                    try:
                        validate(second)
                    except InvalidOutput as exc2:
                        raise ProviderError(p.name, ErrorKind.INVALID_OUTPUT, str(exc2)[:200]) from exc2
                    result = second
            if redactor is not None and redactor.mapping:
                result.text = redactor.restore(result.text)
            return result

        result = await self._run(task, cap, tenant_id, pol, tp, call, request_id)
        if cache_key:
            self.cache.set(cache_key, result, tp.cache_ttl_s)
        return result

    async def embed(
        self, tenant_id: str | None, texts: list[str], *, request_id: str | None = None
    ) -> EmbedResult:
        pol = await self.policies.get(tenant_id)
        tp = pol.for_task(Task.EMBED)
        key = self._cache_key(tenant_id, Task.EMBED, {"t": texts}) if tp.cache_ttl_s > 0 else None
        if key and (hit := self.cache.get(key)) is not None:
            self.metrics.cache_hits.labels("embed").inc()
            cached_emb: EmbedResult = hit.model_copy(update={"cached": True, "cost_paise": 0})
            return cached_emb

        async def call(p: Provider, entry: ChainEntry, external: bool) -> EmbedResult:
            red = Redactor()
            payload = [red.redact(t) for t in texts] if external and pol.redact_pii else texts
            return await p.embed(payload, CallOptions(entry.model, entry.timeout_s, entry.extra))

        res = await self._run(Task.EMBED, Capability.EMBED, tenant_id, pol, tp, call, request_id)
        if key:
            self.cache.set(key, res, tp.cache_ttl_s)
        return res

    async def stt(
        self,
        tenant_id: str | None,
        audio: bytes,
        mime: str,
        language: str | None,
        duration_s: float,
        *,
        request_id: str | None = None,
    ) -> SttResult:
        pol = await self.policies.get(tenant_id)

        async def call(p: Provider, entry: ChainEntry, external: bool) -> SttResult:
            extra = {**entry.extra, "duration_s": duration_s}
            return await p.stt(audio, mime, language, CallOptions(entry.model, entry.timeout_s, extra))

        return await self._run(
            Task.STT, Capability.STT, tenant_id, pol, pol.for_task(Task.STT), call, request_id
        )

    async def tts(
        self, tenant_id: str | None, text: str, language: str, *, request_id: str | None = None
    ) -> TtsResult:
        pol = await self.policies.get(tenant_id)

        async def call(p: Provider, entry: ChainEntry, external: bool) -> TtsResult:
            return await p.tts(text, language, CallOptions(entry.model, entry.timeout_s, entry.extra))

        return await self._run(
            Task.TTS, Capability.TTS, tenant_id, pol, pol.for_task(Task.TTS), call, request_id
        )

    async def translate(
        self, tenant_id: str | None, text: str, source: str, target: str, *, request_id: str | None = None
    ) -> TranslateResult:
        pol = await self.policies.get(tenant_id)
        tp = pol.for_task(Task.TRANSLATE)
        key = self._cache_key(tenant_id, Task.TRANSLATE, {"t": text, "s": source, "d": target})
        if (hit := self.cache.get(key)) is not None:
            cached_tr: TranslateResult = hit.model_copy(update={"cost_paise": 0})
            return cached_tr

        async def call(p: Provider, entry: ChainEntry, external: bool) -> TranslateResult:
            opts = CallOptions(entry.model, entry.timeout_s, entry.extra)
            if Capability.TRANSLATE in p.capabilities:
                return await p.translate(text, source, target, opts)
            lang = {"ta": "Tamil", "en": "English"}.get(target, target)
            cr = await p.chat(
                ChatRequest(
                    system=f"Translate the user's text to {lang}. Output only the translation.",
                    messages=[Message(role="user", text=text)],
                    max_tokens=600,
                ),
                opts,
            )
            return TranslateResult(
                text=cr.text.strip(),
                usage=cr.usage,
                provider=cr.provider,
                model=cr.model,
                latency_ms=cr.latency_ms,
            )

        res = await self._run(
            Task.TRANSLATE,
            Capability.CHAT,
            tenant_id,
            pol,
            tp,
            call,
            request_id,
            accept_caps={Capability.TRANSLATE, Capability.CHAT},
        )
        self.cache.set(key, res, tp.cache_ttl_s or 3600)
        return res

    # ----------------------------------------------------------------------------- admin
    def provider_health(self) -> list[dict[str, Any]]:
        out = []
        for name, p in self.providers.items():
            br = self.breakers[name]
            out.append(
                {
                    "provider": name,
                    "capabilities": sorted(c.value for c in p.capabilities),
                    "external": p.external,
                    "circuit": br.snapshot(),
                    "healthy": br.state is not BreakerState.OPEN,
                }
            )
        return out

    async def test_provider(
        self, name: str, capability: Capability, model: str | None = None
    ) -> dict[str, Any]:
        p = self.providers.get(name)
        if p is None:
            return {"provider": name, "ok": False, "error": "unknown provider"}
        if capability not in p.capabilities:
            return {"provider": name, "ok": False, "error": f"{capability.value} not supported"}
        pol = self.policies.base
        entry_model = model or next(
            (e.model for tp in pol.tasks.values() for e in tp.chain if e.provider == name), "default"
        )
        opts = CallOptions(model=entry_model, timeout_s=15.0)
        t0 = time.perf_counter()
        try:
            if capability is Capability.EMBED:
                await p.embed(["health check"], CallOptions(entry_model, 15.0, {"dim": 768}))
            elif capability is Capability.TTS:
                await p.tts("WatchMAN test", "en", opts)
            elif capability is Capability.TRANSLATE:
                await p.translate("hello", "en", "ta", opts)
            elif capability is Capability.STT:
                return {"provider": name, "ok": False, "error": "stt test needs audio; use a recorded sample"}
            else:
                await p.chat(
                    ChatRequest(messages=[Message(role="user", text="Reply with OK")], max_tokens=16), opts
                )
        except ProviderError as exc:
            self.breakers[name].record_failure(exc.message, auth=exc.kind is ErrorKind.AUTH)
            return {
                "provider": name,
                "ok": False,
                "error": f"{exc.kind.value}: {exc.message}"[:200],
                "latency_ms": int((time.perf_counter() - t0) * 1000),
            }
        self.breakers[name].record_success()
        return {
            "provider": name,
            "ok": True,
            "model": entry_model,
            "latency_ms": int((time.perf_counter() - t0) * 1000),
        }

    # ----------------------------------------------------------------------------- internals
    async def _run(
        self,
        task: Task,
        cap: Capability,
        tenant_id: str | None,
        pol: TenantPolicy,
        tp: TaskPolicy,
        call: Callable[[Provider, ChainEntry, bool], Awaitable[T]],
        request_id: str | None,
        accept_caps: set[Capability] | None = None,
    ) -> T:
        chain = tp.chain
        degraded = False
        if tenant_id is not None and await self.budget.is_exceeded(tenant_id, pol.daily_budget_paise):
            self.metrics.budget_events.labels("exceeded").inc()
            if not tp.degrade_chain:
                raise BudgetExceeded(tenant_id, await self.budget.spent(tenant_id), pol.daily_budget_paise)
            chain = tp.degrade_chain  # A02: degrade to local model
            degraded = True
        errors: list[str] = []
        accept = accept_caps or {cap}
        with tracer.start_as_current_span(f"ai.{task.value}") as span:
            span.set_attribute("wm.task", task.value)
            if tenant_id:
                span.set_attribute("wm.tenant_id", tenant_id)
            for idx, entry in enumerate(chain):
                p = self.providers.get(entry.provider)
                if p is None:
                    continue
                if not (accept & set(p.capabilities)):
                    continue
                breaker = self.breakers.setdefault(entry.provider, CircuitBreaker(name=entry.provider))
                if not breaker.allow():
                    errors.append(f"{entry.provider}: circuit open")
                    self.metrics.ai_requests.labels(entry.provider, task.value, "circuit_open").inc()
                    continue
                if idx > 0 or errors:
                    self.metrics.ai_fallbacks.labels(task.value).inc()
                for attempt in range(tp.max_attempts_per_provider):
                    t0 = time.perf_counter()
                    try:
                        async with asyncio.timeout(entry.timeout_s + 1.0):
                            result = await call(p, entry, p.external)
                    except TimeoutError:
                        err = ProviderError(entry.provider, ErrorKind.TIMEOUT, "deadline exceeded")
                    except ProviderError as exc:
                        err = exc
                    except Exception as exc:  # adapter bug must not take the chain down
                        log.exception(
                            "ai_provider_unexpected_error", provider=entry.provider, task=task.value
                        )
                        err = ProviderError(entry.provider, ErrorKind.RETRYABLE, type(exc).__name__)
                    else:
                        breaker.record_success()
                        self._set_breaker_gauge(entry.provider)
                        await self._account(task, tenant_id, pol, entry, result, t0, request_id, degraded)
                        span.set_attribute("wm.provider", entry.provider)
                        return result
                    latency = time.perf_counter() - t0
                    self.metrics.ai_latency.labels(entry.provider, task.value).observe(latency)
                    self.metrics.ai_requests.labels(entry.provider, task.value, err.kind.value).inc()
                    await self._record_failure(task, tenant_id, entry, err, latency, request_id)
                    errors.append(f"{entry.provider}: {err.kind.value}")
                    if err.kind in (
                        ErrorKind.AUTH,
                        ErrorKind.RETRYABLE,
                        ErrorKind.TIMEOUT,
                        ErrorKind.RATE_LIMIT,
                    ):
                        breaker.record_failure(err.message, auth=err.kind is ErrorKind.AUTH)
                        self._set_breaker_gauge(entry.provider)
                    log.warning(
                        "ai_provider_failed",
                        provider=entry.provider,
                        task=task.value,
                        kind=err.kind.value,
                        attempt=attempt + 1,
                        tenant_id=tenant_id,
                    )
                    if (
                        not err.retryable
                        or err.kind is ErrorKind.RATE_LIMIT
                        or breaker.state is BreakerState.OPEN
                    ):
                        break  # fall through to next provider
                    if attempt + 1 < tp.max_attempts_per_provider:
                        await self._sleep(min(2.0, 0.2 * (2**attempt)) * (0.5 + random.random()))
            span.set_attribute("wm.all_failed", True)
        raise AllProvidersFailed(task.value, errors or ["no provider configured for task"])

    async def _account(
        self,
        task: Task,
        tenant_id: str | None,
        pol: TenantPolicy,
        entry: ChainEntry,
        result: Any,
        t0: float,
        request_id: str | None,
        degraded: bool,
    ) -> None:
        latency = time.perf_counter() - t0
        usage: Usage = result.usage
        price = price_for(entry.provider, entry.model, self._prices)
        paise = cost_paise(price, usage, self._usd_inr)
        result.cost_paise = paise
        if not result.latency_ms:
            result.latency_ms = int(latency * 1000)
        self.metrics.ai_latency.labels(entry.provider, task.value).observe(latency)
        self.metrics.ai_requests.labels(entry.provider, task.value, "degraded" if degraded else "ok").inc()
        self.metrics.ai_cost_paise.labels(tenant_id or "platform", entry.provider, task.value).inc(paise)
        if tenant_id is not None:
            await self.budget.add(tenant_id, paise, pol.daily_budget_paise)
        if self._usage is not None:
            rec = UsageRecord(
                tenant_id=tenant_id,
                task=task.value,
                provider=entry.provider,
                model=entry.model,
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                cached_input_tokens=usage.cached_input_tokens,
                cost_paise=paise,
                latency_ms=int(latency * 1000),
                status="degraded" if degraded else "ok",
                request_id=request_id,
            )
            try:
                await self._usage.record_ai_usage(rec)
            except Exception as exc:  # accounting failure must not fail the user request
                log.warning("ai_usage_record_failed", error=type(exc).__name__)

    async def _record_failure(
        self,
        task: Task,
        tenant_id: str | None,
        entry: ChainEntry,
        err: ProviderError,
        latency: float,
        request_id: str | None,
    ) -> None:
        if self._usage is None:
            return
        try:
            await self._usage.record_ai_usage(
                UsageRecord(
                    tenant_id=tenant_id,
                    task=task.value,
                    provider=entry.provider,
                    model=entry.model,
                    input_tokens=0,
                    output_tokens=0,
                    cached_input_tokens=0,
                    cost_paise=0,
                    latency_ms=int(latency * 1000),
                    status="error",
                    request_id=request_id,
                    error_kind=err.kind.value,
                )
            )
        except Exception as exc:
            log.warning("ai_usage_record_failed", error=type(exc).__name__)

    def _set_breaker_gauge(self, provider: str) -> None:
        self.metrics.breaker_state.labels(provider).set(int(self.breakers[provider].state))

    def _estimate_cost(self, provider: str, model: str, req: ChatRequest) -> int:
        chars = (
            len(req.system)
            + sum(len(m.text) for m in req.messages)
            + sum(len(json.dumps(t.parameters)) for t in req.tools)
        )
        images = sum(len(m.images) for m in req.messages)
        est = Usage(input_tokens=chars // 3 + images * 1300, output_tokens=min(req.max_tokens, 400))
        return cost_paise(price_for(provider, model, self._prices), est, self._usd_inr)

    @staticmethod
    def _cache_key(tenant_id: str | None, task: Task, payload: Any) -> str:
        blob = json.dumps({"t": tenant_id, "k": task.value, "p": payload}, sort_keys=True, ensure_ascii=False)
        return hashlib.sha256(blob.encode()).hexdigest()


def _redact_request(req: ChatRequest, red: Redactor) -> ChatRequest:
    r = req.model_copy(deep=True)
    r.system = red.redact(r.system)
    for m in r.messages:
        m.text = red.redact(m.text)
        for tc in m.tool_calls:
            tc.arguments = json.loads(red.redact(json.dumps(tc.arguments, ensure_ascii=False)))
        # provider_raw holds the model's own (already redacted-input) content: keep for replay.
    return r


def _add_usage(a: Usage, b: Usage) -> Usage:
    return Usage(
        input_tokens=a.input_tokens + b.input_tokens,
        output_tokens=a.output_tokens + b.output_tokens,
        cached_input_tokens=a.cached_input_tokens + b.cached_input_tokens,
        cache_write_tokens=a.cache_write_tokens + b.cache_write_tokens,
    )
