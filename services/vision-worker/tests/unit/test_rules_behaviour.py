"""Cross-vertical behaviour rules: loitering / recce (BL-12), object left / removed (BL-44),
man-down and fight (BL-28), crowding, queue length (BL-26), headcount (BL-29), watchman (BL-22)."""

from __future__ import annotations

from tests.helpers import ctx, ist, obs, rule, run, tr, z
from vision_worker.domain import Severity
from vision_worker.geometry import ZoneKind
from vision_worker.rules.base import RULES, resolve_rule

LEFT = ((0.0, 0.0), (0.5, 0.0), (0.5, 1.0), (0.0, 1.0))
RIGHT = ((0.5, 0.0), (1.0, 0.0), (1.0, 1.0), (0.5, 1.0))
UP = (0.40, 0.30, 0.48, 0.70)  # upright person (pixel aspect 16:9 -> ratio ~0.36)
LYING = (0.30, 0.60, 0.60, 0.72)  # lying person (ratio ~4.4)


def test_all_backlog_rules_registered_and_companions_resolve():
    for rid in (
        "platform.security.loitering",
        "platform.security.object_left",
        "platform.security.object_removed",
        "platform.safety.man_down",
        "platform.safety.fight",
        "platform.safety.crowding",
        "platform.ops.queue_length",
        "platform.ops.zone_headcount",
        "platform.security.guard_post_empty",
        "platform.security.guard_inactive",
        "platform.security.patrol_missed",
    ):
        assert rid in RULES and resolve_rule(rid) is RULES[rid]
    assert "platform.ops.queue_summary" in RULES["platform.ops.queue_length"].companion_rule_ids


# ------------------------------------------------------------------ loitering / recce
def test_loitering_dwell_info_in_business_hours():
    c = ctx(z("door", ZoneKind.DOOR))
    r = rule("platform.security.loitering", c)
    out = run(r, c, ist(12), 200, 1.0, lambda t: [tr("p1", "person", UP)])
    dwell = [x for x in out if x.attributes["kind"] == "dwell"]
    assert len(dwell) == 1 and dwell[0].severity is Severity.INFO
    assert dwell[0].attributes["_t"] >= 180 and dwell[0].attributes["armed"] is False


def test_loitering_armed_is_faster_and_high():
    c = ctx(z("out", ZoneKind.OUTSIDE))
    r = rule("platform.security.loitering", c)
    out = run(r, c, ist(23), 90, 1.0, lambda t: [tr("p1", "person", UP)])
    assert len(out) == 1 and out[0].severity is Severity.HIGH and out[0].attributes["_t"] == 60
    assert r.always_verify is True


def test_loitering_explicit_arm_during_business_hours():
    c = ctx(z("door", ZoneKind.DOOR), armed=True)
    r = rule("platform.security.loitering", c)
    out = run(r, c, ist(12), 70, 1.0, lambda t: [tr("p1", "person", UP)])
    assert out and out[0].severity is Severity.HIGH


def test_loitering_repeat_appearance_from_reentry_descriptor():
    c = ctx(z("door", ZoneKind.DOOR))
    r = rule("platform.security.loitering", c)
    out = run(r, c, ist(12), 3, 1.0, lambda t: [tr("p9", "person", UP, appearance_visits=3)])
    kinds = [x.attributes["kind"] for x in out]
    assert kinds == ["repeat_appearance"] and out[0].attributes["passes"] == 3


