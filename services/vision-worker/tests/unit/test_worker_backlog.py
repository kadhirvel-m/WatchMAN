"""Backlog features wired through the real per-camera pipeline (fake detector, in-memory bus):
privacy masks before analysis, quality health, arm state, learned suppression, custom-rule VLM
budget, extra snapshots / crops, escrow on critical events, appearance attributes, heat-map flush."""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta
from typing import Any

import cv2
import numpy as np

from tests.helpers import CAM, SITE, TENANT, ist
from tests.unit.test_engine_and_worker import red_person_jpeg, tenant_cfg
from vision_worker.bus import InMemoryBus
from vision_worker.camera_extras import ExtrasConfig
from vision_worker.camera_worker import CameraWorker, WorkerDeps, decode_jpeg
from vision_worker.config_store import validate_tenant
from vision_worker.domain import Severity, VerificationStatus
from vision_worker.emergency import EmergencyState
from vision_worker.geometry import ZoneKind
from vision_worker.intake.mjpeg import JpegFrame
from vision_worker.learned_suppression import SuppressionEntry
from vision_worker.model_hub import FakeModels, ModelHub
from vision_worker.models.faces import StaffGallery
from vision_worker.publisher import EventPublisher, SchemaValidator
from vision_worker.rules.base import RULES, Rule, register
from vision_worker.rules.custom import VlmBudget
from vision_worker.scheduler import BatchScheduler
from vision_worker.spool import DiskSpool
from vision_worker.suppression import SuppressionConfig
from vision_worker.verification import VerificationResult

FULL = [[0, 0], [1, 0], [1, 1], [0, 1]]
LEFT = [[0, 0], [0.5, 0], [0.5, 1], [0, 1]]
RIGHT = [[0.5, 0], [1, 0], [1, 1], [0.5, 1]]


class FakeStore:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    async def upload(self, key: str, jpeg: bytes) -> None:
        self.objects[key] = jpeg

    async def download(self, key: str, bucket: str | None = None, max_bytes: int = 0) -> bytes:
        return self.objects[key]


class RecordingVerifier:
    def __init__(self, status=VerificationStatus.VERIFIED, cost=7):
        self.status, self.cost = status, cost
        self.policies: list[dict[str, Any]] = []

    async def verify(self, event, frames, policy):
        self.policies.append(dict(policy))
        return VerificationResult(self.status, "vertex-gemini", "m", 0.9, "ok", cost_paise=self.cost)


def build(tmp_path, tenant, verifier=None, emergency=None, budget=None, store=None, extras=None):
    bus = InMemoryBus()
    hub = ModelHub(None, fakes=FakeModels())
    sched = BatchScheduler(hub.detector_for, max_batch=4, batch_timeout_ms=1)
    deps = WorkerDeps(
        scheduler=sched,
        hub=hub,
        publisher=EventPublisher(bus, DiskSpool(tmp_path / "spool", 1 << 20), SchemaValidator(None), store),
        verifier=verifier or RecordingVerifier(),
        emergency=emergency or EmergencyState(),
        gallery=StaffGallery(),
        suppression=SuppressionConfig(),
        verify_min_severity=Severity.MEDIUM,
        publish_rejected=True,
        tamper_interval_s=1.0,
        extras=extras or ExtrasConfig(quality_interval_s=60.0, state_dir=tmp_path / "state"),
        vlm_budget=budget,
    )
    w = CameraWorker(tenant.cameras[0], tenant, deps)
    sched.register(CAM, fps=5)
    sched.start()
    return w, bus, sched


async def feed(w, start, seconds, jpeg_fn=lambda t: red_person_jpeg(True), fps=2):
    out = []
    for i in range(int(seconds * fps)):
        t = i / fps
        w.deps.scheduler._cams[CAM].next_due = 0
        out += await w.process(JpegFrame(jpeg_fn(t), start + timedelta(seconds=t), 0.0))
    while w._inflight:
        await asyncio.gather(*list(w._inflight), return_exceptions=True)
    return out


def events(bus, prefix="wm.event.detected."):
    return [json.loads(d) for s, d, _ in bus.published if s.startswith(prefix)]


def tenant(rules=None, zones=None, **extra):
    t = tenant_cfg(rules=rules, zones=zones)
    if not extra:
        return t
    raw = t.model_dump(mode="json")
    raw.update(extra)
    return validate_tenant(raw)


