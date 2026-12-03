"""Learned suppression "not a threat here" (BL-05): matching, safety hard rules, exemplars,
decay, caps, proposals and the feedback adapter."""

from __future__ import annotations

from datetime import timedelta

import numpy as np
import pytest

from tests.helpers import CAM, SITE, TENANT, ctx, ist, obs, rule, tr
from vision_worker.domain import Candidate, Severity
from vision_worker.learned_suppression import (
    MAX_EXEMPLARS,
    MAX_PER_CAMERA,
    LearnedSuppressor,
    SuppressionEntry,
    SuppressionFeedback,
    build_proposal,
    feedback_from_event,
)

MANNEQUIN = (0.10, 0.20, 0.20, 0.80)
FB_ID = "0b6f9d3e-4a43-4c39-9a0f-3d2b8f1d5c11"
EV_ID = "0192f0d4-58a2-7c3b-8d4e-5f6a7b8c9d0e"


def entry(**kw):
    base = {
        "id": kw.pop("id", "s1"),
        "tenant_id": TENANT,
        "camera_id": CAM,
        "rule_id": "jewellery.security.after_hours_intrusion",
        "classes": ["person"],
        "region": (0.05, 0.15, 0.25, 0.85),
        "accepted_at": ist(9),
    }
    base.update(kw)
    return SuppressionEntry.model_validate(base)


def cand(rule_id="jewellery.security.after_hours_intrusion", bbox=MANNEQUIN, sev=Severity.HIGH, cls="person"):
    c = ctx()
    r = rule("platform.safety.crowding", c)
    out = r.candidate(obs(ist(23)), confidence=0.8, objects=[tr("m1", cls, bbox)])
    out.rule_id, out.severity = rule_id, sev
    return out


def unit(v):
    a = np.asarray(v, np.float32)
    return a / np.linalg.norm(a)


def test_region_class_match_suppresses_and_records_hits():
    s = LearnedSuppressor(CAM)
    s.set_entries([entry()], ist(22))
    hit = s.match(cand(), None, ist(23))
    assert hit is not None and hit.id == "s1"
    assert s.match(cand(bbox=(0.6, 0.2, 0.7, 0.8)), None, ist(23)) is None  # elsewhere in the frame
    assert s.match(cand(cls="bag"), None, ist(23)) is None  # other class
    assert s.match(cand(rule_id="logistics.safety.intrusion"), None, ist(23)) is None  # other rule
    hits = s.drain_hits()
    assert hits["s1"][0] == 1 and s.drain_hits() == {}


@pytest.mark.parametrize(
    "rid",
    [
        "logistics.safety.fire_smoke",
        "platform.emergency.panic",
        "platform.safety.man_down",
        "platform.emergency.x",
    ],
)
def test_never_suppresses_life_safety_rules_even_with_wildcard_entry(rid):
    s = LearnedSuppressor(CAM)
    s.set_entries([entry(rule_id="*", classes=[])], ist(22))
    assert s.match(cand(rule_id=rid), None, ist(23)) is None


def test_candidates_without_objects_never_suppressed():
    s = LearnedSuppressor(CAM)
    s.set_entries([entry(rule_id="*", classes=[])], ist(22))
    c = cand()
    c.objects = []
    assert s.match(c, None, ist(23)) is None


def test_critical_needs_matching_exemplar():
    s = LearnedSuppressor(CAM)
    s.set_entries([entry()], ist(22))
    assert s.match(cand(sev=Severity.CRITICAL), None, ist(23)) is None  # region alone: no
    v = unit(np.arange(256) % 7 + 1.0)
    s.set_entries([entry(exemplars=[v.tolist()], embedding_model="hsv-parts-v1@1.0.0")], ist(22))
    same = lambda t: ("hsv-parts-v1@1.0.0", v)  # noqa: E731
    other = lambda t: ("hsv-parts-v1@1.0.0", unit(np.arange(256)[::-1] % 5 + 1.0))  # noqa: E731
    other_model = lambda t: ("reid-appearance@1.0.0", v)  # noqa: E731
    assert s.match(cand(sev=Severity.CRITICAL), same, ist(23)) is not None
    assert s.match(cand(sev=Severity.CRITICAL), other, ist(23)) is None
    assert s.match(cand(sev=Severity.CRITICAL), other_model, ist(23)) is None  # incomparable spaces


def test_time_of_day_scope_across_midnight():
    s = LearnedSuppressor(CAM, "Asia/Kolkata")
    s.set_entries([entry(time_of_day={"start": "22:00", "end": "02:00"})], ist(20))
    assert s.match(cand(), None, ist(23)) is not None
    assert s.match(cand(), None, ist(1, 30, day=2)) is not None
    assert s.match(cand(), None, ist(4, day=2)) is None


def test_decay_expiry_idle_and_status():
    now = ist(23)
    expired = entry(id="e1", expires_at=now - timedelta(minutes=1))
    idle = entry(id="e2", accepted_at=now - timedelta(days=20))
    revoked = entry(id="e3", status="revoked")
    fresh_hit = entry(id="e4", accepted_at=now - timedelta(days=20), last_hit_at=now - timedelta(days=1))
    s = LearnedSuppressor(CAM)
    s.set_entries([expired, idle, revoked, fresh_hit], now)
    assert [e.id for e in s.entries] == ["e4"]