def test_loitering_repeat_entries_same_track_but_not_distinct_people():
    c = ctx(z("door", ZoneKind.DOOR, LEFT))
    r = rule("platform.security.loitering", c)
    inside, outside = (0.1, 0.3, 0.2, 0.7), (0.7, 0.3, 0.8, 0.7)

    def same(t):  # the same track walks in and out every 10 s
        return [tr("p1", "person", inside if int(t // 10) % 2 == 0 else outside)]

    out = run(r, c, ist(12), 60, 1.0, same)
    assert [x.attributes["kind"] for x in out] == ["repeat_entries"]
    r2 = rule("platform.security.loitering", c)
    out2 = run(r2, c, ist(12), 60, 1.0, lambda t: [tr(f"p{int(t // 10)}", "person", inside)])
    assert [x for x in out2 if x.attributes["kind"] == "repeat_entries"] == []


def test_loitering_stopped_two_wheeler_in_front_of_shop():
    c = ctx(z("out", ZoneKind.OUTSIDE))
    r = rule("platform.security.loitering", c, thresholds={"vehicle_dwell_s": 120})
    out = run(r, c, ist(23), 150, 2.0, lambda t: [tr("b1", "motorcycle", (0.2, 0.5, 0.3, 0.7))])
    assert [x.attributes["kind"] for x in out] == ["vehicle_stopped"]
    r2 = rule("platform.security.loitering", c, thresholds={"vehicle_dwell_s": 120})
    moving = run(
        r2, c, ist(23), 150, 2.0, lambda t: [tr("b1", "motorcycle", (0.2, 0.5, 0.3, 0.7), velocity=(0.05, 0))]
    )
    assert moving == []


def test_loitering_requires_zones():
    c = ctx()
    r = rule("platform.security.loitering", c)
    assert run(r, c, ist(23), 120, 1.0, lambda t: [tr("p1", "person", UP)]) == []


# ------------------------------------------------------------------ object left / removed
def test_object_left_unattended_bag():
    c = ctx(z("hall", ZoneKind.GENERIC))
    r = rule("platform.security.object_left", c, thresholds={"min_stationary_s": 20, "unattended_s": 10})
    bag = (0.70, 0.80, 0.74, 0.86)

    def frames(t):
        tracks = [tr("bag1", "bag", bag)]
        if t < 15:  # owner standing next to it, then walks away
            tracks.append(tr("p1", "person", (0.66, 0.5, 0.72, 0.86)))
        return tracks

    out = run(r, c, ist(12), 60, 1.0, frames)
    assert len(out) == 1 and out[0].attributes["object_class"] == "bag"
    assert out[0].severity is Severity.MEDIUM


def test_object_left_attended_bag_never_fires_and_armed_is_high():
    c = ctx()
    r = rule("platform.security.object_left", c, thresholds={"min_stationary_s": 5, "unattended_s": 5})
    bag = (0.70, 0.80, 0.74, 0.86)
    owner = tr("p1", "person", (0.66, 0.5, 0.72, 0.86))
    assert run(r, c, ist(12), 60, 1.0, lambda t: [tr("bag1", "bag", bag), owner]) == []
    r2 = rule("platform.security.object_left", c, thresholds={"min_stationary_s": 5, "unattended_s": 5})
    out = run(r2, c, ist(23), 30, 1.0, lambda t: [tr("bag1", "suitcase", bag)])
    assert out and out[0].severity is Severity.HIGH and out[0].attributes["armed"] is True


def _removed_frames(diff_fn, occluded=False):
    return lambda t: ([], {"roi_change": {"disp": {"diff": diff_fn(t), "occluded": occluded}}})


def test_object_removed_after_hours_background_change():
    c = ctx(z("disp", ZoneKind.DISPLAY))
    r = rule("platform.security.object_removed", c)
    out = run(r, c, ist(23), 60, 1.0, _removed_frames(lambda t: 2.0 if t < 10 else 35.0))
    assert len(out) == 1 and out[0].attributes["change_score"] == 35.0
    assert out[0].severity is Severity.HIGH


def test_object_removed_ignores_occlusion_and_business_hours():
    c = ctx(z("disp", ZoneKind.DISPLAY))
    r = rule("platform.security.object_removed", c)
    assert run(r, c, ist(23), 60, 1.0, _removed_frames(lambda t: 40.0, occluded=True)) == []
    r2 = rule("platform.security.object_removed", c)
    assert run(r2, c, ist(12), 60, 1.0, _removed_frames(lambda t: 40.0)) == []


def test_object_removed_rearms_after_clearing():
    c = ctx(z("disp", ZoneKind.DISPLAY))
    r = rule("platform.security.object_removed", c, thresholds={"clear_s": 20})
    pattern = lambda t: 30.0 if t < 40 or t >= 100 else 1.0  # noqa: E731
    out = run(r, c, ist(23), 140, 1.0, _removed_frames(pattern))
    assert len(out) == 2


# ------------------------------------------------------------------ man down / fight
def test_man_down_fall_then_still():
    c = ctx()
    r = rule("platform.safety.man_down", c, thresholds={"still_s": 10})
    out = run(r, c, ist(14), 30, 0.5, lambda t: [tr("p1", "person", UP if t < 5 else LYING)])
    assert len(out) == 1 and out[0].severity is Severity.CRITICAL
    assert out[0].attributes["fall_detected"] is True and out[0].attributes["posture_source"] == "bbox"


def test_man_down_lying_without_fall_ignored_unless_configured():
    c = ctx()
    r = rule("platform.safety.man_down", c, thresholds={"still_s": 10})
    assert run(r, c, ist(14), 30, 0.5, lambda t: [tr("p1", "person", LYING)]) == []
    r2 = rule("platform.safety.man_down", c, thresholds={"still_s": 10, "require_fall": False})
    out = run(r2, c, ist(14), 30, 0.5, lambda t: [tr("p1", "person", LYING)])
    assert len(out) == 1 and out[0].attributes["fall_detected"] is False


def test_man_down_getting_up_cancels():
    c = ctx()
    r = rule("platform.safety.man_down", c, thresholds={"still_s": 10})
    out = run(r, c, ist(14), 30, 0.5, lambda t: [tr("p1", "person", LYING if 3 <= t < 8 else UP)])
    assert out == []


def test_man_down_uses_pose_keypoints_when_present():
    c = ctx()
    r = rule("platform.safety.man_down", c, thresholds={"still_s": 4})

    def kps(lying):
        pts = [[0.5, 0.3, 0.9]] * 17
        if lying:  # shoulders and hips side by side horizontally
            pts[5], pts[6], pts[11], pts[12] = (
                [0.3, 0.6, 0.9],
                [0.3, 0.62, 0.9],
                [0.5, 0.6, 0.9],
                [0.5, 0.62, 0.9],
            )
        else:
            pts[5], pts[6], pts[11], pts[12] = (
                [0.44, 0.35, 0.9],
                [0.46, 0.35, 0.9],
                [0.44, 0.5, 0.9],
                [0.46, 0.5, 0.9],
            )
        return pts

    box = (0.40, 0.30, 0.48, 0.70)  # bbox stays upright-looking: posture must come from pose
    out = run(r, c, ist(14), 15, 0.5, lambda t: [tr("p1", "person", box, keypoints=kps(t >= 3))])
    assert len(out) == 1 and out[0].attributes["posture_source"] == "pose"
    assert "body_pose" in RULES["platform.safety.man_down"].needs


def test_fight_needs_two_fast_close_people_and_asks_the_vlm():
    c = ctx()
    r = rule("platform.safety.fight", c)
    a = tr("a", "person", (0.40, 0.3, 0.46, 0.7), velocity=(0.12, 0.0))
    b = tr("b", "person", (0.45, 0.3, 0.51, 0.7), velocity=(-0.1, 0.05))
    out = run(r, c, ist(14), 6, 0.5, lambda t: [a, b])
    assert len(out) == 1 and out[0].verify_question and out[0].attributes["people"] == 2
    r2 = rule("platform.safety.fight", c)
    slow = [tr("a", "person", a.bbox), tr("b", "person", b.bbox)]
    assert run(r2, c, ist(14), 6, 0.5, lambda t: slow) == []


# ------------------------------------------------------------------ crowding / queue / headcount
def _people(n, x0=0.05):
    return [tr(f"p{i}", "person", (x0 + 0.04 * i, 0.4, x0 + 0.04 * i + 0.03, 0.8)) for i in range(n)]


def test_crowding_over_limit_for_duration():
    c = ctx()
    r = rule("platform.safety.crowding", c, thresholds={"max_people": 5, "min_duration_s": 10})
    out = run(r, c, ist(14), 30, 1.0, lambda t: _people(7 if t >= 5 else 3))
    assert len(out) == 1 and out[0].attributes["people"] == 7 and out[0].attributes["_t"] == 15


def test_crowding_excludes_staff_when_configured():
    c = ctx()
    r = rule(
        "platform.safety.crowding",
        c,
        thresholds={"max_people": 5, "min_duration_s": 5, "exclude_staff": True},
    )
    staff = [
        tr(f"s{i}", "person", (0.6 + 0.03 * i, 0.4, 0.62 + 0.03 * i, 0.8), staff_id=f"st{i}")
        for i in range(4)
    ]
    assert run(r, c, ist(14), 20, 1.0, lambda t: _people(3) + staff) == []


def test_queue_length_alert_and_summary_companion():
    c = ctx(z("q", ZoneKind.QUEUE))
    r = rule(
        "platform.ops.queue_length",
        c,
        thresholds={"max_count": 4, "min_duration_s": 60, "summary_every_s": 120, "classes": ["person"]},
    )
    out = run(r, c, ist(14), 130, 1.0, lambda t: _people(5 if t < 100 else 1))
    alerts = [x for x in out if x.rule_id == "platform.ops.queue_length"]
    summaries = [x for x in out if x.rule_id == "platform.ops.queue_summary"]
    assert len(alerts) == 1 and alerts[0].attributes["count"] == 5
    assert len(summaries) == 1 and summaries[0].severity is Severity.INFO
    s = summaries[0].attributes
    assert s["peak_count"] == 5 and 3.0 < s["avg_count"] <= 5.0 and s["completed_waits"] >= 4


def test_zone_headcount_interval_records():
    c = ctx(z("floor", ZoneKind.GENERIC))
    r = rule("platform.ops.zone_headcount", c, thresholds={"interval_minutes": 15})
    out = run(r, c, ist(14, 10), 14 * 60, 10.0, lambda t: _people(2 if t < 120 else 4))
    assert len(out) == 1  # 14:10 -> 14:15 boundary
    a = out[0].attributes
    assert (
        a["peak"] == 4
        and a["interval_minutes"] == 15
        and a["interval_start_local"].startswith("2026-12-01T14:00")
    )


# ------------------------------------------------------------------ night watchman
def test_guard_post_empty_after_hours():
    c = ctx(z("g", ZoneKind.GUARD, LEFT))
    r = rule("platform.security.guard_post_empty", c, thresholds={"empty_minutes": 5})
    guard = tr("w", "person", (0.1, 0.3, 0.2, 0.7))
    out = run(r, c, ist(23), 600, 10.0, lambda t: [guard] if t < 60 else [])
    assert len(out) == 1 and out[0].attributes["empty_s"] >= 300


def test_guard_inactive_motionless_is_owner_only_and_verified():
    c = ctx(z("g", ZoneKind.GUARD, LEFT))
    r = rule("platform.security.guard_inactive", c, thresholds={"still_minutes": 2})
    out = run(r, c, ist(2), 200, 5.0, lambda t: [tr("w", "person", (0.1, 0.3, 0.2, 0.7))])
    assert len(out) == 1 and out[0].attributes["notify"] == "owner_only" and out[0].verify_question


def test_patrol_round_record_and_missed_checkpoint():
    c = ctx(z("cp1", ZoneKind.CHECKPOINT, LEFT), z("cp2", ZoneKind.CHECKPOINT, RIGHT))
    r = rule("platform.security.patrol_missed", c, thresholds={"round_minutes": 10, "visit_s": 5})
    guard = tr("w", "person", (0.1, 0.3, 0.2, 0.7))  # only visits checkpoint 1
    out = run(r, c, ist(1), 610, 5.0, lambda t: [guard] if 100 <= t < 130 else [])
    missed = [x for x in out if x.rule_id == "platform.security.patrol_missed"]
    rounds = [x for x in out if x.rule_id == "platform.security.patrol_round"]
    assert [x.zone_ids for x in missed] == [["cp2"]]
    assert len(rounds) == 1 and rounds[0].attributes["compliance"] == 0.5
    assert rounds[0].attributes["visited"] == ["cp1"]


def test_companion_rejects_undeclared_rule_id():
    c = ctx()
    r = rule("platform.safety.crowding", c)
    cand = r.candidate(obs(ist(12)), confidence=0.5)
    try:
        r.companion(cand, "platform.ops.not_declared")
    except ValueError:
        pass
    else:  # pragma: no cover
        raise AssertionError("undeclared companion id accepted")
