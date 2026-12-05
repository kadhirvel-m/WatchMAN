"""Rule test-on-clip worker (BL-11) and the service-level command handlers for learned suppression
(BL-05: wm.cmd.suppression, wm.event.feedback)."""

from __future__ import annotations

import asyncio
import base64
import json
from collections.abc import AsyncIterator
from typing import Any

import cv2
import numpy as np
import pytest
import yaml

from tests.helpers import CAM, SITE, TENANT, ist
from tests.unit.test_engine_and_worker import red_person_jpeg
from vision_worker.app import Service
from vision_worker.bus import InMemoryBus
from vision_worker.config import Settings
from vision_worker.intake.mjpeg import JpegFrame
from vision_worker.rule_test import QUEUE_GROUP, REQUEST_SUBJECT, RuleTestRequest, sample_video

JOB = "5f3c1e2a-9b8d-4c7e-a6f5-0e1d2c3b4a59"
FB = "0b6f9d3e-4a43-4c39-9a0f-3d2b8f1d5c11"


class Idle:
    def frames(self) -> AsyncIterator[JpegFrame]:
        async def gen() -> AsyncIterator[JpegFrame]:
            await asyncio.Event().wait()
            yield  # pragma: no cover

        return gen()


class Store:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    async def upload(self, key: str, data: bytes) -> None:
        self.objects[key] = data

    async def download(self, key: str, bucket: str | None = None, max_bytes: int = 0) -> bytes:
        return self.objects[f"{bucket}/{key}" if bucket and f"{bucket}/{key}" in self.objects else key]


def cfg_yaml(rules: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "tenants": [
            {
                "tenant_id": TENANT,
                "version": 1,
                "sites": {
                    SITE: {"id": SITE, "business_hours": {"windows": [{"start": "10:00", "end": "21:00"}]}}
                },
                "cameras": [
                    {
                        "id": CAM,
                        "tenant_id": TENANT,
                        "site_id": SITE,
                        "name": "Front",
                        "zones": [
                            {"id": "floor", "kind": "generic", "polygon": [[0, 0], [1, 0], [1, 1], [0, 1]]}
                        ],
                        "rules": rules,
                    }
                ],
            }
        ]
    }


@pytest.fixture
async def svc(tmp_path):
    cfg = tmp_path / "config.yaml"
    cfg.write_text(yaml.safe_dump(cfg_yaml([{"rule_id": "jewellery.security.after_hours_intrusion"}])))
    settings = Settings(
        env="test",
        config_source="file",
        config_file=cfg,
        inference_backend="fake",
        spool_dir=tmp_path / "spool",
        state_dir=tmp_path / "state",
        event_schema_path=tmp_path / "missing.json",
        metrics_port=0,
        http_host="127.0.0.1",
        batch_timeout_ms=2,
        worker_count=1,
        worker_index=0,
    )
    bus = InMemoryBus()
    store = Store()
    s = Service(settings, bus=bus, snapshots=store, intake_factory=lambda cam, fps: Idle())  # type: ignore[arg-type]
    await s.start()
    yield s, bus, store
    await s.stop()


def published(bus: InMemoryBus, prefix: str) -> list[dict[str, Any]]:
    return [json.loads(d) for s, d, _ in bus.published if s.startswith(prefix)]


async def settle(s: Service) -> None:
    for _ in range(200):
        pending = [t for t in s._bg if t.get_name().startswith("rule-test") and not t.done()]
        if not pending:
            return
        await asyncio.sleep(0.02)


def request(**kw: Any) -> dict[str, Any]:
    frames = [base64.b64encode(red_person_jpeg(True)).decode() for _ in range(12)]
    base = {
        "schema_version": 1,
        "job_id": JOB,
        "tenant_id": TENANT,
        "camera_id": CAM,
        "rule": {"rule_id": "jewellery.security.after_hours_intrusion"},
        "source": {"kind": "frames", "frames": frames, "fps": 2, "start_at": ist(23).isoformat()},
    }
    base.update(kw)
    return base


