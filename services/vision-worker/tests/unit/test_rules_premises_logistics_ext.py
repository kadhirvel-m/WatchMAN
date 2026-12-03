"""Premises rules (BL-07 shutter / checklist, BL-17 customer waiting, BL-18 two-person) and the
logistics extensions (BL-27 smoking, BL-30 dock door, BL-24 activity segments, BL-23 gate photos)."""

from __future__ import annotations

from tests.helpers import ctx, ist, rule, run, tr, z
from vision_worker.domain import Severity
from vision_worker.geometry import ZoneKind

LEFT = ((0.0, 0.0), (0.5, 0.0), (0.5, 1.0), (0.0, 1.0))
RIGHT = ((0.5, 0.0), (1.0, 0.0), (1.0, 1.0), (0.5, 1.0))
TOP = ((0.0, 0.0), (1.0, 0.0), (1.0, 0.4), (0.0, 0.4))


def shutter(state, frac=None, zid="sh"):
    f = {"open": 0.0, "partial": 0.5, "closed": 1.0}[state] if frac is None else frac
    return {
        "shutter_state": {zid: {"state": state, "closed_fraction": f, "confidence": 0.9, "raw_state": state}}
    }


# ------------------------------------------------------------------ shutter state / auto-arm
def test_shutter_state_logs_opening_of_day_once_and_closing():
    c = ctx(z("sh", ZoneKind.SHUTTER))
    r = rule("jewellery.security.shutter_state", c)

    def frames(t):
        st = "closed" if t < 10 else "open" if t < 20 else "closed" if t < 30 else "open"
        return [], shutter(st)

    out = run(r, c, ist(10, 5), 40, 1.0, frames)
    states = [(x.attributes["state"], x.attributes.get("opening_of_day", False)) for x in out]
    assert states == [("open", True), ("closed", False), ("open", False)]
    assert out[0].attributes["local_time"] == "10:05" and out[0].severity is Severity.INFO
    assert out[1].attributes["auto_arm"] is False  # 10:25, business just started


def test_shutter_close_late_in_the_day_suggests_auto_arm_unless_already_armed():
    c = ctx(z("sh", ZoneKind.SHUTTER))
    r = rule("jewellery.security.shutter_state", c)
    out = run(r, c, ist(20, 50), 20, 1.0, lambda t: ([], shutter("open" if t < 10 else "closed")))
    assert [x.attributes["auto_arm"] for x in out] == [True]
    c2 = ctx(z("sh", ZoneKind.SHUTTER), armed=True)
    r2 = rule("jewellery.security.shutter_state", c2)
    out2 = run(r2, c2, ist(21, 30), 20, 1.0, lambda t: ([], shutter("open" if t < 10 else "closed")))
    assert [x.attributes["auto_arm"] for x in out2] == [False]


def test_shutter_left_open_after_closing_time():
    c = ctx(z("sh", ZoneKind.SHUTTER))
    r = rule("jewellery.security.shutter_left_open", c, thresholds={"grace_minutes": 5})
    out = run(r, c, ist(21, 1), 600, 10.0, lambda t: ([], shutter("partial")))
    assert len(out) == 1 and out[0].severity is Severity.HIGH and out[0].verify_question
    r2 = rule("jewellery.security.shutter_left_open", c, thresholds={"grace_minutes": 5})
    assert run(r2, c, ist(21, 1), 600, 10.0, lambda t: ([], shutter("closed"))) == []


def test_shutter_opened_while_armed_explicit_after_hours_and_not_in_business_hours():
    def opening(t):
        return [tr("p1", "person", (0.4, 0.3, 0.5, 0.9))], shutter("closed" if t < 5 else "partial")

    for c, start, reason in (
        (ctx(z("sh", ZoneKind.SHUTTER), armed=True), ist(12), "armed"),
        (ctx(z("sh", ZoneKind.SHUTTER)), ist(2), "after_hours"),
        (ctx(z("sh", ZoneKind.SHUTTER), lockdown=True), ist(12), "lockdown"),
    ):
        r = rule("jewellery.security.shutter_opened_while_armed", c)
        out = run(r, c, start, 10, 1.0, opening)
        assert len(out) == 1, reason
        assert out[0].severity is Severity.CRITICAL and out[0].attributes["armed_reason"] == reason
        assert [o.track_id for o in out[0].objects] == ["p1"]
    c = ctx(z("sh", ZoneKind.SHUTTER))
    r = rule("jewellery.security.shutter_opened_while_armed", c)
    assert run(r, c, ist(10, 2), 10, 1.0, opening) == []


