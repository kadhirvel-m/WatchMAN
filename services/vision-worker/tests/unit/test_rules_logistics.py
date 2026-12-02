"""Logistics + platform packs with synthetic tracked-object sequences."""

from __future__ import annotations

from datetime import timedelta

from tests.helpers import ctx, ist, obs, rule, run, tr, z
from vision_worker.domain import Severity
from vision_worker.geometry import ZoneKind
from vision_worker.rules.base import RULES, GateSightings, RuleConfig
from vision_worker.rules.engine import build_rules

GATE_LINE = ((0.0, 0.6), (1.0, 0.6))
DOCK = ((0.1, 0.1), (0.6, 0.1), (0.6, 0.9), (0.1, 0.9))
ACT = ((0.6, 0.1), (0.95, 0.1), (0.95, 0.9), (0.6, 0.9))


def truck_path(tid, t, t0, down=True, plate=None, cls="truck"):
    """Truck foot point crosses y=0.6 between t0 and t0+4 s."""
    if t < t0 or t > t0 + 8:
        return None
    f = min((t - t0) / 4, 1.0)
    y2 = 0.4 + 0.4 * f if down else 0.8 - 0.4 * f
    attrs = {"plate": plate, "plate_confidence": 0.9} if plate else {}
    return tr(tid, cls, (0.3, y2 - 0.3, 0.6, y2), **attrs)


def test_R9_gate_emits_raw_plate_seen_sightings_without_pairing():
    """Contract v1.1 R9: the worker emits raw sightings; the gateway pairs entry/exit."""
    c = ctx(z("gate", ZoneKind.LINE, GATE_LINE, in_direction=-1))  # downward = entry
    r = rule("logistics.gate.plate_seen", c)

    def frame(t):
        out = [truck_path("v1", t, 0, True, "TN01AB1234"), truck_path("v2", t, 3600, False, "TN01AB1234")]
        return [x for x in out if x]

    evs = run(r, c, ist(9), 3620, 1, frame)
    assert [e.rule_id for e in evs] == ["logistics.gate.plate_seen"] * 2
    assert [e.attributes["direction"] for e in evs] == ["entry", "exit"]
    assert evs[0].attributes["plate"] == "TN01AB1234"
    assert evs[0].attributes["gate_zone_id"] == "gate"
    assert evs[0].attributes["seen_at"].endswith("Z")
    for e in evs:  # no visit ledger in the worker any more
        assert "paired" not in e.attributes and "time_on_site_s" not in e.attributes
    assert evs[0].severity is Severity.INFO
    assert [s[1] for s in c.gate_sightings.entries] == ["TN01AB1234"]  # entries only


def test_gate_waits_for_plate_then_emits_unknown_plate_when_ocr_fails():
    c = ctx(z("gate", ZoneKind.LINE, GATE_LINE, in_direction=-1))
    r = rule("logistics.gate.plate_seen", c, thresholds={"plate_wait_s": 5})
    evs = run(r, c, ist(9), 30, 1, lambda t: [x for x in [truck_path("v1", t, 0, True)] if x])
    assert len(evs) == 1 and evs[0].attributes["plate"] is None
    assert c.gate_sightings.entries == []


def test_R9_detention_moved_to_gateway_and_legacy_rule_id_aliased():
    assert "logistics.gate.detention" not in RULES
    assert "logistics.gate.vehicle_movement" not in RULES
    c = ctx(z("gate", ZoneKind.LINE, GATE_LINE, in_direction=-1))
    rules = build_rules(c, [RuleConfig(rule_id="logistics.gate.vehicle_movement")])
    assert any(r.rule_id == "logistics.gate.plate_seen" for r in rules)


def test_unknown_vehicle_against_expected_list():
    c = ctx(expected_plates=frozenset({"TN01AB1234"}))
    r = rule("logistics.gate.unknown_vehicle", c)
    c.gate_sightings.record_entry("TN01AB1234", ist(9).timestamp(), c.camera_id)
    c.gate_sightings.record_entry("KA05MN4321", ist(9).timestamp() + 1, c.camera_id)
    evs = r.evaluate(obs(ist(9) + timedelta(seconds=2)), c)
    assert [e.attributes["plate"] for e in evs] == ["KA05MN4321"]
    assert r.evaluate(obs(ist(9) + timedelta(seconds=3)), c) == []  # cursor advanced


