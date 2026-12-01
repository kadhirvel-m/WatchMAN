"""Jewellery packs: one test (or more) per rule with synthetic tracked-object sequences."""

from __future__ import annotations

from datetime import timedelta

import pytest

from tests.helpers import FULL, ctx, ist, obs, rule, run, tr, z
from vision_worker.domain import Severity
from vision_worker.geometry import ZoneKind
from vision_worker.rules.base import RuleConfigError

COUNTER = ((0.2, 0.4), (0.8, 0.4), (0.8, 0.7), (0.2, 0.7))
STAFF = ((0.2, 0.0), (0.8, 0.0), (0.8, 0.4), (0.2, 0.4))
CUST = ((0.2, 0.7), (0.8, 0.7), (0.8, 1.0), (0.2, 1.0))
STAFF_BOX = (0.4, 0.05, 0.55, 0.38)
CUST_BOX = (0.4, 0.72, 0.55, 0.99)
TRAY_BOX = (0.4, 0.45, 0.55, 0.6)


def counter_ctx(**kw):
    return ctx(
        z("counter", ZoneKind.COUNTER, COUNTER, "c1"),
        z("staff", ZoneKind.STAFF, STAFF, "c1"),
        z("cust", ZoneKind.CUSTOMER, CUST, "c1"),
        **kw,
    )


# ------------------------------------------------------------------ security
def test_covered_face_entry_fires_for_helmet_in_door_zone_during_hours():
    c = ctx(z("door", ZoneKind.DOOR, ((0.3, 0.2), (0.7, 0.2), (0.7, 1.0), (0.3, 1.0))))
    r = rule("jewellery.security.covered_face_entry", c)
    evs = run(r, c, ist(11), 5, 0.5, lambda t: [tr("p1", "person", (0.4, 0.3, 0.5, 0.9), helmet=0.9)])
    assert len(evs) == 1
    assert evs[0].severity is Severity.HIGH
    assert evs[0].attributes["face_cover"] == "helmet"
    assert evs[0].zone_ids == ["door"]


def test_covered_face_entry_ignores_low_scores_and_after_hours():
    c = ctx(z("door", ZoneKind.DOOR))
    r = rule("jewellery.security.covered_face_entry", c)
    assert run(r, c, ist(11), 10, 0.5, lambda t: [tr("p1", "person", (0.4, 0.3, 0.5, 0.9), mask=0.3)]) == []
    r2 = rule("jewellery.security.covered_face_entry", c)
    assert (
        run(r2, c, ist(22), 10, 0.5, lambda t: [tr("p1", "person", (0.4, 0.3, 0.5, 0.9), helmet=0.95)]) == []
    )


def test_after_hours_intrusion_fires_once_per_episode_outside_hours():
    c = ctx(z("floor", ZoneKind.GENERIC))
    r = rule("jewellery.security.after_hours_intrusion", c)
    evs = run(r, c, ist(23), 20, 0.5, lambda t: [tr("p1", "person", (0.1, 0.2, 0.2, 0.6))] if t >= 5 else [])
    assert len(evs) == 1
    assert evs[0].severity is Severity.CRITICAL
    assert evs[0].attributes["_t"] == pytest.approx(7.0)  # 2 s sustain


def test_after_hours_intrusion_inactive_during_business_hours():
    c = ctx(z("floor", ZoneKind.GENERIC))
    r = rule("jewellery.security.after_hours_intrusion", c)
    assert run(r, c, ist(12), 30, 0.5, lambda t: [tr("p1", "person", (0.1, 0.2, 0.2, 0.6))]) == []


def test_after_hours_intrusion_active_during_lockdown_emergency():
    c = ctx(z("floor", ZoneKind.GENERIC), lockdown=True)
    r = rule("jewellery.security.after_hours_intrusion", c)
    evs = run(r, c, ist(12), 10, 0.5, lambda t: [tr("p1", "person", (0.1, 0.2, 0.2, 0.6))])
    assert len(evs) == 1 and evs[0].attributes["lockdown"] is True


def test_after_hours_intrusion_ignores_tiny_reflections():
    c = ctx()
    r = rule("jewellery.security.after_hours_intrusion", c)
    assert run(r, c, ist(23), 10, 0.5, lambda t: [tr("p1", "person", (0.1, 0.2, 0.11, 0.21))]) == []


def _safe_ctx():
    return ctx(
        z("safe_room", ZoneKind.SAFE, FULL, "s1"),
        z("safe_door", ZoneKind.SAFE_DOOR, ((0.7, 0.1), (0.9, 0.1), (0.9, 0.5), (0.7, 0.5)), "s1"),
    )