# ------------------------------------------------------------------ closing checklist
def _checklist_ctx(**kw):
    return ctx(
        z("sh", ZoneKind.SHUTTER, TOP),
        z("ctr", ZoneKind.COUNTER, LEFT),
        z("safe", ZoneKind.SAFE, RIGHT),
        z("sd", ZoneKind.SAFE_DOOR, RIGHT),
        **kw,
    )


def test_closing_checklist_passes_when_everything_is_secured():
    c = _checklist_ctx()
    r = rule("jewellery.security.closing_checklist", c, thresholds={"settle_s": 10})

    def frames(t):
        sig = {**shutter("open" if t < 5 else "closed"), "luma": 20.0, "door_state": {"sd": "closed"}}
        return [tr("t1", "tray", (0.7, 0.5, 0.8, 0.6))], sig  # tray inside the safe zone

    out = run(r, c, ist(20, 40), 30, 1.0, frames)
    assert len(out) == 1
    a = out[0].attributes
    assert a["passed"] is True and a["trigger"] == "shutter_closed" and out[0].severity is Severity.INFO
    assert {i["item"] for i in a["items"]} == {
        "trays_secured", "counters_clear", "safe_closed", "lights_off", "shutter_closed",
    }  # fmt: skip
    assert set(out[0].snapshot_crops) == {"counter-ctr", "safe_door-sd"}
    assert out[0].require_verification is False


def test_closing_checklist_fails_items_once_per_day():
    c = _checklist_ctx()
    r = rule("jewellery.security.closing_checklist", c, thresholds={"settle_s": 10, "vlm_check": True})

    def frames(t):
        sig = {
            **shutter("open" if t < 5 or 40 <= t < 50 else "closed"),
            "luma": 120.0,
            "door_state": {"sd": "open"},
        }
        return [tr("t1", "tray", (0.2, 0.5, 0.3, 0.6))], sig  # tray left on the counter

    out = run(r, c, ist(20, 40), 80, 1.0, frames)
    assert len(out) == 1  # second close the same evening: no second checklist
    a = out[0].attributes
    assert set(a["failed"]) == {"trays_secured", "counters_clear", "safe_closed", "lights_off"}
    assert out[0].severity is Severity.MEDIUM and out[0].require_verification and out[0].verify_question


def test_closing_checklist_triggered_by_business_hours_end_and_by_arm():
    c = _checklist_ctx()
    r = rule("jewellery.security.closing_checklist", c, thresholds={"run_after_close_minutes": 1})
    out = run(r, c, ist(20, 59), 200, 5.0, lambda t: ([], {"luma": 10.0}))
    assert [x.attributes["trigger"] for x in out] == ["business_hours_end"]
    c2 = _checklist_ctx()
    r2 = rule("jewellery.security.closing_checklist", c2, thresholds={"settle_s": 5})

    def arm_at_10(t):
        c2.armed = t >= 10
        return [], {"luma": 10.0}

    out2 = run(r2, c2, ist(19), 30, 1.0, arm_at_10)
    assert [x.attributes["trigger"] for x in out2] == ["armed"]


# ------------------------------------------------------------------ two-person rule / customer waiting
def test_two_person_rule_lone_person_with_safe_open():
    c = ctx(z("safe", ZoneKind.SAFE))
    r = rule("jewellery.security.two_person_rule", c, thresholds={"min_s": 5})
    one = [tr("p1", "person", (0.4, 0.3, 0.5, 0.9), staff_id="s1")]
    out = run(r, c, ist(12), 20, 1.0, lambda t: (one, {"door_state": {"sd": "open"}}))
    assert len(out) == 1 and out[0].attributes["staff_ids"] == ["s1"]
    two = [*one, tr("p2", "person", (0.6, 0.3, 0.7, 0.9))]
    r2 = rule("jewellery.security.two_person_rule", c, thresholds={"min_s": 5})
    assert run(r2, c, ist(12), 20, 1.0, lambda t: (two, {"door_state": {"sd": "open"}})) == []
    r3 = rule("jewellery.security.two_person_rule", c, thresholds={"min_s": 5})
    assert run(r3, c, ist(12), 20, 1.0, lambda t: (one, {"door_state": {"sd": "closed"}})) == []