def test_caps_per_camera_and_exemplars_and_foreign_camera():
    many = [entry(id=f"s{i}", accepted_at=ist(9) + timedelta(minutes=i)) for i in range(MAX_PER_CAMERA + 10)]
    many.append(entry(id="other", camera_id="dddddddd-dddd-4ddd-8ddd-dddddddddddd"))
    s = LearnedSuppressor(CAM)
    s.set_entries(many, ist(22))
    assert len(s.entries) == MAX_PER_CAMERA and "other" not in {e.id for e in s.entries}
    assert s.entries[0].id == f"s{MAX_PER_CAMERA + 9}"  # newest kept
    e = entry(exemplars=[[1.0] * 4] * (MAX_EXEMPLARS + 5))
    assert len(e.exemplars) == MAX_EXEMPLARS


def test_upsert_and_revoke():
    s = LearnedSuppressor(CAM)
    s.upsert(entry(id="a"), ist(22))
    s.upsert(entry(id="a", classes=["bag"]), ist(22))
    assert len(s.entries) == 1 and s.entries[0].classes == ["bag"]
    assert s.revoke("a") is True and s.revoke("a") is False


def test_proposal_region_margin_time_scope_and_exemplars():
    fb = SuppressionFeedback.model_validate(
        {
            "feedback_id": FB_ID,
            "tenant_id": TENANT,
            "site_id": SITE,
            "camera_id": CAM,
            "event_id": EV_ID,
            "rule_id": "jewellery.security.after_hours_intrusion",
            "objects": [{"class": "person", "bbox": [0.1, 0.2, 0.1, 0.6]}],
            "detected_at": ist(23).isoformat(),
            "actor_id": "u1",
            "time_scoped": True,
        }
    )
    p = build_proposal(fb, [("hsv-parts-v1@1.0.0", unit([1.0] * 256))], "Asia/Kolkata", ist(23, 5))
    assert p is not None
    x1, y1, x2, y2 = p["region"]
    assert x1 < 0.1 and y1 < 0.2 and x2 > 0.2 and y2 > 0.8
    assert p["classes"] == ["person"] and p["time_of_day"] == {"start": "22:00", "end": "00:00"}
    assert p["embedding_model"] == "hsv-parts-v1@1.0.0" and len(p["exemplars"]) == 1
    assert p["suggested_expires_at"].endswith("Z")
    safety = fb.model_copy(update={"rule_id": "logistics.safety.fire_smoke"})
    assert build_proposal(safety, [], "Asia/Kolkata", ist(23)) is None
    no_region = fb.model_copy(update={"objects": []})
    assert build_proposal(no_region, [], "Asia/Kolkata", ist(23)) is None


def _feedback(**kw):
    base = {
        "schema_version": 1,
        "feedback_id": FB_ID,
        "tenant_id": TENANT,
        "site_id": SITE,
        "camera_id": CAM,
        "event_id": EV_ID,
        "alert_id": "6d0f4f0e-2b9a-4c1d-8f3e-1a2b3c4d5e6f",
        "rule_id": "jewellery.security.after_hours_intrusion",
        "label": "false_alarm",
        "source": "alert_ack",
        "suppressible": True,
        "class_hint": "mannequin",
        "objects": [{"class": "person", "bbox": [0.1, 0.2, 0.1, 0.6]}],
        "at": ist(23, 10).isoformat(),
    }
    base.update(kw)
    return base


def test_feedback_from_event_adapter():
    fb = feedback_from_event(_feedback())
    assert fb is not None and fb.source == "feedback" and fb.class_hint == "mannequin"
    assert fb.objects[0].cls == "person"
    assert feedback_from_event(_feedback(label="real_incident")) is None
    assert feedback_from_event(_feedback(suppressible=False)) is None
    assert feedback_from_event(_feedback(class_hint="known_staff")) is None
    assert feedback_from_event(_feedback(rule_id="platform.safety.man_down")) is None
    assert feedback_from_event(_feedback(camera_id=None)) is None
    shadow = feedback_from_event(_feedback(class_hint="light_shadow"))
    assert shadow is not None and shadow.time_scoped is True
    poly = feedback_from_event(_feedback(region=[[0.1, 0.1], [0.3, 0.1], [0.3, 0.4]]))
    assert poly is not None and poly.region == (0.1, 0.1, 0.3, 0.4)


def test_feedback_prefers_the_remembered_event():
    class Recent:
        rule_id = "jewellery.security.after_hours_intrusion"
        severity = "critical"
        detected_at = ist(22, 59)
        objects = [("person", (0.5, 0.5, 0.6, 0.9))]
        snapshot_key = "k.jpg"

    fb = feedback_from_event(_feedback(rule_id=None, objects=None), Recent())
    assert fb is not None and fb.detected_at == ist(22, 59) and fb.snapshot_key == "k.jpg"
    assert fb.objects[0].bbox == pytest.approx((0.5, 0.5, 0.1, 0.4))


def test_candidate_dataclass_defaults_for_new_fields():
    c = Candidate.__dataclass_fields__
    assert {"extra_snapshots", "snapshot_crops", "verify_question"} <= set(c)
