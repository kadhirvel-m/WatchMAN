"""Contract v1.1: R1 subjects/durables, R3 assistant ack actions, R4 media fetch + chat additions,
R5 internal bearer on /v1/*, R8 metrics. Payloads are validated against contracts/schemas/*.json."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import httpx
import jsonschema
import pytest
from fastapi.testclient import TestClient

from ai_brain.agent.chat_service import wav_duration_s
from ai_brain.agent.clips import clip_request_subject
from ai_brain.agent.tools import ToolContext, execute_tool
from ai_brain.app import Services, build_services, create_app
from ai_brain.bus.bus import BACKOFF_S, MAX_DELIVER, InMemoryBus, durable_config, stream_for
from ai_brain.config import Settings
from ai_brain.contracts import OutPart
from ai_brain.evals import fixtures as fx
from ai_brain.media.media import HttpMediaFetcher, MediaUnavailable, MemoryStorage
from ai_brain.nlp.timeparse import default_range as _default_range
from ai_brain.observability import Metrics
from ai_brain.repo.memory import InMemoryStore
from ai_brain.router.providers.fake import FakeProvider, RulesProvider
from tests.conftest import ADMIN, INTERNAL

REPO = Path(__file__).resolve().parents[3]
SCHEMAS = REPO / "contracts" / "schemas"


def validate(name: str, payload: dict[str, Any]) -> list[str]:
    schema = json.loads((SCHEMAS / f"{name}.json").read_text())
    cls = jsonschema.validators.validator_for(schema)
    v = cls(schema, format_checker=jsonschema.FormatChecker())
    return [f"{'/'.join(map(str, e.path))}: {e.message}" for e in v.iter_errors(payload)]


@pytest.fixture
def api(settings: Settings) -> Iterator[tuple[TestClient, Services]]:
    svc = build_services(
        settings,
        store=fx.build_store(),
        bus=InMemoryBus(),
        providers={"fake": FakeProvider(), "rules": RulesProvider()},
        metrics=Metrics(),
    )
    with TestClient(create_app(settings, svc)) as client:
        yield client, svc


# ------------------------------------------------------------------------------ R5 / R8 HTTP
@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("post", "/v1/verify"),
        ("post", "/v1/assistant/query"),
        ("get", "/v1/providers"),
        ("get", f"/v1/usage/{fx.TENANT_A}"),
        ("get", "/v1/anything-new"),
    ],
)
def test_R5_every_v1_endpoint_requires_bearer(
    api: tuple[TestClient, Services], method: str, path: str
) -> None:
    client, _ = api
    r = getattr(client, method)(path, **({"json": {}} if method == "post" else {}))
    assert r.status_code == 401
    assert r.headers["www-authenticate"] == "Bearer"
    assert r.headers["content-type"].startswith("application/problem+json")


def test_R5_admin_token_accepted_only_on_admin_paths(api: tuple[TestClient, Services]) -> None:
    client, _ = api
    admin = {"authorization": f"Bearer {ADMIN}"}
    assert client.get("/v1/providers", headers=admin).status_code == 200
    assert client.post("/v1/verify", json={}, headers=admin).status_code == 401
    # internal bearer passes the gate; provider admin itself still needs the admin token
    assert client.get("/v1/providers", headers={"authorization": f"Bearer {INTERNAL}"}).status_code == 401


def test_R5_health_metrics_and_mcp_are_not_behind_the_internal_gate(api: tuple[TestClient, Services]) -> None:
    client, _ = api
    assert client.get("/healthz").status_code == 200
    assert client.get("/metrics").status_code == 200
    # /mcp keeps its own auth: rejected by the MCP layer, not by the /v1 gate
    r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert r.status_code != 404
    assert "internal bearer token required" not in r.text


def test_R8_http_metrics_use_route_templates(api: tuple[TestClient, Services]) -> None:
    client, _ = api
    client.get(f"/v1/usage/{fx.TENANT_A}", headers={"authorization": f"Bearer {ADMIN}"})
    client.post("/v1/verify", json={})
    text = client.get("/metrics").text
    assert 'wm_ai_brain_http_requests_total{method="GET",route="/v1/usage/{tenant_id}",status="200"}' in text
    assert 'wm_ai_brain_http_requests_total{method="POST",route="/v1/verify",status="401"}' in text
    assert "wm_ai_brain_http_request_duration_seconds_bucket" in text
    assert fx.TENANT_A not in [
        line.split('route="')[1].split('"')[0] for line in text.splitlines() if 'route="' in line
    ]


async def test_R8_cost_metric_carries_tenant(svc: Services, store: InMemoryStore, now: Any) -> None:
    await svc.agent.answer(fx.owner_a(store), "how is everything today", now=now)
    samples = {
        tuple(sorted(s.labels.items()))
        for metric in svc.metrics.registry.collect()
        if metric.name == "wm_ai_cost_paise"
        for s in metric.samples
        if s.name == "wm_ai_cost_paise_total"
    }
    assert samples, "no cost samples"
    assert all(dict(lbl).keys() == {"tenant_id", "provider", "task"} for lbl in samples)
    assert any(dict(lbl)["tenant_id"] == fx.TENANT_A for lbl in samples)


# ------------------------------------------------------------------------------ R3 alert.ack
def ctx_for(store: InMemoryStore, principal: Any, now: Any, bus: Any, text: str) -> ToolContext:
    return ToolContext(
        principal=principal,
        store=store,
        now=now,
        default_range=_default_range(now, 24 * 7),
        user_text=text,
        bus=bus,
    )


async def test_R3_assistant_resolve_publishes_ack_with_resolve_action(store: InMemoryStore, now: Any) -> None:
    bus = InMemoryBus()
    ref = fx.ref("a-mask")  # already acknowledged: resolve is still allowed
    ctx = ctx_for(store, fx.owner_a(store), now, bus, f"resolve alert #{ref}")
    r = await execute_tool(ctx, "ack_alert", {"alert_ref": ref, "action": "resolve", "confirm": True})
    assert r.status == "success", r
    acks = bus.on(f"wm.alert.ack.{fx.TENANT_A}")
    assert acks and acks[0]["action"] == "resolve" and acks[0]["via"] == "whatsapp"
    assert not validate("alert.ack", acks[0])
    assert store.acks[-1]["action"] == "resolve"


async def test_R3_resolve_requires_alert_manage(store: InMemoryStore, now: Any) -> None:
    bus = InMemoryBus()
    ref = fx.ref("a-alone")
    viewer = replace(fx.owner_a(store), roles=frozenset({"viewer"}), permissions=frozenset())
    ctx = ctx_for(store, viewer, now, bus, f"resolve alert #{ref}")
    r = await execute_tool(ctx, "ack_alert", {"alert_ref": ref, "action": "resolve", "confirm": True})
    assert r.status == "error" and r.data["code"] == "forbidden"
    assert not bus.on("wm.alert.ack.")


async def test_R3_ack_payload_validates(
    svc: Services, store: InMemoryStore, bus: InMemoryBus, now: Any
) -> None:
    await svc.agent.answer(fx.owner_a(store), f"acknowledge alert #{fx.ref('a-alone')}", now=now)
    acks = bus.on(f"wm.alert.ack.{fx.TENANT_A}")
    assert acks and not validate("alert.ack", acks[0])


# ------------------------------------------------------------------------------ R1 clip request / bus
def test_R1_clip_request_subject_and_stream_mapping() -> None:
    cam = fx.uid("cam-a-c2")
    assert clip_request_subject(fx.TENANT_A, cam.upper()) == f"wm.cmd.clip.request.{fx.TENANT_A}.{cam}"
    with pytest.raises(ValueError):
        clip_request_subject(fx.TENANT_A, "a.b")
    assert stream_for("wm.event.detected.>") == "WM_EVENTS"
    assert stream_for("wm.chat.inbound.>") == "WM_CHAT"
    assert stream_for("wm.cmd.clip.request.t.c") == "WM_CMD"
    assert stream_for("wm.cmd.config.changed.*") == "WM_CTRL"
    assert stream_for("wm.cmd.clip.ready.*") == "WM_CTRL"


@pytest.mark.parametrize(
    ("subject", "durable", "file"),
    [
        ("wm.event.detected.>", "ai-brain-events", "WM_EVENTS__ai-brain-events.json"),
        ("wm.chat.inbound.>", "ai-brain-chat-inbound", "WM_CHAT__ai-brain-chat-inbound.json"),
    ],
)
def test_R1_durable_definitions_match_infra_bootstrap(subject: str, durable: str, file: str) -> None:
    infra = json.loads((REPO / "infra" / "nats" / "consumers" / file).read_text())
    cfg = durable_config(subject, durable)
    assert infra["durable_name"] == cfg.durable_name == durable
    assert infra["filter_subject"] == cfg.filter_subject == subject
    assert infra["max_deliver"] == cfg.max_deliver == MAX_DELIVER
    assert [b // 1_000_000_000 for b in infra["backoff"]] == BACKOFF_S
    assert infra["ack_wait"] // 1_000_000_000 == cfg.ack_wait


async def test_R1_app_binds_bootstrap_durables_and_ctrl_fanout(svc: Services) -> None:
    from ai_brain.app import start_consumers

    calls: list[tuple[str, str, bool]] = []

    class Spy(InMemoryBus):
        async def subscribe(
            self, subject: str, durable: str, handler: Any, *, ephemeral: bool = False
        ) -> None:
            calls.append((subject, durable, ephemeral))

    svc.bus = Spy()
    svc.clips.bus = svc.bus
    await start_consumers(svc)
    assert ("wm.event.detected.>", "ai-brain-events", False) in calls
    assert ("wm.chat.inbound.>", "ai-brain-chat-inbound", False) in calls
    assert ("wm.cmd.config.changed.*", "ai-brain-config", True) in calls
    assert ("wm.cmd.clip.ready.*", "ai-brain-clip-ready", True) in calls


# ------------------------------------------------------------------------------ R4 media / chat
async def test_R4_media_fetch_uses_gateway_internal_endpoint_with_token_and_tenant() -> None:
    seen: dict[str, Any] = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["url"] = str(req.url)
        seen["auth"] = req.headers.get("authorization")
        seen["tenant"] = req.headers.get("x-wm-tenant-id")
        return httpx.Response(200, content=b"OggS" + b"\x00" * 300, headers={"content-type": "audio/ogg"})

    s = Settings(env="test", media_fetch_token="m" * 24, gateway_url="http://gateway:8080/")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        f = HttpMediaFetcher(s.media_url_template, "m" * 24, client)
        data, mime = await f.fetch(fx.TENANT_A, "1234567890", 10_000)
        with pytest.raises(MediaUnavailable):
            await f.fetch(fx.TENANT_A, "../../etc/passwd", 10_000)
    assert seen["url"] == "http://gateway:8080/internal/v1/whatsapp/media/1234567890"
    assert seen["auth"] == "Bearer " + "m" * 24 and seen["tenant"] == fx.TENANT_A
    assert mime == "audio/ogg" and data.startswith(b"OggS")


def test_R4_audio_part_defaults_to_assistant_bucket_and_validates() -> None:
    wav = b"RIFF" + (36 + 32000).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little")
    wav += (1).to_bytes(2, "little") + (1).to_bytes(2, "little") + (16000).to_bytes(4, "little")
    wav += (32000).to_bytes(4, "little") + (2).to_bytes(2, "little") + (16).to_bytes(2, "little")
    wav += b"data" + (32000).to_bytes(4, "little") + b"\x00" * 32000
    assert wav_duration_s(wav) == 1.0
    assert wav_duration_s(b"nope") is None
    p = OutPart(type="audio", storage_key=f"{fx.TENANT_A}/assistant/x.wav", mime="audio/wav", duration_s=1.0)
    assert p.storage_bucket == "assistant"
    assert OutPart(type="video", storage_key="k").storage_bucket == "clips"
    payload = {
        "schema_version": 1,
        "reply_to": None,
        "tenant_id": fx.TENANT_A,
        "phone_e164": fx.OWNER_A_PHONE,
        "parts": [{"type": "text", "text": "hi"}, p.model_dump(exclude_none=True)],
        "locale": "en",
    }
    assert not validate("chat.outbound", payload)


async def test_R4_interactive_reply_and_voice_tts_audio_part(
    svc: Services, bus: InMemoryBus, storage: MemoryStorage, media: Any
) -> None:
    from tests.test_chat_service import inbound, send

    await bus.subscribe("wm.chat.inbound.*", "ai-brain-chat-inbound", svc.chat.handle)
    msg = inbound(type_="interactive", interactive_id=f"ack:{fx.uid('a-alone')}")
    assert not validate("chat.inbound", msg)
    out = await send(bus, msg)
    assert "marked" in out[0]["parts"][0]["text"]
    media.media["v1"] = (b"TEXT:camera status" + b" " * 4000, "audio/ogg")
    voice = inbound(type_="audio", audio_media_id="v1", audio_duration_s=4.0, audio_mime="audio/ogg")
    assert not validate("chat.inbound", voice)
    out = await send(bus, voice)
    audio = [p for p in out[0]["parts"] if p["type"] == "audio"]
    assert audio and audio[0]["storage_bucket"] == "assistant"
    assert audio[0]["storage_key"].startswith(f"{fx.TENANT_A}/assistant/")
    assert any(k.startswith("assistant/") for k in storage.objects)
    assert not validate("chat.outbound", out[0])


async def test_v121_platform_config_changed_invalidates_every_tenant_policy(svc: Services) -> None:
    from ai_brain.app import PLATFORM_TENANT_ID, start_consumers

    calls: list[str | None] = []
    real = svc.policies.invalidate

    def spy(tenant_id: str | None = None) -> None:
        calls.append(tenant_id)
        real(tenant_id)

    svc.policies.invalidate = spy  # type: ignore[method-assign]
    bus = InMemoryBus()
    svc.bus = bus
    svc.clips.bus = bus
    await start_consumers(svc)
    base = {"schema_version": 1, "op": "upsert", "at": "2026-12-04T10:00:00Z"}
    await bus.publish(
        "wm.cmd.config.changed.global",
        {**base, "tenant_id": PLATFORM_TENANT_ID, "scope": "platform", "kind": "models"},
    )
    assert calls == [None]
    tenant = fx.uid("tenant-a")
    await bus.publish(f"wm.cmd.config.changed.{tenant}", {**base, "tenant_id": tenant, "kind": "ai_policy"})
    assert calls == [None, tenant]
    # unrelated platform kinds are ignored, and the nil tenant is never cached as a tenant
    await bus.publish(
        "wm.cmd.config.changed.global",
        {**base, "tenant_id": PLATFORM_TENANT_ID, "scope": "platform", "kind": "camera"},
    )
    assert calls == [None, tenant]