def test_customer_unattended_alert_and_time_to_greet_records():
    c = ctx(z("cust", ZoneKind.CUSTOMER, LEFT), z("staff", ZoneKind.STAFF, RIGHT))
    r = rule("jewellery.sales.customer_unattended", c, thresholds={"max_wait_s": 30})
    cust = tr("c1", "person", (0.1, 0.3, 0.2, 0.9))
    staff = tr("s1", "person", (0.7, 0.3, 0.8, 0.9))
    out = run(r, c, ist(12), 60, 1.0, lambda t: [cust] + ([staff] if t >= 45 else []))
    alerts = [x for x in out if x.rule_id == "jewellery.sales.customer_unattended"]
    ttg = [x for x in out if x.rule_id == "jewellery.sales.time_to_greet"]
    assert len(alerts) == 1 and alerts[0].attributes["wait_s"] == 30
    assert len(ttg) == 1 and ttg[0].attributes["greeted"] is True and ttg[0].attributes["alerted"] is True
    assert ttg[0].attributes["wait_s"] == 45.0


def test_customer_walking_out_unattended_is_abandoned_record():
    c = ctx(z("cust", ZoneKind.CUSTOMER, LEFT), z("staff", ZoneKind.STAFF, RIGHT))
    r = rule("jewellery.sales.customer_unattended", c, thresholds={"max_wait_s": 300})
    cust = tr("c1", "person", (0.1, 0.3, 0.2, 0.9))
    out = run(r, c, ist(12), 40, 1.0, lambda t: [cust] if t < 20 else [])
    assert [(x.rule_id, x.attributes["abandoned"]) for x in out] == [("jewellery.sales.time_to_greet", True)]


# ------------------------------------------------------------------ smoking (BL-27)
def _kps(hand_at_mouth):
    pts = [[0.45, 0.35, 0.9] for _ in range(17)]
    pts[0] = [0.45, 0.33, 0.9]  # nose
    pts[9] = [0.45, 0.35, 0.9] if hand_at_mouth else [0.42, 0.65, 0.9]  # left wrist
    pts[10] = [0.5, 0.65, 0.9]
    return pts


PERSON_BOX = (0.40, 0.30, 0.50, 0.90)


def test_smoking_classifier_sustained():
    c = ctx()
    r = rule("logistics.safety.smoking", c)
    out = run(r, c, ist(14), 10, 0.5, lambda t: [tr("p1", "person", PERSON_BOX, smoking=0.9)])
    assert len(out) == 1 and out[0].attributes["evidence"] == "classifier"
    assert out[0].severity is Severity.HIGH and r.always_verify


def test_smoking_gestures_alone_never_fire_but_with_cigarette_do():
    c = ctx()
    r = rule("logistics.safety.smoking", c)
    # drinking tea: hand to mouth every 4 s, no cigarette, classifier low
    drink = run(
        r,
        c,
        ist(14),
        40,
        0.5,
        lambda t: [tr("p1", "person", PERSON_BOX, smoking=0.1, keypoints=_kps(int(t) % 4 == 0))],
    )
    assert drink == []
    r2 = rule("logistics.safety.smoking", c)
    cig = tr("cg", "cigarette", (0.44, 0.33, 0.46, 0.35), score=0.6)

    def smoke(t):
        return [tr("p1", "person", PERSON_BOX, smoking=0.2, keypoints=_kps(int(t) % 4 == 0)), cig]

    out = run(r2, c, ist(14), 40, 0.5, smoke)
    assert len(out) == 1 and out[0].attributes["evidence"] in ("cigarette_detection", "gesture")
    assert any(o.cls == "cigarette" for o in out[0].objects)


# ------------------------------------------------------------------ dock door / activity / gate
def test_dock_door_open_without_truck():
    c = ctx(z("dd", ZoneKind.DOCK_DOOR, TOP, group="d1"), z("dock", ZoneKind.DOCK, group="d1"))
    r = rule("logistics.dock.door_open_no_truck", c, thresholds={"open_minutes": 2})
    out = run(r, c, ist(14), 180, 5.0, lambda t: ([], shutter("open", zid="dd")))
    assert len(out) == 1 and out[0].severity is Severity.MEDIUM and out[0].attributes["dock"] == "d1"
    r2 = rule("logistics.dock.door_open_no_truck", c, thresholds={"open_minutes": 2})
    truck = tr("tk", "truck", (0.2, 0.3, 0.8, 0.95))
    assert run(r2, c, ist(14), 180, 5.0, lambda t: ([truck], shutter("open", zid="dd"))) == []
    r3 = rule("logistics.dock.door_open_no_truck", c)
    out3 = run(r3, c, ist(23), 180, 5.0, lambda t: ([], shutter("open", zid="dd")))
    assert len(out3) == 1 and out3[0].severity is Severity.HIGH and out3[0].attributes["armed"]