def test_safe_opening_logged_as_info_for_staff_in_hours():
    c = _safe_ctx()
    r = rule("jewellery.security.safe_opening", c)
    seq = ["closed", "closed", "open", "open"]
    evs = run(
        r,
        c,
        ist(11),
        3,
        1,
        lambda t: (
            [tr("p1", "person", (0.6, 0.2, 0.7, 0.9), staff_id="s-42")],
            {"door_state": {"safe_door": seq[int(t)]}},
        ),
    )
    assert len(evs) == 1
    assert evs[0].severity is Severity.INFO
    assert evs[0].attributes["staff_ids"] == ["s-42"]
    assert evs[0].bypass_suppression is True


def test_safe_opening_alerts_outside_hours_or_unidentified():
    c = _safe_ctx()
    r = rule("jewellery.security.safe_opening", c)
    seq = ["closed", "open"]
    evs = run(
        r,
        c,
        ist(23),
        1,
        1,
        lambda t: ([tr("p1", "person", (0.6, 0.2, 0.7, 0.9))], {"door_state": {"safe_door": seq[int(t)]}}),
    )
    assert len(evs) == 1 and evs[0].severity is Severity.HIGH
    assert set(evs[0].attributes["alert_reasons"]) == {"outside_allowed_hours", "no_authorised_staff"}


def test_crowd_distraction_requires_crowd_few_staff_and_rapid_movement():
    c = counter_ctx()
    r = rule("jewellery.security.crowd_distraction", c)

    def frame(t):
        fast = (0.3, 0.0) if t >= 2 else (0.0, 0.0)
        return [
            tr("s1", "person", STAFF_BOX),
            tr("c1", "person", (0.25, 0.72, 0.35, 0.99), velocity=fast),
            tr("c2", "person", (0.45, 0.72, 0.55, 0.99), velocity=fast),
            tr("c3", "person", (0.65, 0.72, 0.75, 0.99), velocity=fast),
        ]

    evs = run(r, c, ist(12), 10, 0.5, frame)
    assert len(evs) == 1 and evs[0].attributes["customers"] == 3
    # two staff present => no alert
    r2 = rule("jewellery.security.crowd_distraction", c)
    evs2 = run(r2, c, ist(12), 10, 0.5, lambda t: [*frame(t), tr("s2", "person", (0.6, 0.05, 0.7, 0.38))])
    assert evs2 == []


# ------------------------------------------------------------------ counter
def test_tray_out_too_long_fires_after_n_minutes_with_occlusion_gaps():
    c = counter_ctx()
    r = rule("jewellery.counter.tray_out_too_long", c, thresholds={"max_minutes": 2})
    # tray occluded for 10 s every minute (gap tolerance 20 s)
    evs = run(r, c, ist(12), 200, 1, lambda t: [] if int(t) % 60 >= 50 else [tr("t1", "tray", TRAY_BOX)])
    assert len(evs) == 1
    assert evs[0].attributes["duration_s"] >= 120


def test_tray_out_too_long_resets_when_tray_returned():
    c = counter_ctx()
    r = rule("jewellery.counter.tray_out_too_long", c, thresholds={"max_minutes": 2})
    evs = run(r, c, ist(12), 300, 1, lambda t: [tr("t1", "tray", TRAY_BOX)] if (t % 100) < 70 else [])
    assert evs == []


def test_customer_alone_with_open_tray():
    c = counter_ctx()
    r = rule("jewellery.counter.customer_alone_with_tray", c, thresholds={"max_alone_s": 5})

    def frame(t):
        ts = [tr("t1", "tray", TRAY_BOX), tr("c1", "person", CUST_BOX)]
        if t < 10:
            ts.append(tr("s1", "person", STAFF_BOX))
        return ts

    evs = run(r, c, ist(12), 30, 0.5, frame)
    assert len(evs) == 1
    assert evs[0].attributes["_t"] == pytest.approx(15.0)


def test_customer_alone_not_triggered_when_face_matched_staff_on_customer_side():
    c = counter_ctx()
    r = rule("jewellery.counter.customer_alone_with_tray", c, thresholds={"max_alone_s": 5})
    evs = run(
        r,
        c,
        ist(12),
        30,
        1,
        lambda t: [tr("t1", "tray", TRAY_BOX), tr("x", "person", CUST_BOX, staff_id="s1")],
    )
    assert evs == []


def test_counter_unattended_only_during_business_hours():
    c = counter_ctx()
    r = rule("jewellery.counter.counter_unattended", c, thresholds={"max_empty_minutes": 1})
    evs = run(r, c, ist(12), 200, 5, lambda t: [tr("s1", "person", STAFF_BOX)] if t < 30 else [])
    assert len(evs) == 1 and evs[0].severity is Severity.MEDIUM
    r2 = rule("jewellery.counter.counter_unattended", c, thresholds={"max_empty_minutes": 1})
    assert run(r2, c, ist(22), 200, 5, lambda t: []) == []


