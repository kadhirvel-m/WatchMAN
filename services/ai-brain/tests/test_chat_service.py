"""WhatsApp flow: chat.inbound -> agent -> chat.outbound; voice notes (A10); idempotency; contracts."""

from __future__ import annotations

import json
import struct
import uuid
from pathlib import Path
from typing import Any

import jsonschema
import pytest

from ai_brain.app import Services
from ai_brain.bus.bus import InMemoryBus
from ai_brain.contracts import iso
from ai_brain.evals import fixtures as fx
from ai_brain.media.media import MemoryMediaFetcher, MemoryStorage, estimate_duration_s, ogg_duration_s
from ai_brain.repo.memory import InMemoryStore
from ai_brain.router.providers.fake import FakeProvider
from ai_brain.router.types import ErrorKind, ProviderError

SCHEMAS = Path(__file__).resolve().parents[3] / "contracts" / "schemas"


def schema(name: str) -> dict[str, Any] | None:
    p = SCHEMAS / f"{name}.json"
    return json.loads(p.read_text()) if p.exists() else None


def inbound(
    text: str | None = None,
    *,
    tenant: str = fx.TENANT_A,
    phone: str = fx.OWNER_A_PHONE,
    type_: str = "text",
    **kw: Any,
) -> dict[str, Any]:
    d = {
        "schema_version": 1,
        "message_id": str(uuid.uuid4()),
        "tenant_id": tenant,
        "phone_e164": phone,
        "wa_message_id": f"wamid.{uuid.uuid4().hex}",
        "type": type_,
        "text": text,
        "received_at": iso(fx.NOW),  # agent time reference = when the user sent it
    }
    d.update(kw)
    return d


def ogg(seconds: float) -> bytes:
    head = b"OggS" + bytes(22) + b"OpusHead" + bytes([1, 1]) + struct.pack("<H", 312) + bytes(200)
    last = b"OggS" + b"\x00\x04" + struct.pack("<q", int(seconds * 48000) + 312) + bytes(400)
    return head + last


async def send(bus: InMemoryBus, payload: dict[str, Any]) -> list[dict[str, Any]]:
    before = len(bus.on("wm.chat.outbound."))
    await bus.publish(f"wm.chat.inbound.{payload['tenant_id']}", payload, msg_id=payload["message_id"])
    return bus.on("wm.chat.outbound.")[before:]


@pytest.fixture
async def wired(svc: Services, bus: InMemoryBus) -> Services:
    await bus.subscribe("wm.chat.inbound.*", "ai-brain-chat", svc.chat.handle)
    return svc


async def test_text_question_answered_on_outbound_subject(
    wired: Services, bus: InMemoryBus, captioned: None
) -> None:
    out = await send(bus, inbound("who opened the locker this morning?"))
    assert len(out) == 1
    msg = out[0]
    assert msg["tenant_id"] == fx.TENANT_A and msg["phone_e164"] == fx.OWNER_A_PHONE
    assert f"#{fx.ref('e-locker')}" in msg["parts"][0]["text"]
    sch = schema("chat.outbound")
    if sch:
        jsonschema.validate(msg, sch)
    published_subject = [s for s, _, _ in bus.published if s.startswith("wm.chat.outbound.")][-1]
    assert published_subject == f"wm.chat.outbound.{fx.TENANT_A}"


async def test_conversation_memory_and_citations_persisted(
    wired: Services, bus: InMemoryBus, store: InMemoryStore
) -> None:
    await send(bus, inbound("who opened the locker this morning?"))
    await send(bus, inbound("and yesterday evening?"))
    roles = [m["role"] for m in store.messages]
    assert roles == ["user", "assistant", "user", "assistant"]
    assert store.messages[1]["cited_event_ids"] == [fx.uid("e-locker")]


async def test_A06_style_idempotent_on_redelivery(
    wired: Services, bus: InMemoryBus, store: InMemoryStore
) -> None:
    p = inbound("show open alerts")
    first = await send(bus, p)
    again = await send(bus, p)
    assert len(first) == 1 and again == []
    assert sum(1 for m in store.messages if m["role"] == "assistant") == 1