def test_unknown_vehicle_silent_without_expected_list():
    c = ctx()
    r = rule("logistics.gate.unknown_vehicle", c)
    c.gate_sightings.record_entry("KA05MN4321", ist(9).timestamp(), c.camera_id)
    assert r.evaluate(obs(ist(9, 1)), c) == []


def test_gate_sightings_bounded():
    s = GateSightings()
    for i in range(GateSightings.MAX + 10):
        s.record_entry(f"P{i}", float(i), "c")
    assert len(s.entries) <= GateSightings.MAX


def test_dock_occupancy_turnaround_and_exceeded():
    c = ctx(z("dock1", ZoneKind.DOCK, DOCK))
    r = rule(
        "logistics.dock.occupancy",
        c,
        thresholds={"arrive_s": 10, "depart_s": 20, "max_turnaround_minutes": 5},
    )
    evs = run(
        r,
        c,
        ist(10),
        900,
        5,
        lambda t: [tr("t", "truck", (0.15, 0.2, 0.55, 0.85), plate="TN01AB1234")] if 30 <= t < 630 else [],
    )
    assert [e.attributes["state"] for e in evs] == ["occupied", "vacated"]
    assert evs[0].attributes["plate"] == "TN01AB1234"
    assert 590 <= evs[1].attributes["turnaround_s"] <= 600
    assert evs[1].severity is Severity.MEDIUM and evs[1].attributes["turnaround_exceeded"] is True


def test_dock_idle_with_truck_and_no_activity():
    c = ctx(z("dock1", ZoneKind.DOCK, DOCK, "d1"), z("act", ZoneKind.DOCK_ACTIVITY, ACT, "d1"))
    r = rule("logistics.dock.idle_with_truck", c, thresholds={"idle_minutes": 2})

    def frame(t):
        out = [tr("t", "truck", (0.15, 0.2, 0.55, 0.85))]
        if t < 60:
            out.append(tr("w", "person", (0.7, 0.3, 0.75, 0.6), velocity=(0.05, 0.0)))
        return out

    evs = run(r, c, ist(10), 400, 5, frame)
    assert len(evs) == 1
    assert evs[0].attributes["_t"] >= 180


def test_carton_count_line_crossing_load_and_unload():
    c = ctx(z("door", ZoneKind.LINE, ((0.5, 0.0), (0.5, 1.0))))
    r = rule("logistics.dock.carton_count", c, thresholds={"flush_after_idle_s": 30})

    def frame(t):  # 3 cartons move right->left (load), 1 left->right (unload)
        out = []
        for i, t0 in enumerate((0, 10, 20)):
            if t0 <= t <= t0 + 4:
                x = 0.7 - 0.4 * (t - t0) / 4
                out.append(tr(f"c{i}", "carton", (x, 0.5, x + 0.05, 0.55)))
        if 30 <= t <= 34:
            x = 0.3 + 0.4 * (t - 30) / 4
            out.append(tr("u", "carton", (x, 0.5, x + 0.05, 0.55)))
        return out

    evs = run(r, c, ist(10), 120, 0.5, frame)
    assert len(evs) == 1
    a = evs[0].attributes
    assert (a["loaded"], a["unloaded"]) in ((3, 1), (1, 3))
    assert a["loaded"] + a["unloaded"] == 4


def test_ppe_violation_missing_vest_and_unknown_not_alerted():
    c = ctx(z("ppe", ZoneKind.PPE))
    r = rule("logistics.safety.ppe_violation", c)
    evs = run(
        r,
        c,
        ist(10),
        20,
        1,
        lambda t: [
            tr("a", "person", (0.1, 0.2, 0.2, 0.8), hi_vis_vest=0.1, hard_hat=0.9),
            tr("b", "person", (0.3, 0.2, 0.4, 0.8), hi_vis_vest=0.9, hard_hat=0.9),
            tr("c", "person", (0.5, 0.2, 0.6, 0.8)),  # not classified yet
        ],
    )
    assert len(evs) == 1
    assert evs[0].attributes["missing"] == ["hi_vis_vest"]


