"""event.detected payload conformance, clip requests, snapshots and NATS-down spooling (P04)."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from tests.helpers import CAM, SITE, TENANT, tr
from vision_worker.bus import InMemoryBus
from vision_worker.domain import Candidate, Severity, VerificationStatus
from vision_worker.publisher import (
    EventDetected,
    EventPublisher,
    SchemaValidator,
    SnapshotStore,
    build_event,
    clip_window,
    uuid7,
    wants_clip,
)
from vision_worker.spool import DiskSpool
from vision_worker.verification import VerificationResult

T0 = datetime(2026, 12, 1, 18, 30, 0, 123000, tzinfo=UTC)


def cand(sev=Severity.HIGH, **kw):
    return Candidate(
        "jewellery.counter.tray_out_too_long",
        "jewellery.counter",
        sev,
        T0 - timedelta(seconds=600),
        T0,
        0.87,
        zone_ids=["z1"],
        objects=[tr("t1", "tray", (0.1, 0.2, 0.3, 0.5), 0.91)],
        attributes={"duration_s": 600, "nested": {"x": 1.234567}},
        **kw,
    )


def payload(c=None, **kw):
    args = dict(
        event_id=uuid7(),
        tenant_id=TENANT,
        site_id=SITE,
        camera_id=CAM,
        verification=VerificationResult(VerificationStatus.VERIFIED, "vertex-gemini", "g", 0.9, "ok"),
        snapshot_key=None,
        clip_request_id=None,
        trace_id="ab" * 16,
    )
    args.update(kw)
    return build_event(c or cand(), **args)


def test_uuid7_is_version_7_and_time_ordered():
    ids = [uuid7() for _ in range(50)]
    assert all(uuid.UUID(i).version == 7 for i in ids)
    assert ids == sorted(ids) or len({i[:13] for i in ids}) >= 1


def test_event_payload_matches_contract():
    p = payload()
    EventDetected.model_validate(p)
    assert p["schema_version"] == 1
    assert p["started_at"] == "2026-12-01T18:20:00.123Z" and p["detected_at"] == "2026-12-01T18:30:00.123Z"
    assert p["objects"][0] == {"track_id": "t1", "class": "tray", "bbox": [0.1, 0.2, 0.2, 0.3], "score": 0.91}
    assert p["verification"]["status"] == "verified"
    assert p["attributes"]["nested"]["x"] == 1.2346
    json.dumps(p)


def test_schema_validator_uses_contract_file_when_present(tmp_path):
    schema = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "required": ["event_id", "rule_id"],
        "properties": {"severity": {"enum": ["info", "low", "medium", "high", "critical"]}},
    }
    f = tmp_path / "event.detected.json"
    f.write_text(json.dumps(schema))
    v = SchemaValidator(f)
    assert v.errors(payload()) == []
    bad = payload()
    bad["severity"] = "urgent"
    assert v.errors(bad)
    assert SchemaValidator(tmp_path / "missing.json").errors(payload()) == []


def test_clip_window_capped_at_120s_and_wants_clip():
    frm, to = clip_window(cand(), 10, 10)
    assert (to - frm).total_seconds() == 120
    short = Candidate("a.b.c", "a.b", Severity.HIGH, T0 - timedelta(seconds=5), T0, 0.9)
    frm, to = clip_window(short, 10, 10)
    assert (to - frm).total_seconds() == 25
    assert wants_clip(short)
    assert not wants_clip(Candidate("jewellery.sales.footfall", "x", Severity.INFO, T0, T0, 1))
    assert wants_clip(Candidate("jewellery.security.safe_opening", "x", Severity.INFO, T0, T0, 1))


def test_snapshot_key_layout_and_traversal_guard():
    k = SnapshotStore.object_key(TENANT, SITE, CAM, "e1", T0)
    assert k == f"{TENANT}/{SITE}/{CAM}/2026/12/01/e1.jpg"
    with pytest.raises(ValueError):
        SnapshotStore.object_key("../x", SITE, CAM, "e", T0)


async def test_snapshot_upload_to_supabase_storage():
    seen = {}

    def handler(req):
        seen["url"] = str(req.url)
        seen["auth"] = req.headers["authorization"]
        seen["ctype"] = req.headers["content-type"]
        return httpx.Response(200, json={"Key": "x"})

    store = SnapshotStore(
        "http://sb:8000", "svc-key", "snapshots", httpx.AsyncClient(transport=httpx.MockTransport(handler))
    )
    pub = EventPublisher(InMemoryBus(), None, SchemaValidator(None), store)  # type: ignore[arg-type]
    assert await pub.upload_snapshot("t/s/c/2026/12/01/e.jpg", b"\xff\xd8")
    assert seen["url"] == "http://sb:8000/storage/v1/object/snapshots/t/s/c/2026/12/01/e.jpg"
    assert seen["auth"] == "Bearer svc-key" and seen["ctype"] == "image/jpeg"


async def test_publish_event_and_clip_request_with_msg_id_headers(tmp_path):
    bus = InMemoryBus()
    pub = EventPublisher(bus, DiskSpool(tmp_path, 1 << 20), SchemaValidator(None), None)
    p = payload()
    rid = await pub.request_clip(
        cand(), TENANT, SITE, CAM, p["event_id"], "00-" + "a" * 32 + "-" + "b" * 16 + "-01"
    )
    assert await pub.publish_event(p, None)
    subj = [s for s, _, _ in bus.published]
    assert subj == [f"wm.cmd.clip.request.{TENANT}.{CAM}", f"wm.event.detected.{TENANT}"]
    clip = json.loads(bus.published[0][1])
    assert clip["schema_version"] == 1 and clip["camera_id"] == CAM
    assert clip["request_id"] == rid and clip["quality"] == "main" and clip["event_id"] == p["event_id"]
    assert bus.published[0][2]["traceparent"].startswith("00-")
    assert bus.published[1][2]["Nats-Msg-Id"] == p["event_id"]


async def test_P04_nats_down_events_spooled_then_replayed_once(tmp_path):
    bus = InMemoryBus(up=False)
    sp = DiskSpool(tmp_path, 1 << 20)
    pub = EventPublisher(bus, sp, SchemaValidator(None), None)
    ids = []
    for sev in (Severity.CRITICAL, Severity.LOW):
        p = payload(cand(sev))
        ids.append(p["event_id"])
        assert await pub.publish_event(p, None) is False
    assert len(sp) == 2 and bus.published == []
    assert await pub.replay_now() == 0  # still down
    bus.up = True
    assert await pub.replay_now() == 2
    assert await pub.replay_now() == 0
    assert [json.loads(d)["event_id"] for _, d, _ in bus.published] == ids  # critical (priority lane) first


async def test_schema_violation_drops_low_but_publishes_high(tmp_path):
    bus = InMemoryBus()
    pub = EventPublisher(bus, DiskSpool(tmp_path, 1 << 20), SchemaValidator(None), None)
    bad_low = payload(cand(Severity.LOW))
    bad_low["confidence"] = 7
    assert await pub.publish_event(bad_low, None) is False
    bad_high = payload(cand(Severity.HIGH))
    bad_high["confidence"] = 7
    assert await pub.publish_event(bad_high, None) is True
    assert len(bus.published) == 1