async def test_unregistered_number_gets_one_polite_reply(wired: Services, bus: InMemoryBus) -> None:
    out1 = await send(bus, inbound("hi", phone="+919999900000"))
    out2 = await send(bus, inbound("hello?", phone="+919999900000"))
    assert len(out1) == 1 and "not registered" in out1[0]["parts"][0]["text"] and out2 == []


async def test_A03_phone_of_other_tenant_is_not_a_member(wired: Services, bus: InMemoryBus) -> None:
    out = await send(
        bus, inbound("show locker events today", phone=fx.OWNER_C_PHONE)
    )  # C's owner -> A's subject
    assert "not registered" in out[0]["parts"][0]["text"]


async def test_A03_subject_payload_tenant_mismatch_goes_to_dlq(wired: Services, bus: InMemoryBus) -> None:
    p = inbound("hi")
    await bus.publish(f"wm.chat.inbound.{fx.TENANT_B}", p)
    dlq = bus.on("wm.dlq.wm.chat.inbound.")
    assert dlq and "tenant" in dlq[0]["error"]
    sch = schema("dlq")
    if sch:
        jsonschema.validate(dlq[0], sch)


async def test_invalid_payload_goes_to_dlq(wired: Services, bus: InMemoryBus) -> None:
    await bus.publish(f"wm.chat.inbound.{fx.TENANT_A}", {"tenant_id": fx.TENANT_A, "garbage": True})
    assert bus.on("wm.dlq.wm.chat.inbound.")


async def test_rate_limit_per_user(wired: Services, bus: InMemoryBus) -> None:
    replies = []
    for i in range(wired.settings.user_rate_per_min + 1):
        replies += await send(bus, inbound(f"status {i}"))
    assert "too quickly" in replies[-1]["parts"][0]["text"]


async def test_clip_request_returns_video_part(
    wired: Services, bus: InMemoryBus, stream_gateway: dict[str, Any]
) -> None:
    out = await send(bus, inbound(f"send me the video of #{fx.ref('e-alone')}"))
    parts = out[0]["parts"]
    assert parts[1]["type"] == "video" and parts[1]["storage_key"].startswith(fx.TENANT_A + "/")
    req = stream_gateway["requests"][0]
    assert (
        req["tenant_id"] == fx.TENANT_A
        and req["reason"] == "assistant"
        and req["camera_id"] == fx.uid("cam-a-c2")
    )
    sch = schema("cmd.clip.request")
    if sch:
        jsonschema.validate(req, sch)


async def test_V10_clip_failed_falls_back_gracefully(
    wired: Services, bus: InMemoryBus, stream_gateway: dict[str, Any]
) -> None:
    stream_gateway["status"] = "failed"
    out = await send(bus, inbound(f"send clip #{fx.ref('e-alone')}"))
    assert "not available" in out[0]["parts"][0]["text"]


async def test_clip_late_delivery_after_timeout(
    wired: Services, bus: InMemoryBus, stream_gateway: dict[str, Any]
) -> None:
    wired.clips.timeout_s = 0.01
    stream_gateway["respond"] = False
    out = await send(bus, inbound(f"send clip #{fx.ref('e-alone')}"))
    assert "being prepared" in out[0]["parts"][0]["text"]
    req = stream_gateway["requests"][0]
    await bus.publish(
        f"wm.cmd.clip.ready.{fx.TENANT_A}",
        {
            "schema_version": 1,
            "request_id": req["request_id"],
            "tenant_id": fx.TENANT_A,
            "camera_id": req["camera_id"],
            "status": "ok",
            "storage_key": f"{fx.TENANT_A}/clips/x.mp4",
        },
    )
    late = bus.on("wm.chat.outbound.")[-1]
    assert late["parts"][0]["type"] == "video" and late["phone_e164"] == fx.OWNER_A_PHONE


async def test_clip_ready_from_other_tenant_is_ignored(
    wired: Services, bus: InMemoryBus, stream_gateway: dict[str, Any]
) -> None:
    wired.clips.timeout_s = 0.01
    stream_gateway["respond"] = False
    await send(bus, inbound(f"send clip #{fx.ref('e-alone')}"))
    req = stream_gateway["requests"][0]
    n = len(bus.on("wm.chat.outbound."))
    await bus.publish(
        f"wm.cmd.clip.ready.{fx.TENANT_B}",
        {"request_id": req["request_id"], "tenant_id": fx.TENANT_B, "status": "ok", "storage_key": "x"},
    )
    assert len(bus.on("wm.chat.outbound.")) == n