# ------------------------------------------------------------------ rule test-on-clip
async def test_subscriptions_registered_with_queue_group_and_streams(svc):
    _s, bus, _ = svc
    assert bus.queues[REQUEST_SUBJECT] == QUEUE_GROUP
    assert bus.streams["wm.cmd.suppression.*"] == "WM_CTRL"
    assert bus.streams["wm.event.feedback.*"] == "WM_EVENTS"


async def test_rule_test_frames_job_reports_would_fire_and_timeline(svc):
    s, bus, _ = svc
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(request()).encode())
    await settle(s)
    (res,) = published(bus, f"wm.event.rule_test.result.{TENANT}")
    assert res["status"] == "ok" and res["job_id"] == JOB and res["would_fire"] is True
    assert res["frames_analysed"] == 12 and res["summary"]["fires"] == 1
    assert res["fires"][0]["severity"] == "critical" and res["fires"][0]["objects"][0]["class"] == "person"
    assert res["timeline"][-1]["persons"] == 1 and len(res["timeline"]) == 12  # tracker confirms after 2-3
    # sandbox: nothing reached the live event / clip / escrow subjects
    assert not [
        x
        for x, _, _ in bus.published
        if x.startswith(("wm.event.detected.", "wm.cmd.clip.", "wm.cmd.escrow."))
    ]


async def test_rule_test_draft_zones_and_schedule_override(svc):
    s, bus, _ = svc
    req = request(
        rule={"rule_id": "logistics.safety.unauthorised_zone", "zone_ids": ["vault"]},
        zones=[{"id": "vault", "kind": "restricted", "polygon": [[0.6, 0], [1, 0], [1, 1], [0.6, 1]]}],
    )
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(req).encode())
    await settle(s)
    (res,) = published(bus, f"wm.event.rule_test.result.{TENANT}")
    assert res["status"] == "ok" and res["would_fire"] is False  # the person is outside the draft zone


async def test_rule_test_rejections(svc):
    s, bus, _ = svc
    bad_rule = request(rule={"rule_id": "nope.not.a_rule"})
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(bad_rule).encode())
    await settle(s)
    other_cam = request(
        job_id="6f3c1e2a-9b8d-4c7e-a6f5-0e1d2c3b4a59", camera_id="dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    )
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(other_cam).encode())
    await settle(s)
    invalid = {
        "job_id": "7f3c1e2a-9b8d-4c7e-a6f5-0e1d2c3b4a59",
        "tenant_id": TENANT,
        "source": {"kind": "frames"},
    }
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(invalid).encode())
    await settle(s)
    # cross-tenant: silently ignored
    await bus.deliver(
        "wm.cmd.rule_test.request.22222222-2222-4222-8222-222222222222", json.dumps(request()).encode()
    )
    res = published(bus, "wm.event.rule_test.result.")
    assert [r["status"] for r in res] == ["error", "error", "rejected"]
    assert "unknown rule_id" in res[0]["error"] and "camera not found" in res[1]["error"]


async def test_rule_test_clip_source(svc, tmp_path):
    s, bus, store = svc
    path = tmp_path / "clip.avi"
    vw = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), 10, (320, 240))
    frame = cv2.imdecode(np.frombuffer(red_person_jpeg(True), np.uint8), cv2.IMREAD_COLOR)
    for _ in range(60):
        vw.write(frame)
    vw.release()
    store.objects["clips/t/c/clip.avi"] = path.read_bytes()
    req = request(
        source={"kind": "clip", "storage_key": "t/c/clip.avi", "start_at": ist(23).isoformat()}, fps=2
    )
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(req).encode())
    await settle(s)
    (res,) = published(bus, f"wm.event.rule_test.result.{TENANT}")
    assert res["status"] == "ok" and res["frames_analysed"] == 12 and res["would_fire"] is True


def test_sample_video_handles_garbage_and_request_validation():
    assert sample_video(b"not a video", 2, 10) == []
    with pytest.raises(ValueError):
        RuleTestRequest.model_validate(request(source={"kind": "clip", "storage_key": "../etc/passwd"}))
    with pytest.raises(ValueError):
        RuleTestRequest.model_validate(request(fps=30))