# ------------------------------------------------------------------ privacy (BL-09)
async def test_privacy_mask_hides_the_region_before_detection(tmp_path):
    zones = [
        {"id": "floor", "kind": "generic", "polygon": FULL},
        {"id": "mask", "kind": "privacy_mask", "polygon": LEFT},
    ]
    w, _bus, sched = build(tmp_path, tenant(zones=zones))
    assert await feed(w, ist(23), 8) == []  # the person stands inside the masked half
    assert w.frames_analysed > 0
    # ring frames (VLM evidence / snapshots) are masked too
    img = decode_jpeg(w.ring[-1][1])
    assert img is not None and img[:, : img.shape[1] // 2 - 4].max() < 25
    await sched.stop()
    zones[1]["polygon"] = RIGHT
    w2, _bus2, sched2 = build(tmp_path, tenant(zones=zones))
    assert [c.rule_id for c in await feed(w2, ist(23), 8)] == ["jewellery.security.after_hours_intrusion"]
    await sched2.stop()


# ------------------------------------------------------------------ quality health (BL-20)
async def test_quality_report_published_on_health_subject_and_state_saved(tmp_path):
    w, bus, sched = build(tmp_path, tenant())
    await feed(w, ist(12), 2)
    q = [json.loads(d) for s, d, _ in bus.published if s == f"wm.health.quality.{TENANT}"]
    assert len(q) == 1  # once per quality_interval_s
    p = q[0]
    assert p["camera_id"] == CAM and p["status"] in ("ok", "degraded") and 0 <= p["overall"] <= 1
    assert p["grid"] == [8, 6] and p["at"].endswith("Z")
    assert (tmp_path / "state" / "quality" / f"{CAM}.npz").exists()
    await sched.stop()


# ------------------------------------------------------------------ arm / emergency (BL-04/07)
async def test_arm_command_sets_armed_context(tmp_path):
    em = EmergencyState()
    w, _bus, sched = build(tmp_path, tenant(), emergency=em)
    em.apply(TENANT, {"action": "arm", "scope": {"type": "site", "id": SITE}})
    await feed(w, ist(12), 1)
    assert w.ctx.armed is True and w.ctx.is_armed(ist(12))
    em.apply(TENANT, {"action": "disarm", "scope": {"type": "site", "id": SITE}})
    await feed(w, ist(12, 1), 1)
    assert w.ctx.armed is False
    await sched.stop()


# ------------------------------------------------------------------ learned suppression (BL-05)
async def test_learned_suppression_with_exemplar_silences_a_critical_false_alarm(tmp_path):
    w, bus, sched = build(tmp_path, tenant())
    img = decode_jpeg(red_person_jpeg(True))
    box = (60 / 320, 60 / 240, 110 / 320, 200 / 240)
    ((model, vec),) = w.extras.embed_crops(img, [("person", box)])
    entry = SuppressionEntry(
        id="sup-1",
        tenant_id=TENANT,
        camera_id=CAM,
        rule_id="jewellery.security.after_hours_intrusion",
        classes=["person"],
        region=(0.1, 0.2, 0.4, 0.9),
        exemplars=[vec.tolist()],
        embedding_model=model,
        accepted_at=ist(9),
    )
    w.extras.suppressor.upsert(entry, ist(22))
    assert await feed(w, ist(23), 8) == []
    assert events(bus) == []
    w.extras._hits_last = 0.0  # flush the audit counters now
    await feed(w, ist(23, 5), 1)
    hits = [json.loads(d) for s, d, _ in bus.published if s.startswith("wm.event.suppression_hits.")]
    assert hits and hits[0]["hits"][0]["suppression_id"] == "sup-1" and hits[0]["hits"][0]["count"] >= 1
    await sched.stop()


async def test_suppressions_from_tenant_config_are_loaded(tmp_path):
    sup = {
        "id": "sup-2",
        "tenant_id": TENANT,
        "camera_id": CAM,
        "rule_id": "*",
        "classes": ["person"],
        "region": [0.1, 0.2, 0.4, 0.9],
        "accepted_at": ist(9).isoformat(),
    }
    t = tenant(rules=[{"rule_id": "logistics.safety.intrusion"}], suppressions=[sup])
    w, _bus, sched = build(tmp_path, t)
    assert [e.id for e in w.extras.suppressor.entries] == ["sup-2"]
    assert await feed(w, ist(23), 8) == []  # high severity: region + class is enough
    await sched.stop()


# ------------------------------------------------------------------ custom rules VLM budget (BL-11)
CUSTOM = {
    "rule_id": "custom.prompt.person_on_floor",
    "thresholds": {
        "spec": {
            "name": "Person on the floor",
            "classes": ["person"],
            "condition": "present",
            "duration_s": 1,
            "vlm": {"question": "Is a person standing on the shop floor?", "min_interval_s": 10},
        }
    },
}


async def test_custom_rule_sends_question_and_settles_cost(tmp_path):
    v = RecordingVerifier(cost=7)
    budget = VlmBudget(default_cap_paise=100, est_cost_paise=10)
    w, bus, sched = build(tmp_path, tenant(rules=[CUSTOM]), verifier=v, budget=budget)
    cands = await feed(w, ist(12), 4)
    assert [c.rule_id for c in cands] == ["custom.prompt.person_on_floor"]
    assert v.policies[0]["vlm_question"] == "Is a person standing on the shop floor?"
    assert v.policies[0]["rule_source"] == "prompt"
    assert budget.spent(TENANT, ist(12)) == 7
    ev = events(bus)[0]
    assert ev["rule_id"] == "custom.prompt.person_on_floor" and ev["verification"]["status"] == "verified"
    await sched.stop()


async def test_custom_rule_over_budget_is_dropped_without_a_vlm_call(tmp_path):
    v = RecordingVerifier()
    budget = VlmBudget(default_cap_paise=5, est_cost_paise=10)
    w, bus, sched = build(tmp_path, tenant(rules=[CUSTOM]), verifier=v, budget=budget)
    await feed(w, ist(12), 4)
    assert v.policies == [] and events(bus) == []
    await sched.stop()


# ------------------------------------------------------------------ extra snapshots / crops
@register
class _ProofRule(Rule):
    rule_id = "test.proof.photos"
    pack = "test.proof"
    default_severity = Severity.INFO
    always_verify = False

    def step(self, obs, ctx):
        if not obs.tracks:
            return []
        c = self.candidate(obs, confidence=0.9, objects=obs.tracks[:1], dedupe_key="x")
        c.extra_snapshots = 2
        c.snapshot_crops["counter-c1"] = (0.1, 0.1, 0.5, 0.5)
        return [c]


async def test_extra_snapshots_and_named_crops_uploaded_and_referenced(tmp_path):
    store = FakeStore()
    w, bus, sched = build(tmp_path, tenant(rules=[{"rule_id": "test.proof.photos"}]), store=store)
    await feed(w, ist(12), 3)
    ev = events(bus)[0]
    a = ev["attributes"]
    assert len(a["photo_keys"]) == 2 and all(k in store.objects for k in a["photo_keys"])
    assert a["crop_keys"]["counter-c1"] in store.objects
    assert ev["snapshot_key"] in store.objects
    assert a["photo_keys"][0].startswith(ev["snapshot_key"][: -len(".jpg")])
    crop = cv2.imdecode(
        np.frombuffer(store.objects[a["crop_keys"]["counter-c1"]], np.uint8), cv2.IMREAD_COLOR
    )
    assert crop.shape[0] < 240 and crop.shape[1] < 320
    await sched.stop()
    RULES.pop("test.proof.photos", None)


# ------------------------------------------------------------------ escrow + appearance + memory
async def test_critical_event_escrow_appearance_attributes_and_memory(tmp_path):
    store = FakeStore()
    w, bus, sched = build(tmp_path, tenant(), store=store)
    await feed(w, ist(23), 8)
    ev = events(bus)[0]
    assert ev["severity"] == "critical"
    assert ev["attributes"]["appearance"]["upper_color"] == "red"
    esc = [json.loads(d) for s, d, _ in bus.published if s.startswith("wm.cmd.escrow.keyframe.")]
    crit = [e for e in esc if e["reason"] == "critical_event"]
    assert crit and crit[0]["event_id"] == ev["event_id"] and len(crit[0]["jpeg_sha256"]) == 64
    assert any(s == f"wm.cmd.escrow.keyframe.{TENANT}.{CAM}" for s, _, _ in bus.published)
    mem = w.recent_events[ev["event_id"]]
    assert mem.rule_id == ev["rule_id"] and mem.exemplars and mem.snapshot_key == ev["snapshot_key"]
    await sched.stop()


async def test_armed_interval_escrow_trail_while_armed(tmp_path):
    w, bus, sched = build(tmp_path, tenant(rules=[{"rule_id": "platform.ops.zone_headcount"}]))
    await feed(w, ist(23), 25, fps=1)
    esc = [json.loads(d) for s, d, _ in bus.published if s.startswith("wm.cmd.escrow.keyframe.")]
    assert len([e for e in esc if e["reason"] == "armed_interval"]) >= 2
    await sched.stop()
    w2, bus2, sched2 = build(tmp_path, tenant(rules=[{"rule_id": "platform.ops.zone_headcount"}]))
    await feed(w2, ist(12), 25, fps=1)  # business hours, not armed
    assert not any(s.startswith("wm.cmd.escrow.keyframe.") for s, _, _ in bus2.published)
    await sched2.stop()


async def test_heatmap_enabled_flushes_partial_bucket_on_release(tmp_path):
    t = tenant_cfg()
    raw = t.model_dump(mode="json")
    raw["cameras"][0]["heatmap"] = {"enabled": True, "min_visits_per_cell": 1}
    w, bus, sched = build(tmp_path, validate_tenant(raw))
    await feed(w, ist(12), 3)
    await w.flush()
    while w._inflight:
        await asyncio.gather(*list(w._inflight))
    hm = [json.loads(d) for s, d, _ in bus.published if s == f"wm.event.heatmap.{TENANT}"]
    assert len(hm) == 1 and hm[0]["partial"] is True and hm[0]["people"] == 1 and hm[0]["cells"]
    await sched.stop()


async def test_reconfigure_keeps_extras_state_and_updates_masks(tmp_path):
    w, _bus, sched = build(tmp_path, tenant())
    extras = w.extras
    assert not extras.masker.active
    new = tenant(
        zones=[
            {"id": "floor", "kind": "generic", "polygon": FULL},
            {"id": "m", "kind": "privacy_mask", "polygon": LEFT},
        ]
    )
    w.reconfigure(new.cameras[0], new)
    assert w.extras is extras and extras.masker.active
    assert any(z.kind is ZoneKind.PRIVACY_MASK for z in extras.zones)
    await sched.stop()
