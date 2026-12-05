"""BL-04 WhatsApp controls + BL-05 feedback: parser, permissions, confirmations, safety, gateway client."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import jsonschema
import pytest

from ai_brain.app import Services, build_services
from ai_brain.bus.bus import InMemoryBus
from ai_brain.config import Settings
from ai_brain.controls.feedback import build_feedback, class_hint
from ai_brain.controls.gateway import ActionRequest, ActionResult, GatewayActionClient, MemoryActionClient
from ai_brain.controls.parser import parse_button, parse_control
from ai_brain.controls.safety import never_suppressible, protected
from ai_brain.evals import fixtures as fx
from ai_brain.media.media import MemoryMediaFetcher, MemoryStorage
from ai_brain.observability import Metrics
from ai_brain.repo.features import InMemoryFeatureStore
from ai_brain.repo.memory import InMemoryStore
from ai_brain.router.providers.fake import FakeProvider, RulesProvider
from tests.test_chat_service import inbound, send

ADD = Path(__file__).resolve().parents[3] / "contracts" / "additions" / "schemas" / "ai-brain"
NOW_LOCAL = datetime(2026, 12, 1, 10, 30, tzinfo=ZoneInfo("Asia/Kolkata"))
ALONE = fx.uid("a-alone")
INTRUSION = fx.uid("a-intrusion")


@pytest.fixture
def actions() -> MemoryActionClient:
    return MemoryActionClient()


@pytest.fixture
def features() -> InMemoryFeatureStore:
    return InMemoryFeatureStore()


@pytest.fixture
async def ctl(
    settings: Settings,
    store: InMemoryStore,
    bus: InMemoryBus,
    fake: FakeProvider,
    actions: MemoryActionClient,
    features: InMemoryFeatureStore,
) -> Services:
    s = build_services(
        settings,
        store=store,
        bus=bus,
        providers={"fake": fake, "rules": RulesProvider()},
        metrics=Metrics(),
        media=MemoryMediaFetcher(),
        storage=MemoryStorage(),
        features=features,
        actions=actions,
    )
    await bus.subscribe("wm.chat.inbound.*", "ai-brain-chat", s.chat.handle)
    return s


def load_schema(path: Path) -> dict[str, Any] | None:
    return json.loads(path.read_text()) if path.exists() else None


ROOT_SCHEMAS = Path(__file__).resolve().parents[3] / "contracts" / "schemas"


def text(out: list[dict[str, Any]]) -> str:
    return out[0]["parts"][0]["text"]


# --------------------------------------------------------------------------- parser
@pytest.mark.parametrize(
    ("msg", "kind"),
    [
        ("arm T.Nagar", "arm"),
        ("alarm podu", "arm"),
        ("அலாரம் போடு", "arm"),
        ("அலாரம் ஆன்", "arm"),
        ("டிஸ்ஆர்ம்", "disarm"),
        ("அலாரம் ஆஃப்", "disarm"),
        ("alarm off pannu", "disarm"),
        ("enna nilaimai", "status"),
        ("என்ன நிலைமை", "status"),
        ("disarm mylapore for 2 hours", "disarm"),
        ("shop open till 10 pm today", "extend_hours"),
        ("கடை இரவு 10 மணி வரை திறந்திருக்கும்", "extend_hours"),
        ("holiday tomorrow for diwali", "holiday"),
        ("நாளை விடுமுறை", "holiday"),
        ("snooze counter 1 for 1 hour", "snooze_camera"),
        ("camera 2 ah 30 nimisham snooze pannu", "snooze_camera"),
        ("snooze phone alerts for today", "snooze_rule"),
        ("mute alerts for 1 hour", "mute_site"),
        ("unmute", "unmute_site"),
        ("status", "status"),
        ("siren", "talkdown"),
        ("yes", "confirm_yes"),
        ("வேண்டாம்", "confirm_no"),
    ],
)
def test_parse_control_kinds(msg: str, kind: str) -> None:
    intent = parse_control(msg, NOW_LOCAL)
    assert intent is not None and intent.kind == kind


@pytest.mark.parametrize(
    "msg",
    ["what happened yesterday?", "how many customers today", "யார் வந்தார்கள்?", "", "who will harm the shop?"],
)
def test_questions_are_not_commands(msg: str) -> None:
    assert parse_control(msg, NOW_LOCAL) is None


def test_parse_slots() -> None:
    i = parse_control("camera 2 ah 30 nimisham snooze pannu", NOW_LOCAL)
    assert i is not None and i.camera_hint == "2" and i.duration_min == 30
    i = parse_control("shop open till 10 pm today", NOW_LOCAL)
    assert i is not None and i.close_at is not None and i.close_at.hour == 22
    i = parse_control("holiday 8 Dec to 10 Dec", NOW_LOCAL)
    assert i is not None and [d.day for d in i.dates] == [8, 9, 10]
    i = parse_control("snooze camera 3", NOW_LOCAL)
    assert i is not None and "duration" in i.missing


def test_parse_button_grammar() -> None:
    assert parse_button(f"SNZ30:{ALONE}") == parse_button(f"SNZ30:{ALONE.upper()}")
    b = parse_button(f"SNZ2H:{ALONE}")
    assert b is not None and b.kind == "snooze_camera" and b.minutes == 120
    assert parse_button("CONFIRM:abcdEFGH1234") is not None
    assert parse_button("SNZ30:not-a-uuid") is None
    assert parse_button(f"DROP TABLE:{ALONE}") is None


def test_safety_classification() -> None:
    assert never_suppressible("logistics.safety.fire_smoke")
    assert never_suppressible("platform.emergency.panic")
    assert not never_suppressible("jewellery.staff.phone_use_at_counter")
    assert protected("jewellery.security.after_hours_intrusion")
    assert not protected("jewellery.counter.customer_alone_with_tray")


# --------------------------------------------------------------------------- buttons
async def test_snooze_button_one_tap_also_acks(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    out = await send(bus, inbound(type_="button", button_payload=f"SNZ30:{ALONE}"))
    assert "🔕" in text(out)
    req = actions.requests[-1]
    assert req.kind == "snooze.create" and req.confirmed and req.tenant_id == fx.TENANT_A
    assert req.params["scope"] == "camera" and req.params["exempt_safety"] is True
    acks = bus.on("wm.alert.ack.")
    assert acks and acks[-1]["alert_id"] == ALONE and acks[-1]["action"] == "ack"


async def test_snooze_day_needs_confirmation(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient, features: InMemoryFeatureStore
) -> None:
    out = await send(bus, inbound(type_="button", button_payload=f"SNZDAY:{ALONE}"))
    assert out[0]["kind"] == "confirmation" and len(out[0]["buttons"]) == 2
    assert not actions.requests
    confirm = out[0]["buttons"][0]["id"]
    assert confirm.startswith("CONFIRM:")
    done = await send(bus, inbound(type_="button", button_payload=confirm))
    assert "🔕" in text(done)
    assert actions.requests[-1].kind == "snooze.create" and actions.requests[-1].confirmed
    # a token can be used once
    again = await send(bus, inbound(type_="button", button_payload=confirm))
    assert len(actions.requests) == 1 and again


async def test_cancel_and_typed_yes_without_pending_go_to_agent(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    out = await send(bus, inbound(type_="button", button_payload=f"SNZDAY:{ALONE}"))
    cancel = out[0]["buttons"][1]["id"]
    res = await send(bus, inbound(type_="button", button_payload=cancel))
    assert "ரத்து" in text(res) or "cancel" in text(res).lower()
    assert not actions.requests
    # "yes" with nothing pending is an ordinary chat message (agent answers, no action)
    await send(bus, inbound("yes"))
    assert not actions.requests


async def test_never_snooze_fire(ctl: Services, bus: InMemoryBus, actions: MemoryActionClient) -> None:
    out = await send(
        bus,
        inbound(
            type_="button",
            button_payload=f"SNZ30:{fx.uid('a-fire')}",
            tenant=fx.TENANT_B,
            phone=fx.OWNER_B_PHONE,
        ),
    )
    assert "never" in text(out).lower()
    assert not actions.requests


async def test_protected_rule_needs_manage(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    # the technician has no alert:ack / alert:manage
    out = await send(bus, inbound(type_="button", button_payload=f"SNZ30:{INTRUSION}", phone=fx.TECH_A_PHONE))
    assert "not allowed" in text(out) or "protected" in text(out)
    assert not actions.requests


async def test_A03_button_for_other_tenant_alert(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    out = await send(bus, inbound(type_="button", button_payload=f"SNZ30:{fx.uid('a-fire')}"))
    assert "couldn't find" in text(out) or "கிடைக்கவில்லை" in text(out)
    assert not actions.requests


async def test_talkdown_one_tap(ctl: Services, bus: InMemoryBus, actions: MemoryActionClient) -> None:
    out = await send(bus, inbound(type_="button", button_payload=f"TALK:{ALONE}"))
    req = actions.requests[-1]
    assert req.kind == "deterrence.trigger" and req.confirmed and req.alert_id == ALONE
    assert "112" in text(out)


async def test_call_button_lists_contacts_and_112(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    actions.responses["contacts.list"] = ActionResult(
        "applied", {"contacts": [{"name": "Ramesh", "phone_e164": "+919800000001", "role": "owner"}]}
    )
    out = await send(bus, inbound(type_="button", button_payload=f"CALL:{ALONE}"))
    assert "+919800000001" in text(out) and "112" in text(out)


# --------------------------------------------------------------------------- typed commands
async def test_arm_applies_without_confirmation(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    out = await send(bus, inbound("arm T.Nagar"))
    assert actions.requests[-1].kind == "site.arm" and actions.requests[-1].site_id == fx.SITE_A1
    assert "🛡️" in text(out)


async def test_disarm_confirm_by_typed_yes(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    out = await send(bus, inbound("disarm mylapore for 2 hours"))
    assert out[0]["kind"] == "confirmation" and not actions.requests
    done = await send(bus, inbound("ஆமா"))
    req = actions.requests[-1]
    assert req.kind == "site.disarm" and req.site_id == fx.SITE_A2 and req.confirmed and "until" in req.params
    assert "🔓" in text(done)


async def test_multi_site_owner_must_name_site(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    out = await send(bus, inbound("arm"))
    assert "site" in text(out).lower() or "தளம்" in text(out)
    assert not actions.requests


async def test_site_manager_scope(ctl: Services, bus: InMemoryBus, actions: MemoryActionClient) -> None:
    # manager of Mylapore only: "arm" resolves to the only permitted site; T.Nagar is not visible
    await send(bus, inbound("arm", phone=fx.MANAGER_A2_PHONE))
    assert actions.requests[-1].site_id == fx.SITE_A2


async def test_viewer_cannot_change_schedule(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    out = await send(bus, inbound("holiday tomorrow T.Nagar", phone=fx.TECH_A_PHONE))
    assert "not allowed" in text(out)
    assert not actions.requests


async def test_extend_hours_and_holiday_payloads(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    await send(bus, inbound("T.Nagar shop open till 10 pm today"))
    await send(bus, inbound("yes"))
    req = actions.requests[-1]
    assert req.kind == "schedule.extend_hours" and req.params["close_at"] == "22:00"
    await send(bus, inbound("Mylapore holiday tomorrow for diwali"))
    await send(bus, inbound("ok"))
    req = actions.requests[-1]
    assert req.kind == "schedule.holiday" and req.params["dates"] == ["2026-12-02"]


async def test_mute_site_sends_r2_emergency(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    await send(bus, inbound("mute T.Nagar alerts for 1 hour"))
    await send(bus, inbound("yes"))
    req = actions.requests[-1]
    assert req.kind == "emergency" and req.emergency is not None
    em = req.emergency
    assert em["action"] == "mute" and em["scope"] == {
        "type": "site",
        "tenant_id": fx.TENANT_A,
        "site_id": fx.SITE_A1,
    }
    assert em["exempt_safety"] is True and "until" in em
    schema = load_schema(ROOT_SCHEMAS / "cmd.emergency.json")
    assert schema is not None
    jsonschema.validate(em, schema)


async def test_snooze_rule_typed(ctl: Services, bus: InMemoryBus, actions: MemoryActionClient) -> None:
    await send(bus, inbound("snooze phone alerts T.Nagar for today"))
    await send(bus, inbound("yes"))
    req = actions.requests[-1]
    assert req.kind == "snooze.create" and req.rule_id == "jewellery.staff.phone_use_at_counter"
    out = await send(bus, inbound("snooze fire alerts for 1 hour"))
    assert "never" in text(out).lower() or "முடியாது" in text(out)


async def test_gateway_unavailable_reply(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    actions.responses["site.arm"] = ActionResult("unavailable", error_code="not_implemented")
    out = await send(bus, inbound("arm T.Nagar"))
    assert "app" in text(out).lower() or "செயலி" in text(out)


async def test_status_combines_overview_and_gateway(
    ctl: Services, bus: InMemoryBus, actions: MemoryActionClient
) -> None:
    actions.responses["site.status"] = ActionResult(
        "applied", {"armed": True, "snoozes": [{"label": "Counter 1"}]}
    )
    out = await send(bus, inbound("status"))
    assert "Counter 1" in text(out)


async def test_outbound_with_buttons_matches_schema(ctl: Services, bus: InMemoryBus) -> None:
    out = await send(bus, inbound(type_="button", button_payload=f"SNZDAY:{ALONE}"))
    schema = load_schema(ROOT_SCHEMAS / "chat.outbound.json")
    add = load_schema(ADD / "chat.outbound.additions.json")
    assert schema is not None and add is not None
    jsonschema.validate(out[0], schema)
    jsonschema.validate(out[0], add)


# --------------------------------------------------------------------------- feedback (BL-05)
async def test_false_alarm_button_publishes_enriched_feedback(ctl: Services, bus: InMemoryBus) -> None:
    await send(bus, inbound(type_="button", button_payload=f"false_alarm:{ALONE}"))
    fb = bus.on("wm.event.feedback.")
    assert fb and fb[-1]["label"] == "false_alarm" and fb[-1]["alert_id"] == ALONE
    assert fb[-1]["tenant_id"] == fx.TENANT_A and fb[-1]["source"] == "assistant"
    schema = load_schema(ADD / "event.feedback.json")
    assert schema is not None
    jsonschema.validate(fb[-1], schema)


def test_feedback_class_hint_and_safety(store: InMemoryStore) -> None:
    assert class_hint("it was just the mannequin") == "mannequin"
    assert class_hint("பொம்மை தான்") == "mannequin"
    assert class_hint("our staff only") == "known_staff"
    fire = next(a for a in store.alerts if a.id == fx.uid("a-fire"))
    fb = build_feedback(fire, None, "false_alarm", "u", "smoke from cooking")
    assert fb.suppressible is False
    alone = next(a for a in store.alerts if a.id == ALONE)
    fb1 = build_feedback(alone, None, "false_alarm", "u", "poster")
    fb2 = build_feedback(alone, None, "false_alarm", "u", "poster")
    assert fb1.feedback_id == fb2.feedback_id and fb1.class_hint == "poster" and fb1.suppressible


# --------------------------------------------------------------------------- gateway client
async def test_gateway_client_status_mapping() -> None:
    seen: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        kind = json.loads(req.content)["kind"]
        return {
            "site.arm": httpx.Response(200, json={"action_id": "x", "status": "applied", "audit_id": "a1"}),
            "site.disarm": httpx.Response(403, json={"error": {"code": "forbidden", "message": "no"}}),
            "snooze.create": httpx.Response(501, json={"title": "Not implemented"}),
            "emergency": httpx.Response(502),
        }[kind]

    c = GatewayActionClient(
        "http://gw", "tok-0123456789abcdef", httpx.AsyncClient(transport=httpx.MockTransport(handler))
    )
    r = await c.execute(ActionRequest(fx.TENANT_A, "u", "site.arm", "t"))
    assert r.ok and r.audit_id == "a1"
    assert seen[0].headers["authorization"] == "Bearer tok-0123456789abcdef"
    assert seen[0].headers["x-wm-tenant-id"] == fx.TENANT_A and seen[0].headers["idempotency-key"]
    assert seen[0].url.path == "/internal/v1/actions"
    assert (await c.execute(ActionRequest(fx.TENANT_A, "u", "site.disarm", "t"))).status == "rejected"
    assert (await c.execute(ActionRequest(fx.TENANT_A, "u", "snooze.create", "t"))).status == "unavailable"
    assert (await c.execute(ActionRequest(fx.TENANT_A, "u", "emergency", "t"))).status == "unavailable"
    await c.aclose()


async def test_gateway_action_payload_schema() -> None:
    schema = load_schema(ADD / "gateway.action.request.json")
    assert schema is not None
    body = ActionRequest(
        fx.TENANT_A, fx.uid("user-owner-a"), "site.arm", "chat", site_id=fx.SITE_A1
    ).payload()
    jsonschema.validate(body, schema)
