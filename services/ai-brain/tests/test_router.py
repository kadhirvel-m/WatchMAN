"""AI router: fallback chain, circuit breaker, retries (A01), budgets + accounting (A02), redaction, caching."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from ai_brain.observability import Metrics
from ai_brain.repo.memory import InMemoryStore
from ai_brain.router.budget import BudgetManager
from ai_brain.router.policy import ChainEntry, PolicyStore, TaskPolicy, TenantPolicy, merge_rows
from ai_brain.router.pricing import DEFAULT_PRICES, Price, cost_paise
from ai_brain.router.providers.fake import FakeProvider
from ai_brain.router.redaction import Redactor
from ai_brain.router.resilience import BreakerState, CircuitBreaker
from ai_brain.router.router import AIRouter
from ai_brain.router.types import (
    AllProvidersFailed,
    BudgetExceeded,
    ChatRequest,
    ChatResult,
    ErrorKind,
    Message,
    ProviderError,
    Task,
    Usage,
)

T = "11111111-1111-4111-8111-111111111111"


def _policy(
    chain: list[str], degrade: list[str] | None = None, budget: int = 10_000, cache: float = 0
) -> TenantPolicy:
    def e(n: str) -> ChainEntry:
        return ChainEntry(provider=n, model=f"{n}-model" if n != "p1" else "gemini-2.5-flash", timeout_s=2)

    tasks = {
        t: TaskPolicy(
            task=t,
            chain=[e(n) for n in chain],
            degrade_chain=[e(n) for n in (degrade or [])],
            cache_ttl_s=cache,
        )
        for t in Task
    }
    return TenantPolicy(daily_budget_paise=budget, tasks=tasks)


async def _nosleep(_: float) -> None:
    return None


def make_router(
    providers: dict[str, FakeProvider],
    pol: TenantPolicy,
    store: InMemoryStore | None = None,
    warn: list[tuple[str, int, int]] | None = None,
) -> tuple[AIRouter, InMemoryStore]:
    store = store or InMemoryStore()

    async def on_warn(t: str, s: int, lim: int) -> None:
        if warn is not None:
            warn.append((t, s, lim))

    budget = BudgetManager(store, on_warn=on_warn)
    router = AIRouter(dict(providers), PolicyStore(store, pol), budget, store, Metrics(), sleep=_nosleep)  # type: ignore[arg-type]
    return router, store


def req(text: str = "hello") -> ChatRequest:
    return ChatRequest(messages=[Message(role="user", text=text)])


async def test_A01_fallback_to_next_provider_on_timeout() -> None:
    p1, p2 = FakeProvider("p1", external=True), FakeProvider("p2", external=True)
    p1.fail_with = ProviderError("p1", ErrorKind.TIMEOUT, "slow")
    router, store = make_router({"p1": p1, "p2": p2}, _policy(["p1", "p2"]))
    res = await router.chat(Task.CHAT, T, req())
    assert res.provider == "p2"
    assert len(p1.calls) == 2  # timeout is transient: one retry, then fall back
    statuses = [u.status for u in store.usage]
    assert statuses.count("error") == 2 and statuses[-1] == "ok"


async def test_A01_retry_transient_then_success_same_provider() -> None:
    p1 = FakeProvider("p1")
    p1.script.extend([ProviderError("p1", ErrorKind.RETRYABLE, "502"), ChatResult(text="ok")])
    router, _ = make_router({"p1": p1}, _policy(["p1"]))
    res = await router.chat(Task.CHAT, T, req())
    assert res.text == "ok" and len(p1.calls) == 2


async def test_A01_no_retry_on_bad_request_falls_through() -> None:
    p1, p2 = FakeProvider("p1"), FakeProvider("p2")
    p1.script.extend([ProviderError("p1", ErrorKind.BAD_REQUEST, "400"), ChatResult(text="never")])
    router, _ = make_router({"p1": p1, "p2": p2}, _policy(["p1", "p2"]))
    res = await router.chat(Task.CHAT, T, req())
    assert res.provider == "p2" and len(p1.calls) == 1


async def test_A01_all_providers_fail_raises() -> None:
    p1, p2 = FakeProvider("p1"), FakeProvider("p2")
    p1.fail_with = ProviderError("p1", ErrorKind.RETRYABLE, "down")
    p2.fail_with = ProviderError("p2", ErrorKind.AUTH, "401")
    router, _ = make_router({"p1": p1, "p2": p2}, _policy(["p1", "p2"]))
    with pytest.raises(AllProvidersFailed) as ei:
        await router.chat(Task.VERIFY, T, req())
    assert any("p2: auth" in e for e in ei.value.errors)


async def test_A01_circuit_breaker_opens_and_skips_provider() -> None:
    p1, p2 = FakeProvider("p1"), FakeProvider("p2")
    p1.fail_with = ProviderError("p1", ErrorKind.RETRYABLE, "down")
    router, _ = make_router({"p1": p1, "p2": p2}, _policy(["p1", "p2"]))
    for _ in range(3):  # 2 attempts per call -> 6 failures >= threshold 5
        await router.chat(Task.CHAT, T, req())
    assert router.breakers["p1"].state is BreakerState.OPEN
    calls_before = len(p1.calls)
    res = await router.chat(Task.CHAT, T, req())
    assert res.provider == "p2" and len(p1.calls) == calls_before  # skipped while open
    health = {h["provider"]: h for h in router.provider_health()}
    assert health["p1"]["healthy"] is False


def test_A01_breaker_half_open_recovers_and_auth_opens_long() -> None:
    clock = [0.0]
    br = CircuitBreaker("x", failure_threshold=2, cooldown_s=10, auth_cooldown_s=300, clock=lambda: clock[0])
    br.record_failure("e")
    br.record_failure("e")
    assert br.state is BreakerState.OPEN and not br.allow()
    clock[0] = 11
    assert br.allow() and br.state is BreakerState.HALF_OPEN
    assert not br.allow()  # only one probe in half-open
    br.record_success()
    assert br.state is BreakerState.CLOSED
    br.record_failure("401", auth=True)
    clock[0] = 100
    assert not br.allow()
    clock[0] = 412
    assert br.allow()


async def test_A01_rate_limit_moves_to_next_provider_without_retry() -> None:
    p1, p2 = FakeProvider("p1"), FakeProvider("p2")
    p1.script.extend([ProviderError("p1", ErrorKind.RATE_LIMIT, "429"), ChatResult(text="x")])
    router, _ = make_router({"p1": p1, "p2": p2}, _policy(["p1", "p2"]))
    assert (await router.chat(Task.CHAT, T, req())).provider == "p2"
    assert len(p1.calls) == 1


async def test_A02_usage_accounted_in_paise() -> None:
    p1 = FakeProvider("p1")
    p1.script.append(ChatResult(text="x", usage=Usage(input_tokens=1_000_000, output_tokens=100_000)))
    router, store = make_router({"p1": p1}, _policy(["p1"]))
    res = await router.chat(Task.CHAT, T, req())
    # gemini-2.5-flash: $0.30 in + $0.25 out = $0.55 * 88 = Rs 48.4 = 4840 paise
    assert res.cost_paise == 4840
    assert store.usage[-1].cost_paise == 4840 and store.usage[-1].tenant_id == T
    assert await router.budget.spent(T) == 4840


async def test_A02_budget_exceeded_degrades_to_local_model() -> None:
    p1, local = FakeProvider("p1", external=True), FakeProvider("local", external=False)
    router, store = make_router({"p1": p1, "local": local}, _policy(["p1"], degrade=["local"], budget=100))
    p1.script.append(ChatResult(text="x", usage=Usage(input_tokens=1_000_000)))
    await router.chat(Task.CHAT, T, req())  # spends 2640 paise > 100
    res = await router.chat(Task.CHAT, T, req())
    assert res.provider == "local"
    assert store.usage[-1].status == "degraded"


async def test_A02_budget_exceeded_without_degrade_raises() -> None:
    p1 = FakeProvider("p1")
    router, _ = make_router({"p1": p1}, _policy(["p1"], budget=0))
    with pytest.raises(BudgetExceeded):
        await router.chat(Task.CHAT, T, req())


async def test_A02_ops_warning_at_80_percent_once() -> None:
    warned: list[tuple[str, int, int]] = []
    p1 = FakeProvider("p1")
    for _ in range(3):
        p1.script.append(ChatResult(text="x", usage=Usage(input_tokens=40_000)))  # ~106 paise each
    router, _ = make_router({"p1": p1}, _policy(["p1"], budget=250), warn=warned)
    for _ in range(3):
        await router.chat(Task.CHAT, T, req())
    assert len(warned) == 1 and warned[0][0] == T and warned[0][1] >= 200


async def test_A02_budget_resyncs_from_db_across_replicas() -> None:
    store = InMemoryStore()
    from ai_brain.router.budget import UsageRecord

    store.usage.append(UsageRecord(T, "chat", "p", "m", 0, 0, 0, 999, 1, "ok", created_at=datetime.now(UTC)))
    bm = BudgetManager(store)
    assert await bm.spent(T) == 999
    assert await bm.is_exceeded(T, 500)


async def test_per_call_cost_cap_skips_expensive_provider() -> None:
    p1, local = FakeProvider("p1"), FakeProvider("selfhosted")
    router, _ = make_router({"p1": p1, "selfhosted": local}, _policy(["p1", "selfhosted"]))
    res = await router.chat(Task.CHAT, T, req("x" * 300_000), max_cost_paise=5)
    assert res.provider == "selfhosted" and not p1.calls


async def test_redaction_before_external_provider_and_restore() -> None:
    ext = FakeProvider("p1", external=True)
    ext.script.append(ChatResult(text="[STAFF_1] opened the locker at 07:05"))
    router, _ = make_router({"p1": ext}, _policy(["p1"]))
    red = Redactor(staff_names=["Murugan"])
    res = await router.chat(
        Task.CHAT, T, req("Did Murugan call from +91 98765 43210 or mail a@b.com?"), redactor=red
    )
    sent = ext.calls[-1].messages[0].text
    assert "Murugan" not in sent and "98765" not in sent and "a@b.com" not in sent
    assert "[STAFF_1]" in sent and "[PHONE]" in sent
    assert res.text.startswith("Murugan opened")


async def test_no_redaction_for_in_cluster_provider() -> None:
    local = FakeProvider("local", external=False)
    router, _ = make_router({"local": local}, _policy(["local"]))
    await router.chat(Task.CHAT, T, req("call +919876543210"), redactor=Redactor())
    assert "+919876543210" in local.calls[-1].messages[0].text


async def test_response_cache_for_embeddings_is_tenant_scoped() -> None:
    p1 = FakeProvider("p1")
    router, _store = make_router({"p1": p1}, _policy(["p1"], cache=60))
    a = await router.embed(T, ["locker opened"])
    b = await router.embed(T, ["locker opened"])
    c = await router.embed("22222222-2222-4222-8222-222222222222", ["locker opened"])
    assert b.cached and not a.cached and not c.cached
    assert a.vectors == b.vectors


def test_pricing_rounds_up_and_handles_cache_reads() -> None:
    p = DEFAULT_PRICES["claude-opus-5-5"]
    u = Usage(input_tokens=10_000, cached_input_tokens=9_000, output_tokens=0)
    # 1000 uncached * $4/M + 9000 * $0.20/M = $0.0058 -> Rs 0.5104 -> 52 paise (ceil)
    assert cost_paise(p, u, 88.0) == 52
    assert cost_paise(Price(), Usage(input_tokens=10**6), 88.0) == 0
    assert cost_paise(DEFAULT_PRICES["saarika:v2.5"], Usage(audio_seconds=60), 88.0) == 50


def test_policy_rows_merge_global_then_tenant() -> None:
    base = _policy(["p1", "p2"])
    rows = [
        {
            "tenant_id": None,
            "task": "chat",
            "chain": [{"provider": "p2", "model": "m2"}],
            "daily_budget_paise": 9000,
        },
        {"tenant_id": T, "task": "chat", "chain": [{"provider": "p1", "model": "m1"}], "redact_pii": True},
        {"tenant_id": T, "task": "verify", "chain": "garbage"},
    ]
    pol = merge_rows(base, rows, T)
    assert [e.provider for e in pol.for_task(Task.CHAT).chain] == ["p1"]
    assert pol.daily_budget_paise == 9000
    assert [e.provider for e in pol.for_task(Task.VERIFY).chain] == ["p1", "p2"]  # invalid row ignored


async def test_switch_default_provider_persists_and_reorders() -> None:
    store = InMemoryStore()
    ps = PolicyStore(store, _policy(["p1", "p2"]))
    pol = await ps.set_default(Task.CHAT, "p2", "m2", None)
    assert [e.provider for e in pol.for_task(Task.CHAT).chain] == ["p2", "p1"]
    assert store.policy_rows and store.policy_rows[0]["task"] == "chat"
    tpol = await ps.set_default(Task.VERIFY, "p2", "m2", T)
    assert tpol.for_task(Task.VERIFY).chain[0].provider == "p2"
    assert (await ps.get(None)).for_task(Task.VERIFY).chain[0].provider == "p1"


async def test_policy_store_survives_db_outage_P03() -> None:
    class Broken(InMemoryStore):
        async def load_ai_policy_rows(self, tenant_id: str | None) -> list[dict[str, object]]:
            raise ConnectionError("db down")

    ps = PolicyStore(Broken(), _policy(["p1"]))
    pol = await ps.get(T)
    assert pol.for_task(Task.CHAT).chain[0].provider == "p1"