def test_dock_activity_segment_with_shipment_reference_and_carton_count():
    c = ctx(
        z("dock", ZoneKind.DOCK, group="d1"),
        z("ln", ZoneKind.LINE, ((0.5, 0.0), (0.5, 1.0)), group="d1"),
        dock_refs={"d1": {"shipment_ref": "SHP-77", "lr_number": "LR123"}},
    )
    r = rule("logistics.dock.activity_segment", c, thresholds={"idle_gap_s": 30, "min_segment_s": 20})
    truck = tr("tk", "truck", (0.05, 0.2, 0.95, 0.95), plate="TN01AB1234")

    def frames(t):
        if t >= 120:
            return [truck]  # idle: no movement for > idle_gap_s
        x = 0.3 + 0.02 * (t % 20)  # carton carried across the line every 20 s
        return [
            truck,
            tr("w1", "person", (0.4, 0.3, 0.5, 0.9), velocity=(0.03, 0)),
            tr(f"ct{int(t // 20)}", "carton", (x, 0.5, x + 0.04, 0.55), velocity=(0.02, 0)),
        ]

    out = run(r, c, ist(14), 200, 1.0, frames)
    assert len(out) == 1
    a = out[0].attributes
    assert a["shipment_ref"] == "SHP-77" and a["lr_number"] == "LR123" and a["plate"] == "TN01AB1234"
    assert a["cartons_loaded"] >= 5 and a["direction"] == "loading" and out[0].extra_snapshots == 3


def test_gate_photo_set_and_seal_mismatch_companion():
    c = ctx(
        z("gl", ZoneKind.LINE, ((0.0, 0.5), (1.0, 0.5))),
        z("seal", ZoneKind.SEAL, ((0.6, 0.1), (0.7, 0.1), (0.7, 0.2), (0.6, 0.2))),
        expected_seals={"TN01AB1234": "SL-0001"},
    )
    r = rule("logistics.gate.photo_set", c, thresholds={"wait_s": 3})

    def frames(t):
        y = 0.3 + 0.05 * t  # truck foot crosses y=0.5 at t~2..4
        truck = tr("tk", "truck", (0.3, y - 0.3, 0.7, min(y, 0.99)), plate="TN01AB1234")
        return [truck], {"seal_text": {"text": "SL 0099", "confidence": 0.8}}

    out = run(r, c, ist(14), 12, 1.0, frames)
    photo = [x for x in out if x.rule_id == "logistics.gate.photo_set"]
    mism = [x for x in out if x.rule_id == "logistics.gate.seal_mismatch"]
    assert len(photo) == 1 and photo[0].attributes["seal_number"] == "SL 0099"
    assert photo[0].extra_snapshots == 3 and "seal-seal" in photo[0].snapshot_crops
    assert len(mism) == 1 and mism[0].attributes["expected_seal"] == "SL-0001"
    assert mism[0].severity is Severity.MEDIUM


def test_gate_photo_set_matching_seal_no_mismatch():
    c = ctx(
        z("gl", ZoneKind.LINE, ((0.0, 0.5), (1.0, 0.5))),
        z("seal", ZoneKind.SEAL, ((0.6, 0.1), (0.7, 0.1), (0.7, 0.2), (0.6, 0.2))),
        expected_seals={"TN01AB1234": "SL-0099"},
    )
    r = rule("logistics.gate.photo_set", c, thresholds={"wait_s": 3})

    def frames(t):
        y = 0.3 + 0.05 * t
        truck = tr("tk", "truck", (0.3, y - 0.3, 0.7, min(y, 0.99)), plate="TN01AB1234")
        return [truck], {"seal_text": {"text": "sl0099", "confidence": 0.8}}

    out = run(r, c, ist(14), 12, 1.0, frames)
    assert [x.rule_id for x in out] == ["logistics.gate.photo_set"]
