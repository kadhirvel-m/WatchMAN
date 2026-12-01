"""Payloads we produce validate against contracts/schemas; PgStore parameter/mapping behaviour (fake pool)."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import jsonschema
import pytest

from ai_brain.app import Services
from ai_brain.bus.bus import InMemoryBus
from ai_brain.evals import fixtures as fx
from ai_brain.evals.run import event_to_payload
from ai_brain.repo.models import EventQuery
from ai_brain.repo.postgres import PgStore
from ai_brain.router.budget import UsageRecord

SCHEMAS = Path(__file__).resolve().parents[3] / "contracts" / "schemas"


def load(name: str) -> dict[str, Any]:
    p = SCHEMAS / f"{name}.json"
    if not p.exists():
        pytest.skip(f"contract schema {name} not present")
    return json.loads(p.read_text())


async def test_alert_ack_payload_matches_contract(
    svc: Services, store: Any, bus: InMemoryBus, now: datetime
) -> None:
    await svc.agent.answer(fx.owner_a(store), f"ack alert #{fx.ref('a-alone')}", now=now)
    jsonschema.validate(bus.on(f"wm.alert.ack.{fx.TENANT_A}")[0], load("alert.ack"))


async def test_health_service_payload_matches_contract(svc: Services) -> None:
    import asyncio

    from ai_brain.app import _health_publisher

    task = asyncio.create_task(_health_publisher(svc, interval_s=10))
    await asyncio.sleep(0.05)
    task.cancel()
    msg = svc.bus.on("wm.health.service.ai-brain")[0]  # type: ignore[attr-defined]
    jsonschema.validate(msg, load("health.service"))


def test_fixture_events_match_event_detected_contract(store: Any) -> None:
    sch = load("event.detected")
    for e in store.events[:5]:
        jsonschema.validate(event_to_payload(e), sch)


# --------------------------------------------------------------------------------- PgStore
class FakeConn:
    def __init__(self, rows: list[Any] | None = None, val: Any = None) -> None:
        self.rows = rows or []
        self.val = val
        self.calls: list[tuple[str, tuple[Any, ...]]] = []

    async def fetch(self, sql: str, *args: Any) -> list[Any]:
        self.calls.append((sql, args))
        return self.rows

    async def fetchrow(self, sql: str, *args: Any) -> Any:
        self.calls.append((sql, args))
        return self.rows[0] if self.rows else None

    async def fetchval(self, sql: str, *args: Any) -> Any:
        self.calls.append((sql, args))
        return self.val

    async def execute(self, sql: str, *args: Any) -> str:
        self.calls.append((sql, args))
        return "OK"

    def transaction(self) -> Any:
        @asynccontextmanager
        async def tx() -> Any:
            yield None

        return tx()


class FakePool:
    def __init__(self, conn: FakeConn) -> None:
        self.conn = conn

    def acquire(self, timeout: float | None = None) -> Any:
        conn = self.conn

        @asynccontextmanager
        async def cm() -> Any:
            yield conn

        return cm()


async def test_pg_search_events_always_binds_tenant_and_escapes_like() -> None:
    conn = FakeConn()
    pg = PgStore(FakePool(conn))  # type: ignore[arg-type]
    now = datetime.now(UTC)
    await pg.search_events(
        fx.TENANT_A,
        EventQuery(
            start=now,
            end=now,
            rule_prefixes=("jewellery.counter_%",),
            site_ids=frozenset({fx.SITE_A1}),
            limit=10_000,
        ),
    )
    sql, args = conn.calls[0]
    assert "tenant_id = $1::uuid" in sql and "not is_shadow" in sql
    assert args[0] == fx.TENANT_A and args[5] == ["jewellery.counter\\_\\%%"] and args[7] == 500


async def test_pg_usage_maps_task_status_and_unique_request_ids() -> None:
    conn = FakeConn()
    pg = PgStore(FakePool(conn))  # type: ignore[arg-type]
    rec = UsageRecord(fx.TENANT_A, "chat", "fake", "m", 1, 2, 0, 5, 10, "degraded", request_id="r1")
    await pg.record_ai_usage(rec)
    await pg.record_ai_usage(rec)
    a1, a2 = conn.calls[0][1], conn.calls[1][1]
    assert a1[1] == "assistant" and a1[5] == "fallback" and a1[4] != a2[4] and a1[4].startswith("r1:")


async def test_pg_policy_rows_mapping() -> None:
    conn = FakeConn(
        rows=[
            (
                None,
                "assistant",
                [{"provider": "anthropic", "model": "claude-opus-5-5"}],
                1000,
                {"provider": "selfhosted", "model": "q"},
                True,
                True,
            )
        ]
    )
    pg = PgStore(FakePool(conn))  # type: ignore[arg-type]
    rows = await pg.load_ai_policy_rows(fx.TENANT_A)
    assert rows[0]["task"] == "chat" and rows[0]["degrade_chain"] == [
        {"provider": "selfhosted", "model": "q"}
    ]
    assert conn.calls[0][1] == (fx.TENANT_A,)


async def test_pg_find_by_ref_rejects_non_hex() -> None:
    conn = FakeConn()
    pg = PgStore(FakePool(conn))  # type: ignore[arg-type]
    assert await pg.find_events_by_ref(fx.TENANT_A, "x'; drop table events;--", None) == []
    assert await pg.find_alerts_by_ref(fx.TENANT_A, "%%%%", None) == []
    assert not conn.calls


async def test_pg_principal_site_scope() -> None:
    class Conn(FakeConn):
        async def fetchrow(self, sql: str, *args: Any) -> Any:
            return ("u1", "Name", "ta", "Asia/Kolkata", "+919876500001")

        async def fetch(self, sql: str, *args: Any) -> list[Any]:
            return [("site", "s1", "site_manager", ["event:read"]), ("site", "s2", "viewer", [])]

        async def fetchval(self, sql: str, *args: Any) -> Any:
            return "Asia/Kolkata"

    pg = PgStore(FakePool(Conn()))  # type: ignore[arg-type]
    p = await pg.resolve_user_by_phone(fx.TENANT_A, "+919876500001")
    assert (
        p is not None and p.site_ids == frozenset({"s1", "s2"}) and p.permissions == frozenset({"event:read"})
    )


async def test_A02_budget_warning_published_as_contract_health(
    svc: Services, store: Any, bus: InMemoryBus
) -> None:
    await svc.router.budget.add(fx.TENANT_A, 45_000, 50_000)  # 90% of limit -> ops warning
    msgs = [m for m in bus.on("wm.health.service.ai-brain") if "ai_budget" in m.get("checks", {})]
    assert len(msgs) == 1 and msgs[0]["tenant_id"] == fx.TENANT_A
    jsonschema.validate(msgs[0], load("health.service"))
