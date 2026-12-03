"""Rule engine crash isolation and the per-camera pipeline (fake detector, in-memory bus)."""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta

import cv2
import numpy as np
import pytest

from tests.helpers import CAM, SITE, TENANT, ctx, ist, obs, tr, z
from vision_worker.bus import InMemoryBus
from vision_worker.camera_worker import CameraWorker, DoorStateModel, WorkerDeps
from vision_worker.config_store import validate_tenant
from vision_worker.domain import Severity, VerificationStatus
from vision_worker.emergency import EmergencyState
from vision_worker.geometry import ZoneKind
from vision_worker.intake.mjpeg import JpegFrame
from vision_worker.model_hub import FakeModels, ModelHub
from vision_worker.models.faces import StaffGallery
from vision_worker.publisher import EventPublisher, SchemaValidator
from vision_worker.rules.base import RULES, Rule
from vision_worker.rules.engine import CameraRuleEngine, build_rules
from vision_worker.scheduler import BatchScheduler
from vision_worker.spool import DiskSpool
from vision_worker.suppression import SuppressionConfig
from vision_worker.verification import VerificationResult, VerifierUnavailable


class Boom(Rule):
    rule_id = "test.boom.rule"
    pack = "test.boom"

    def step(self, o, c):
        raise ZeroDivisionError("bug")


def test_engine_isolates_a_crashing_rule_and_adds_platform_tamper():
    RULES[Boom.rule_id] = Boom
    try:
        from vision_worker.rules.base import RuleConfig

        c = ctx(z("floor", ZoneKind.GENERIC))
        errors = []
        eng = CameraRuleEngine(
            c,
            [
                RuleConfig(rule_id=Boom.rule_id),
                RuleConfig(rule_id="jewellery.security.after_hours_intrusion"),
            ],
            SuppressionConfig(),
            on_rule_error=lambda rid, e: errors.append(rid),
        )
        assert "platform.health.camera_tamper" in [r.rule_id for r in eng.rules]
        passed = []
        for i in range(10):
            passed += eng.evaluate(
                obs(ist(23) + timedelta(seconds=i), tr("p", "person", (0.1, 0.2, 0.2, 0.6)))
            ).passed
        assert [p.rule_id for p in passed] == ["jewellery.security.after_hours_intrusion"]
        assert errors and set(errors) == {Boom.rule_id}
    finally:
        RULES.pop(Boom.rule_id)


def test_build_rules_can_disable_platform_default():
    from vision_worker.rules.base import RuleConfig

    rules = build_rules(ctx(), [RuleConfig(rule_id="platform.health.camera_tamper", enabled=False)])
    assert [r.rule_id for r in rules] == ["platform.health.image_quality"]
    rules = build_rules(
        ctx(),
        [
            RuleConfig(rule_id="platform.health.camera_tamper", enabled=False),
            RuleConfig(rule_id="platform.health.image_quality", enabled=False),
        ],
    )
    assert rules == []


def test_door_state_model_learns_closed_and_detects_open():
    door = z("d", ZoneKind.SAFE_DOOR, ((0.5, 0.2), (0.9, 0.2), (0.9, 0.8), (0.5, 0.8)))
    m = DoorStateModel(door)
    closed = np.full((200, 200, 3), 60, np.uint8)
    cv2.rectangle(closed, (110, 50), (170, 150), (200, 200, 200), -1)
    opened = closed.copy()
    cv2.rectangle(opened, (110, 50), (170, 150), (10, 10, 10), -1)
    assert m.update(closed, people_near=False) == "closed"
    assert m.update(closed, people_near=True) == "closed"
    assert m.update(opened, people_near=True) == "open"
    for _ in range(50):  # long-open door while people around never becomes the reference
        m.update(opened, people_near=True)
    assert m.update(opened, people_near=False) == "open"


# ------------------------------------------------------------------ pipeline
def red_person_jpeg(present=True):
    img = np.full((240, 320, 3), 70, np.uint8)
    rng = np.random.default_rng(0)
    for _ in range(25):
        x, y = (int(v) for v in rng.integers(0, 300, 2))
        cv2.rectangle(img, (x, y % 220), (x + 20, y % 220 + 15), (140, 120, 100), -1)
    if present:
        cv2.rectangle(img, (60, 60), (110, 200), (0, 0, 230), -1)
    return cv2.imencode(".jpg", img)[1].tobytes()


def tenant_cfg(rules=None, zones=None):
    return validate_tenant(
        {
            "tenant_id": TENANT,
            "sites": {
                SITE: {"id": SITE, "business_hours": {"windows": [{"start": "10:00", "end": "21:00"}]}}
            },
            "cameras": [
                {
                    "id": CAM,
                    "tenant_id": TENANT,
                    "site_id": SITE,
                    "name": "Front",
                    "zones": zones
                    or [{"id": "floor", "kind": "generic", "polygon": [[0, 0], [1, 0], [1, 1], [0, 1]]}],
                    "rules": rules or [{"rule_id": "jewellery.security.after_hours_intrusion"}],
                }
            ],
        }
    )


class StubVerifier:
    def __init__(self, status=None):
        self.status = status
        self.calls = 0

    async def verify(self, event, frames, policy):
        self.calls += 1
        assert 1 <= len(frames) <= 8
        if self.status is None:
            raise VerifierUnavailable("down")
        return VerificationResult(self.status, "vertex-gemini", "m", 0.95, "ok")


