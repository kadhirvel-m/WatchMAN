"""Scheduled intelligence, config validation, bus semantics, eval harness, contracts."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from pydantic import ValidationError

from ai_brain.app import Services, build_providers
from ai_brain.bus.bus import Envelope, InMemoryBus, PermanentError, _match
from ai_brain.config import Settings
from ai_brain.evals import fixtures as fx
from ai_brain.evals.run import load_cases, run
from ai_brain.repo.memory import InMemoryStore
from ai_brain.scheduler.reports import ReportScheduler, ScheduleConfig, find_anomalies


def sched(svc: Services, store: InMemoryStore, bus: InMemoryBus, at: datetime) -> ReportScheduler:
    return ReportScheduler(store, bus, svc.metrics, ScheduleConfig("21:00", "09:00", 1), clock=lambda: at)


async def test_daily_summary_sent_once_per_site_and_locale(
    svc: Services, store: InMemoryStore, bus: InMemoryBus
) -> None:
    at = datetime(2026, 11, 30, 21, 5, tzinfo=fx.IST)
    s = sched(svc, store, bus, at)
    assert await s.tick() == 2
    assert await s.tick() == 0  # claimed -> exactly once (also across replicas via DB unique)
    out = bus.on("wm.chat.outbound.")
    a = next(o for o in out if o["tenant_id"] == fx.TENANT_A)
    b = next(o for o in out if o["tenant_id"] == fx.TENANT_B)
    assert a["locale"] == "ta" and "தினசரி சுருக்கம்" in a["parts"][0]["text"] and a["reply_to"] is None
    assert "T.Nagar Showroom" in a["parts"][0]["text"] and f"#{fx.ref('e-mask')}" in a["parts"][0]["text"]
    assert "daily summary" in b["parts"][0]["text"] and "Madhavaram Yard" in b["parts"][0]["text"]
    assert all(v["status"] == "sent" for v in store.reports.values())
    from tests.test_chat_service import schema

    sch = schema("chat.outbound")
    if sch:
        import jsonschema

        for o in out:
            jsonschema.validate(o, sch)


async def test_no_summary_outside_window(svc: Services, store: InMemoryStore, bus: InMemoryBus) -> None:
    s = sched(svc, store, bus, datetime(2026, 11, 30, 15, 0, tzinfo=fx.IST))
    assert await s.tick() == 0 and not bus.on("wm.chat.outbound.")


async def test_weekly_report_on_configured_weekday(
    svc: Services, store: InMemoryStore, bus: InMemoryBus
) -> None:
    # 1 Dec 2026 is a Tuesday (weekday 1)
    s = sched(svc, store, bus, datetime(2026, 12, 1, 9, 10, tzinfo=fx.IST))
    assert await s.tick() == 2
    texts = [o["parts"][0]["text"] for o in bus.on("wm.chat.outbound.")]
    assert any("வாராந்திர" in t for t in texts) and any("weekly report" in t for t in texts)


def test_anomaly_detection() -> None:
    today = {"r.intrusion": 6, "r.tray": 3, "r.footfall": 50}
    hist = {"r.intrusion": 7, "r.tray": 14, "r.footfall": 350}
    names = [a[0] for a in find_anomalies(today, hist, 7)]
    assert names == ["r.intrusion"]
    assert find_anomalies({"new.rule": 3}, {}, 7)[0][0] == "new.rule"


async def test_daily_summary_includes_anomaly(svc: Services, store: InMemoryStore, bus: InMemoryBus) -> None:
    from dataclasses import replace

    base = next(e for e in store.events if e.id == fx.uid("e-phone"))
    for i in range(4):
        store.events.append(replace(base, id=fx.uid(f"extra-phone-{i}")))
    s = sched(svc, store, bus, datetime(2026, 11, 30, 21, 1, tzinfo=fx.IST))
    await s.tick()
    a = next(o for o in bus.on("wm.chat.outbound.") if o["tenant_id"] == fx.TENANT_A)
    assert "வழக்கத்திற்கு மாறானவை" in a["parts"][0]["text"]


# ------------------------------------------------------------------------------- config
def test_prod_requires_core_settings() -> None:
    with pytest.raises(ValidationError, match="WM_DATABASE_URL"):
        Settings(env="prod")


def test_prod_refuses_fake_provider_and_weak_tokens() -> None:
    full = dict(
        env="prod",
        database_url="postgres://x",
        nats_url="nats://x",
        internal_api_token="a" * 20,
        admin_api_token="b" * 20,
        jwt_secret="c" * 20,
        media_fetch_token="d" * 20,
    )
    with pytest.raises(ValidationError, match="MEDIA_FETCH_TOKEN"):
        Settings(**{k: v for k, v in full.items() if k != "media_fetch_token"})
    with pytest.raises(ValidationError, match="AUTO_CREATE"):
        Settings(**full, nats_auto_create=True)
    with pytest.raises(ValidationError, match="FAKE"):
        Settings(**full, enable_fake_provider=True)
    with pytest.raises(ValidationError, match="16 characters"):
        Settings(**{**full, "internal_api_token": "short"})
    assert Settings(**full).env == "prod"


def test_bad_schedule_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(daily_summary_hhmm="25:99")


def test_providers_registered_only_with_credentials() -> None:
    names = set(build_providers(Settings()))
    assert names == {"rules"}
    names = set(
        build_providers(
            Settings(
                anthropic_api_key="sk",
                openai_api_key="o",
                sarvam_api_key="s",
                selfhosted_base_url="http://vllm:8000/v1",
                aws_access_key_id="a",
                aws_secret_access_key="b",
                azure_openai_endpoint="https://az",
                azure_openai_api_key="k",
                vertex_project="p",
            )
        )
    )
    assert names == {
        "rules",
        "anthropic",
        "openai",
        "sarvam",
        "selfhosted",
        "bedrock",
        "azure-openai",
        "vertex-gemini",
        "anthropic-vertex",
    }


# ------------------------------------------------------------------------------- bus
def test_subject_matching() -> None:
    assert _match("wm.chat.inbound.*", "wm.chat.inbound.t1")
    assert not _match("wm.chat.inbound.*", "wm.chat.inbound.t1.x")
    assert _match("wm.dlq.>", "wm.dlq.wm.chat.inbound.t1")
    assert not _match("wm.event.detected.*", "wm.chat.inbound.t1")


async def test_permanent_error_goes_straight_to_dlq() -> None:
    bus = InMemoryBus()
    calls: list[int] = []

    async def handler(env: Envelope) -> None:
        calls.append(env.attempt)
        raise PermanentError("bad")

    await bus.subscribe("wm.x.*", "d", handler)
    await bus.publish("wm.x.t", {"tenant_id": "t"}, msg_id="m1")
    assert calls == [1]
    dlq = bus.on("wm.dlq.")[0]
    assert dlq["origin_subject"] == "wm.x.t" and dlq["msg_id"] == "m1" and dlq["consumer"] == "d"


async def test_transient_error_retried_then_succeeds() -> None:
    bus = InMemoryBus()
    seen: list[int] = []

    async def handler(env: Envelope) -> None:
        seen.append(env.attempt)
        if env.attempt < 3:
            raise RuntimeError("db down")

    await bus.subscribe("wm.y.*", "d", handler)
    await bus.publish("wm.y.t", {})
    assert seen == [1, 2, 3] and not bus.on("wm.dlq.")


# ------------------------------------------------------------------------------- eval
def test_golden_set_is_large_and_bilingual() -> None:
    cases = load_cases()
    assert len(cases) >= 40
    langs = {c.lang for c in cases}
    assert {"en", "ta", "tanglish"} <= langs
    assert sum(1 for c in cases if c.expect == "refuse") >= 5


async def test_eval_harness_offline_meets_thresholds() -> None:
    report: dict[str, Any] = await run(live=False)
    assert report["passed"], report["failures"]
    assert report["time_range_accuracy"] == 1.0 and report["grounding_rate"] == 1.0
    assert report["refusal_rate"] == 1.0 and report["tool_choice_accuracy"] >= 0.9


def test_uuid7_and_iso() -> None:
    from ai_brain.contracts import iso, uuid7

    u = uuid7()
    assert u[14] == "7"
    assert iso(datetime(2026, 12, 1, 18, 30, 0, 123000, tzinfo=UTC)) == "2026-12-01T18:30:00.123Z"