# ------------------------------------------------------------------------------------------- A10
def test_A10_ogg_duration_parsing() -> None:
    assert abs((ogg_duration_s(ogg(42.0)) or 0) - 42.0) < 0.01
    assert ogg_duration_s(b"not ogg") is None
    assert estimate_duration_s(b"x" * 4000, "audio/mpeg", None) == 2.0
    assert estimate_duration_s(b"", "audio/ogg", 5.0) == 5.0


async def test_A10_voice_note_transcribed_answered_with_tts(
    wired: Services, bus: InMemoryBus, media: MemoryMediaFetcher, storage: MemoryStorage
) -> None:
    media.media["m1"] = (b"TEXT:who opened the locker this morning?" + b" " * 4000, "audio/ogg")
    out = await send(bus, inbound(type_="audio", audio_media_id="m1"))
    parts = out[0]["parts"]
    assert f"#{fx.ref('e-locker')}" in parts[0]["text"]
    assert parts[-1]["type"] == "audio" and parts[-1]["storage_key"].startswith(fx.TENANT_A + "/assistant/")
    assert storage.objects


async def test_A10_voice_note_too_long_by_duration(
    wired: Services, bus: InMemoryBus, media: MemoryMediaFetcher, fake: FakeProvider
) -> None:
    media.media["long"] = (ogg(150.0), "audio/ogg")
    out = await send(bus, inbound(type_="audio", audio_media_id="long"))
    assert "2 minutes" in out[0]["parts"][0]["text"] or "2 நிமிட" in out[0]["parts"][0]["text"]
    assert not fake.calls


async def test_A10_voice_note_too_long_declared_by_gateway(wired: Services, bus: InMemoryBus) -> None:
    out = await send(bus, inbound(type_="audio", audio_media_id="whatever", audio_duration_s=600))
    assert "2" in out[0]["parts"][0]["text"]


async def test_A10_voice_note_too_large_bytes(
    wired: Services, bus: InMemoryBus, media: MemoryMediaFetcher
) -> None:
    media.media["big"] = (b"\x00" * (wired.settings.voice_max_bytes + 1), "audio/ogg")
    out = await send(bus, inbound(type_="audio", audio_media_id="big"))
    assert out and out[0]["parts"][0]["type"] == "text"


async def test_A10_bad_audio_asks_to_resend(
    wired: Services, bus: InMemoryBus, media: MemoryMediaFetcher
) -> None:
    media.media["noise"] = (ogg(4.0), "audio/ogg")  # FakeProvider STT returns "" for non-TEXT audio
    out = await send(bus, inbound(type_="audio", audio_media_id="noise"))
    assert "resend" in out[0]["parts"][0]["text"] or "மீண்டும்" in out[0]["parts"][0]["text"]


async def test_A10_missing_media_and_stt_outage_never_crash(
    wired: Services, bus: InMemoryBus, media: MemoryMediaFetcher, fake: FakeProvider
) -> None:
    out = await send(bus, inbound(type_="audio", audio_media_id="does-not-exist"))
    assert out
    media.media["ok"] = (b"TEXT:status" + b" " * 4000, "audio/ogg")
    fake.fail_with = ProviderError("fake", ErrorKind.RETRYABLE, "down")
    out = await send(bus, inbound(type_="audio", audio_media_id="ok"))
    assert out and out[0]["parts"][0]["type"] == "text"


async def test_image_and_button_messages(wired: Services, bus: InMemoryBus) -> None:
    img = await send(bus, inbound(type_="image"))
    assert "photos" in img[0]["parts"][0]["text"] or "புகைப்பட" in img[0]["parts"][0]["text"]
    btn = await send(bus, inbound(type_="button", button_payload=f"ack:{fx.uid('a-alone')}"))
    assert "marked" in btn[0]["parts"][0]["text"]


async def test_sos_keyword_gets_safety_reply(wired: Services, bus: InMemoryBus) -> None:
    out = await send(bus, inbound("உதவி"))
    assert "112" in out[0]["parts"][0]["text"]