def make_worker(tmp_path, verifier, tenant=None, emergency=None):
    bus = InMemoryBus()
    sched = BatchScheduler(ModelHub(None, fakes=FakeModels()).detector_for, max_batch=4, batch_timeout_ms=1)
    deps = WorkerDeps(
        scheduler=sched,
        hub=ModelHub(None, fakes=FakeModels()),
        publisher=EventPublisher(bus, DiskSpool(tmp_path, 1 << 20), SchemaValidator(None), None),
        verifier=verifier,
        emergency=emergency or EmergencyState(),
        gallery=StaffGallery(),
        suppression=SuppressionConfig(),
        verify_min_severity=Severity.MEDIUM,
        publish_rejected=True,
        tamper_interval_s=1.0,
    )
    t = tenant or tenant_cfg()
    w = CameraWorker(t.cameras[0], t, deps)
    sched.register(CAM, fps=5)
    sched.start()
    return w, bus, sched


async def feed(w, start, seconds, present=lambda t: True, fps=2):
    out = []
    for i in range(int(seconds * fps)):
        t = i / fps
        w.deps.scheduler._cams[CAM].next_due = 0
        out += await w.process(JpegFrame(red_person_jpeg(present(t)), start + timedelta(seconds=t), 0.0))
    await asyncio.gather(*list(w._inflight))
    return out


async def test_pipeline_night_intrusion_published_with_clip_and_verified(tmp_path):
    v = StubVerifier(VerificationStatus.VERIFIED)
    w, bus, sched = make_worker(tmp_path, v)
    cands = await feed(w, ist(23), 8)
    assert [c.rule_id for c in cands] == ["jewellery.security.after_hours_intrusion"]
    subjects = bus.subjects()
    assert f"wm.cmd.clip.request.{TENANT}.{CAM}" in subjects and f"wm.event.detected.{TENANT}" in subjects
    ev = json.loads(next(d for s, d, _ in bus.published if s.startswith("wm.event")))
    assert ev["verification"]["status"] == "verified" and ev["severity"] == "critical"
    assert ev["clip_request_id"] and ev["objects"][0]["class"] == "person"
    assert v.calls == 1
    await sched.stop()


async def test_A01_pipeline_verifier_down_critical_still_published_unverified(tmp_path):
    w, bus, sched = make_worker(tmp_path, StubVerifier(None))
    await feed(w, ist(23), 8)
    ev = json.loads(next(d for s, d, _ in bus.published if s.startswith("wm.event")))
    assert ev["verification"]["status"] == "unverified"  # R3
    await sched.stop()


async def test_emergency_pause_stops_analysis_and_resume_restores(tmp_path):
    em = EmergencyState()
    w, _bus, sched = make_worker(tmp_path, StubVerifier(VerificationStatus.VERIFIED), emergency=em)
    em.apply(TENANT, {"action": "pause_analysis", "scope": {"type": "site", "id": SITE}})
    assert await feed(w, ist(23), 6) == []
    assert w.frames_analysed == 0
    em.apply(TENANT, {"action": "resume_analysis", "scope": {"type": "site", "id": SITE}})
    assert len(await feed(w, ist(23, 5), 6)) == 1
    await sched.stop()


async def test_config_hot_reload_swaps_rules_keeping_tracker(tmp_path):
    w, _bus, sched = make_worker(tmp_path, StubVerifier(VerificationStatus.VERIFIED))
    await feed(w, ist(12), 3)  # daytime: intrusion inactive
    tracker = w.tracker
    new = tenant_cfg(
        rules=[{"rule_id": "logistics.safety.unauthorised_zone"}],
        zones=[{"id": "vault", "kind": "restricted", "polygon": [[0, 0], [1, 0], [1, 1], [0, 1]]}],
    )
    w.reconfigure(new.cameras[0], new)
    assert w.tracker is tracker
    cands = await feed(w, ist(12, 1), 8)
    assert [c.rule_id for c in cands] == ["logistics.safety.unauthorised_zone"]
    await sched.stop()


async def test_V05_pipeline_black_frames_raise_tamper(tmp_path):
    w, bus, sched = make_worker(tmp_path, StubVerifier(VerificationStatus.VERIFIED))
    black = cv2.imencode(".jpg", np.zeros((240, 320, 3), np.uint8))[1].tobytes()
    out = []
    for i in range(40):
        jpg = red_person_jpeg(False) if i < 6 else black
        w.deps.scheduler._cams[CAM].next_due = 0
        out += await w.process(JpegFrame(jpg, ist(12) + timedelta(seconds=i), 0.0))
    await asyncio.gather(*list(w._inflight))
    assert [c.rule_id for c in out] == ["platform.health.camera_tamper"]
    ev = json.loads(next(d for s, d, _ in bus.published if s.startswith("wm.event")))
    assert ev["attributes"]["tamper_type"] == "black"
    await sched.stop()


async def test_corrupt_jpeg_dropped_without_crash(tmp_path):
    w, _bus, sched = make_worker(tmp_path, StubVerifier(VerificationStatus.VERIFIED))
    w.deps.scheduler._cams[CAM].next_due = 0
    assert await w.process(JpegFrame(b"\xff\xd8garbage", ist(23), 0.0)) == []
    await sched.stop()


@pytest.mark.parametrize("n", [3, 20])
async def test_evidence_frames_capped_at_eight(tmp_path, n):
    w, _bus, sched = make_worker(tmp_path, None)
    for i in range(n):
        w.ring.append((ist(23).timestamp() + i, b"%d" % i))
    from vision_worker.domain import Candidate

    c = Candidate("a.b.c", "a.b", Severity.HIGH, ist(23), ist(23) + timedelta(seconds=n), 0.9)
    frames = w._evidence_frames(c)
    assert len(frames) == min(n, 8) and frames[-1] == b"%d" % (n - 1)
    await sched.stop()