def test_tray_count_balanced_session_info_and_mismatch_alert():
    # trays move downwards (towards the customer) when taken out => in_direction=-1 for this drawing
    line = z("tray_line", ZoneKind.LINE, ((0.2, 0.42), (0.8, 0.42)), in_direction=-1)
    c = ctx(z("counter", ZoneKind.COUNTER, COUNTER), line)
    r = rule("jewellery.counter.tray_count", c, thresholds={"close_after_s": 30})

    def move(tid, t, t0, up):  # tray crossing the line at y=0.42 between t0 and t0+2
        if t < t0 or t > t0 + 60:
            return None
        frac = min(max((t - t0) / 2, 0), 1)
        y = 0.3 + 0.25 * frac if up else 0.55 - 0.25 * frac
        return tr(tid, "tray", (0.4, y, 0.5, y + 0.05))

    def frame(t):  # two trays out at 0 and 5 s; one returned at 40 s
        out = [move("a", t, 0, True), move("b", t, 5, True)]
        ret = move("a2", t, 40, False)
        out = [x for x in out if x is not None and t < 40] + ([ret] if ret else [])
        return out

    evs = run(r, c, ist(12), 200, 0.5, frame)
    assert len(evs) == 1
    e = evs[0]
    assert e.attributes["trays_out"] == 2 and e.attributes["trays_in"] == 1
    assert e.attributes["outcome"] == "mismatch" and e.severity is Severity.HIGH


def test_tray_count_without_line_uses_counter_presence():
    c = ctx(z("counter", ZoneKind.COUNTER, COUNTER))
    r = rule("jewellery.counter.tray_count", c, thresholds={"close_after_s": 20, "lost_s": 5})
    evs = run(r, c, ist(12), 120, 1, lambda t: [tr("t1", "tray", TRAY_BOX)] if t < 30 else [])
    assert len(evs) == 1 and evs[0].attributes["outcome"] == "balanced" and evs[0].severity is Severity.INFO


def _kps(wrist, hip=(0.5, 0.75), shoulder=(0.5, 0.45)):
    k = [(0.0, 0.0, 0.0)] * 17
    k[5] = k[6] = (*shoulder, 0.9)
    k[11] = k[12] = (*hip, 0.9)
    k[9] = k[10] = (*wrist, 0.9)
    return k


def test_item_swap_suspicion_behind_flag_and_always_verified():
    c = counter_ctx()
    pattern = lambda t: [  # noqa: E731
        tr("t1", "tray", TRAY_BOX),
        tr("c1", "person", CUST_BOX, keypoints=_kps((0.47, 0.5) if t < 2 else (0.5, 0.76))),
    ]
    off = rule("jewellery.counter.item_swap_suspicion", c)
    assert run(off, c, ist(12), 5, 0.5, pattern) == []
    c.flags["item_swap_v2"] = True
    on = rule("jewellery.counter.item_swap_suspicion", c)
    evs = run(on, c, ist(12), 5, 0.5, pattern)
    assert len(evs) == 1
    assert evs[0].require_verification is True
    assert evs[0].attributes["pattern"] == "tray_to_pocket"


# ------------------------------------------------------------------ staff
def test_phone_use_by_staff_member_with_phone_detection():
    c = counter_ctx()
    r = rule("jewellery.staff.phone_use", c, thresholds={"min_duration_s": 10})
    evs = run(
        r,
        c,
        ist(12),
        30,
        1,
        lambda t: [tr("s1", "person", STAFF_BOX), tr("ph", "phone", (0.45, 0.15, 0.48, 0.2))],
    )
    assert len(evs) == 1 and evs[0].severity is Severity.LOW


def test_phone_use_classifier_attribute_path_and_customer_ignored():
    c = counter_ctx()
    r = rule("jewellery.staff.phone_use", c, thresholds={"min_duration_s": 5})
    evs = run(r, c, ist(12), 20, 1, lambda t: [tr("s1", "person", STAFF_BOX, phone_in_hand=0.8)])
    assert len(evs) == 1
    r2 = rule("jewellery.staff.phone_use", c, thresholds={"min_duration_s": 5})
    assert run(r2, c, ist(12), 20, 1, lambda t: [tr("c1", "person", CUST_BOX, phone_in_hand=0.9)]) == []


def test_staff_absence_for_named_staff():
    c = counter_ctx()
    r = rule(
        "jewellery.staff.staff_absence", c, thresholds={"staff_ids": ["s1", "s2"], "max_absent_minutes": 1}
    )
    evs = run(r, c, ist(12), 120, 5, lambda t: [tr("p", "person", STAFF_BOX, staff_id="s1")])
    assert [e.attributes["staff_id"] for e in evs] == ["s2"]