def test_fire_smoke_k_of_n_voting_critical_and_always_verified():
    c = ctx()
    r = rule("logistics.safety.fire_smoke", c)
    evs = run(r, c, ist(2), 20, 0.5, lambda t: [tr("f", "fire", (0.3, 0.3, 0.4, 0.5), 0.7)] if t >= 5 else [])
    assert len(evs) == 1
    assert evs[0].severity is Severity.CRITICAL and evs[0].require_verification is True


def test_fire_smoke_sporadic_and_ignored_zone_do_not_fire():
    lamp = z("lamp", ZoneKind.GENERIC, ((0.8, 0.0), (1.0, 0.0), (1.0, 0.3), (0.8, 0.3)))
    c = ctx(lamp)
    r = rule("logistics.safety.fire_smoke", c, thresholds={"ignore_zone_ids": ["lamp"]})
    evs = run(
        r,
        c,
        ist(2),
        60,
        0.5,
        lambda t: [
            tr("lamp", "fire", (0.85, 0.1, 0.9, 0.2), 0.9),
            *([tr("x", "smoke", (0.3, 0.3, 0.4, 0.5), 0.6)] if int(t * 2) % 10 == 0 else []),
        ],
    )
    assert evs == []


def test_logistics_intrusion_high_outside_hours():
    c = ctx()
    r = rule("logistics.safety.intrusion", c)
    evs = run(r, c, ist(2), 10, 0.5, lambda t: [tr("p", "person", (0.1, 0.2, 0.2, 0.6))])
    assert len(evs) == 1 and evs[0].severity is Severity.HIGH and evs[0].pack == "logistics.safety"


def test_idle_labour_stationary_person():
    c = ctx()
    r = rule("logistics.safety.idle_labour", c, thresholds={"idle_minutes": 1})
    evs = run(
        r,
        c,
        ist(11),
        120,
        5,
        lambda t: [
            tr("idle", "person", (0.1, 0.2, 0.2, 0.6)),
            tr("busy", "person", (0.5, 0.2, 0.6, 0.6), velocity=(0.05, 0.0)),
        ],
    )
    assert [e.objects[0].track_id for e in evs] == ["idle"]


def test_unauthorised_zone_allows_authorised_staff():
    c = ctx(z("cash", ZoneKind.RESTRICTED))
    r = rule("logistics.safety.unauthorised_zone", c, thresholds={"authorised_staff_ids": ["s1"]})
    evs = run(
        r,
        c,
        ist(11),
        10,
        1,
        lambda t: [
            tr("a", "person", (0.1, 0.2, 0.2, 0.6), staff_id="s1"),
            tr("b", "person", (0.5, 0.2, 0.6, 0.6)),
        ],
    )
    assert [e.objects[0].track_id for e in evs] == ["b"]


def test_forklift_pedestrian_proximity_only_when_forklift_moving():
    c = ctx()
    r = rule("logistics.safety.forklift_proximity", c)
    person = tr("p", "person", (0.5, 0.4, 0.56, 0.8))
    evs = run(
        r,
        c,
        ist(11),
        3,
        0.5,
        lambda t: [tr("f", "forklift", (0.3, 0.5, 0.48, 0.8), velocity=(0.05, 0)), person],
    )
    assert len(evs) == 1 and evs[0].attributes["distance_person_heights"] < 0.8
    r2 = rule("logistics.safety.forklift_proximity", c)
    assert run(r2, c, ist(11), 3, 0.5, lambda t: [tr("f", "forklift", (0.3, 0.5, 0.48, 0.8)), person]) == []


# ------------------------------------------------------------------ platform
def test_V05_camera_tamper_persists_before_alert_and_rearms():
    c = ctx()
    r = rule("platform.health.camera_tamper", c, thresholds={"persist_s": 10, "clear_s": 30})

    def frame(t):
        bad = 0 <= t < 60 or 200 <= t < 260
        return [], {"tamper": {"status": "black" if bad else "ok", "luma": 3.0}}

    evs = run(r, c, ist(1), 300, 5, frame)
    assert len(evs) == 2
    assert all(e.attributes["tamper_type"] == "black" and e.severity is Severity.HIGH for e in evs)
    assert evs[0].require_verification is False


def test_V05_camera_tamper_brief_glitch_ignored():
    c = ctx()
    r = rule("platform.health.camera_tamper", c)
    evs = run(
        r, c, ist(1), 60, 1, lambda t: ([], {"tamper": {"status": "blurred" if 10 <= t < 15 else "ok"}})
    )
    assert evs == []