# ------------------------------------------------------------------ learned suppression commands
def _sup(**kw: Any) -> dict[str, Any]:
    base = {
        "id": "sup-9",
        "camera_id": CAM,
        "rule_id": "*",
        "classes": ["person"],
        "region": [0.1, 0.2, 0.4, 0.9],
        "accepted_at": ist(9).isoformat(),
    }
    base.update(kw)
    return base


async def test_suppression_upsert_and_revoke_reach_the_owning_worker(svc):
    s, bus, _ = svc
    w = s.workers[CAM]
    await bus.deliver(
        f"wm.cmd.suppression.{TENANT}", json.dumps({"action": "upsert", "suppression": _sup()}).encode()
    )
    assert [e.id for e in w.extras.suppressor.entries] == ["sup-9"]
    await bus.deliver(
        f"wm.cmd.suppression.{TENANT}",
        json.dumps({"action": "revoke", "camera_id": CAM, "suppression_id": "sup-9"}).encode(),
    )
    assert w.extras.suppressor.entries == []
    # foreign tenant in the payload / unknown camera: ignored
    await bus.deliver(
        f"wm.cmd.suppression.{TENANT}",
        json.dumps({"action": "upsert", "tenant_id": "x", "suppression": _sup()}).encode(),
    )
    await bus.deliver(
        f"wm.cmd.suppression.{TENANT}",
        json.dumps(
            {"action": "upsert", "suppression": _sup(camera_id="dddddddd-dddd-4ddd-8ddd-dddddddddddd")}
        ).encode(),
    )
    assert w.extras.suppressor.entries == []


async def test_propose_from_cmd_downloads_snapshot_for_exemplars(svc):
    _s, bus, store = svc
    store.objects["snap/key.jpg"] = red_person_jpeg(True)
    msg = {
        "action": "propose",
        "feedback_id": FB,
        "camera_id": CAM,
        "rule_id": "jewellery.security.after_hours_intrusion",
        "objects": [{"class": "person", "bbox": [60 / 320, 60 / 240, 50 / 320, 140 / 240]}],
        "snapshot_key": "snap/key.jpg",
        "detected_at": ist(23).isoformat(),
        "actor_id": "u1",
    }
    await bus.deliver(f"wm.cmd.suppression.{TENANT}", json.dumps(msg).encode())
    (p,) = published(bus, f"wm.event.suppression_proposed.{TENANT}")
    assert p["feedback_id"] == FB and p["camera_id"] == CAM and len(p["exemplars"]) == 1
    assert p["embedding_model"] == "hsv-parts-v1@1.0.0" and p["source"] == "cmd"


async def test_feedback_event_becomes_a_proposal_and_safety_feedback_does_not(svc):
    _s, bus, _ = svc
    fb = {
        "schema_version": 1,
        "feedback_id": FB,
        "tenant_id": TENANT,
        "camera_id": CAM,
        "alert_id": "6d0f4f0e-2b9a-4c1d-8f3e-1a2b3c4d5e6f",
        "rule_id": "jewellery.security.after_hours_intrusion",
        "label": "false_alarm",
        "source": "assistant",
        "suppressible": True,
        "class_hint": "mannequin",
        "objects": [{"class": "person", "bbox": [0.2, 0.25, 0.15, 0.6]}],
        "at": ist(23, 30).isoformat(),
    }
    await bus.deliver(f"wm.event.feedback.{TENANT}", json.dumps(fb).encode())
    await bus.deliver(
        f"wm.event.feedback.{TENANT}",
        json.dumps(
            {
                **fb,
                "feedback_id": "1b6f9d3e-4a43-4c39-9a0f-3d2b8f1d5c11",
                "rule_id": "logistics.safety.fire_smoke",
            }
        ).encode(),
    )
    props = published(bus, f"wm.event.suppression_proposed.{TENANT}")
    assert len(props) == 1 and props[0]["reason"] == "mannequin" and props[0]["source"] == "feedback"
    assert props[0]["exemplars"] == []  # no remembered event / snapshot: region + class proposal