def test_face_attendance_in_and_out_records_only_for_matched_staff():
    c = ctx()
    r = rule("jewellery.staff.face_attendance", c, thresholds={"session_gap_s": 60})

    def frame(t):
        out = [tr("anon", "person", (0.1, 0.1, 0.2, 0.5))]  # unmatched face: never recorded
        if t < 30:
            out.append(tr("p1", "person", STAFF_BOX, staff_id="s7", face_similarity=0.6))
        return out

    evs = run(r, c, ist(10), 200, 5, frame)
    assert [(e.attributes["staff_id"], e.attributes["direction"]) for e in evs] == [
        ("s7", "in"),
        ("s7", "out"),
    ]
    assert all(e.severity is Severity.INFO for e in evs)
    assert all("embedding" not in e.attributes for e in evs)


def test_workshop_zone_violation_unauthorised_person():
    c = ctx(z("ws", ZoneKind.WORKSHOP))
    r = rule("jewellery.staff.workshop_zone_violation", c, thresholds={"authorised_staff_ids": ["k1"]})
    evs = run(
        r,
        c,
        ist(12),
        30,
        1,
        lambda t: [tr("a", "person", STAFF_BOX, staff_id="k1"), tr("b", "person", CUST_BOX)],
    )
    assert len(evs) == 1 and evs[0].objects[0].track_id == "b"


# ------------------------------------------------------------------ sales
def test_footfall_hourly_counts_from_line_crossings():
    line = z("door_line", ZoneKind.LINE, ((0.0, 0.5), (1.0, 0.5)), in_direction=-1)  # downwards = in
    c = ctx(line)
    r = rule("jewellery.sales.footfall", c)

    def frame(t):  # every 60 s a visitor walks downwards across the line (in), one walks out at 120 s
        tracks = []
        k = int(t // 60)
        frac = (t % 60) / 10
        if frac <= 1:
            y = 0.3 + 0.4 * frac
            tracks.append(tr(f"in{k}", "person", (0.4, y - 0.2, 0.5, y)))
            if k == 2:
                tracks.append(tr("out", "person", (0.6, 0.5 - 0.2 * frac, 0.7, 0.7 - 0.4 * frac)))
        return tracks

    evs = run(r, c, ist(10, 55), 600, 1, frame)
    assert len(evs) == 1
    e = evs[0]
    assert e.attributes["hour_start_local"].startswith("2026-12-01T10:00:00+05:30")
    assert e.attributes["in"] == 5 and e.attributes["out"] == 1


def test_counter_dwell_sessions_for_customers_only():
    c = counter_ctx()
    r = rule("jewellery.sales.counter_dwell", c, thresholds={"min_dwell_s": 20})

    def frame(t):
        out = [tr("s1", "person", CUST_BOX, staff_id="s1")]
        if 10 <= t < 50:
            out.append(tr("v1", "person", CUST_BOX))
        if 60 <= t < 65:
            out.append(tr("v2", "person", CUST_BOX))  # too short
        return out

    evs = run(r, c, ist(12), 100, 1, frame)
    assert len(evs) == 1
    assert evs[0].attributes["visitor_track"] == "v1"
    assert 38 <= evs[0].attributes["dwell_s"] <= 40


def test_rule_config_validation_rejects_bad_thresholds_and_unknown_zone():
    c = counter_ctx()
    with pytest.raises(RuleConfigError):
        rule("jewellery.counter.tray_out_too_long", c, thresholds={"max_minutes": -1})
    with pytest.raises(RuleConfigError):
        rule("jewellery.counter.tray_out_too_long", c, thresholds={"nonsense": 1})
    with pytest.raises(RuleConfigError):
        rule("jewellery.counter.tray_out_too_long", c, zone_ids=["missing"])


def test_V06_night_profile_thresholds_override_day():
    c = ctx(z("door", ZoneKind.DOOR))
    r = rule(
        "jewellery.security.covered_face_entry",
        c,
        thresholds={"min_score": 0.6},
        profile_thresholds={"night": {"min_score": 0.95}},
        schedule_mode="always",
    )
    p = tr("p1", "person", (0.4, 0.3, 0.5, 0.9), helmet=0.8)
    day = [r.evaluate(obs(ist(19) + timedelta(seconds=i), p, profile="day"), c) for i in range(4)]
    assert sum(len(x) for x in day) == 1
    r2 = rule(
        "jewellery.security.covered_face_entry",
        c,
        thresholds={"min_score": 0.6},
        profile_thresholds={"night": {"min_score": 0.95}},
        schedule_mode="always",
    )
    night = [r2.evaluate(obs(ist(19) + timedelta(seconds=i), p, profile="night"), c) for i in range(4)]
    assert sum(len(x) for x in night) == 0
