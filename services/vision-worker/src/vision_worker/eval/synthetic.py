"""Deterministic synthetic replay scenarios (seeded noise: bbox jitter, missed detections, spurious
blips, light flicker). They form the CPU-only regression set; recorded real-site sequences in the
same format (see ``ml/eval/README``) are added under ``ml/eval/scenarios/``."""

from __future__ import annotations

import random
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from vision_worker.config_store import CameraConfig, SiteConfig
from vision_worker.domain import BBox, Detection, clamp_bbox
from vision_worker.eval.replay import FrameRecord, GroundTruth, Scenario
from vision_worker.geometry import Zone, ZoneKind
from vision_worker.rules.base import RuleConfig
from vision_worker.schedules import Schedule, TimeWindow

TENANT = "00000000-0000-4000-8000-000000000001"
SITE = "00000000-0000-4000-8000-0000000000a1"
SHOP_HOURS = Schedule(id="shop", windows=(TimeWindow(start="10:00", end="21:00"),))  # type: ignore[arg-type]
FULL = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))


def zone(
    zid: str, kind: ZoneKind, poly: tuple[tuple[float, float], ...], group: str | None = None, **kw: Any
) -> Zone:
    return Zone(id=zid, name=zid, kind=kind, polygon=poly, group=group, **kw)


def site(**kw: Any) -> SiteConfig:
    return SiteConfig(id=SITE, business_hours=SHOP_HOURS, **kw)


def camera(cid: str, zones: list[Zone], rules: list[RuleConfig], role: str = "general") -> CameraConfig:
    return CameraConfig(id=cid, tenant_id=TENANT, site_id=SITE, name=cid, role=role, zones=zones, rules=rules)


@dataclass
class Actor:
    """An object moving linearly between two boxes over [t0, t1] (inclusive)."""

    cls: str
    t0: float
    t1: float
    a: BBox
    b: BBox | None = None
    score: float = 0.85
    attrs: dict[str, Any] | None = None

    def box(self, t: float) -> BBox | None:
        if not self.t0 <= t <= self.t1:
            return None
        if self.b is None:
            return self.a
        f = (t - self.t0) / max(self.t1 - self.t0, 1e-6)
        return tuple(self.a[i] + f * (self.b[i] - self.a[i]) for i in range(4))  # type: ignore[return-value]


def render(
    actors: list[Actor],
    duration_s: float,
    fps: float,
    seed: int,
    miss_rate: float = 0.08,
    jitter: float = 0.004,
    blips_per_min: float = 0.0,
    blip_cls: str = "person",
    signals: Callable[[float], dict[str, Any]] | None = None,
) -> list[FrameRecord]:
    rng = random.Random(seed)
    frames = []
    n = int(duration_s * fps)
    for i in range(n + 1):
        t = i / fps
        dets: list[tuple[Detection, dict[str, Any]]] = []
        for a in actors:
            b = a.box(t)
            if b is None or rng.random() < miss_rate:
                continue
            jb = clamp_bbox(tuple(v + rng.uniform(-jitter, jitter) for v in b))  # type: ignore[arg-type]
            score = min(0.99, max(0.05, a.score + rng.uniform(-0.05, 0.05)))
            dets.append((Detection(a.cls, jb, score), dict(a.attrs or {})))
        if blips_per_min and rng.random() < blips_per_min / 60.0 / fps:
            x, y = rng.uniform(0.1, 0.8), rng.uniform(0.1, 0.7)
            dets.append((Detection(blip_cls, (x, y, x + 0.08, y + 0.2), rng.uniform(0.5, 0.75)), {}))
        frames.append(FrameRecord(t=t, detections=dets, signals=signals(t) if signals else {}))
    return frames


def _at(h: int, m: int = 0) -> datetime:
    # IST = UTC+5:30; build the UTC instant for a given local wall clock on 2026-12-01
    total = h * 60 + m - 330
    return datetime(2026, 12, 1, 0, 0, tzinfo=UTC).replace(hour=(total // 60) % 24, minute=total % 60)


def scenarios() -> list[Scenario]:
    out: list[Scenario] = []
    rc = RuleConfig

    # 1. after-hours intrusion at 23:00 IST with flicker blips (single-frame false detections)
    cam = camera(
        "cam-shop-floor",
        [zone("floor", ZoneKind.GENERIC, FULL)],
        [rc(rule_id="jewellery.security.after_hours_intrusion")],
    )
    actors = [Actor("person", 300, 330, (0.1, 0.3, 0.2, 0.7), (0.6, 0.3, 0.7, 0.7))]
    out.append(
        Scenario(
            "intrusion_night",
            cam,
            site(),
            _at(23),
            render(actors, 900, 2, 1, blips_per_min=1.0),
            [GroundTruth("jewellery.security.after_hours_intrusion", 300, 330)],
            slice="night",
        )
    )
    # 1b. same camera in business hours: customers everywhere, no alert expected
    actors = [
        Actor("person", s, s + 120, (0.1, 0.3, 0.2, 0.7), (0.7, 0.3, 0.8, 0.7)) for s in range(0, 900, 150)
    ]
    out.append(
        Scenario(
            "intrusion_daytime_negative", cam, site(), _at(12), render(actors, 900, 2, 2), [], slice="day"
        )
    )

    # 2. tray out too long (10 min) with occlusions; a 5-minute tray session must not alert
    zs = [
        zone("counter", ZoneKind.COUNTER, ((0.2, 0.4), (0.8, 0.4), (0.8, 0.7), (0.2, 0.7)), "c1"),
        zone("staff", ZoneKind.STAFF, ((0.2, 0.0), (0.8, 0.0), (0.8, 0.4), (0.2, 0.4)), "c1"),
        zone("cust", ZoneKind.CUSTOMER, ((0.2, 0.7), (0.8, 0.7), (0.8, 1.0), (0.2, 1.0)), "c1"),
    ]
    cam = camera(
        "cam-counter-1",
        zs,
        [
            rc(rule_id="jewellery.counter.tray_out_too_long", thresholds={"max_minutes": 10}),
            rc(rule_id="jewellery.counter.customer_alone_with_tray"),
        ],
        role="counter",
    )
    actors = [
        Actor("tray", 60, 60 + 300, (0.4, 0.45, 0.55, 0.6)),
        Actor("tray", 500, 500 + 900, (0.45, 0.45, 0.6, 0.6)),
        Actor("person", 0, 1500, (0.4, 0.05, 0.55, 0.39)),  # staff always present
        Actor("person", 480, 1420, (0.4, 0.72, 0.55, 0.99)),  # customer
    ]
    out.append(
        Scenario(
            "tray_out_too_long",
            cam,
            site(),
            _at(13),
            render(actors, 1500, 2, 3, miss_rate=0.15),
            [GroundTruth("jewellery.counter.tray_out_too_long", 1100, 1400)],
            slice="day",
        )
    )
    # 2b. customer alone with open tray (staff walks away for 40 s)
    actors = [
        Actor("tray", 0, 300, (0.4, 0.45, 0.55, 0.6)),
        Actor("person", 0, 120, (0.4, 0.05, 0.55, 0.39)),
        Actor("person", 160, 300, (0.4, 0.05, 0.55, 0.39)),
        Actor("person", 0, 300, (0.4, 0.72, 0.55, 0.99)),
    ]
    out.append(
        Scenario(
            "customer_alone_with_tray",
            cam,
            site(),
            _at(13),
            render(actors, 300, 2, 4),
            [GroundTruth("jewellery.counter.customer_alone_with_tray", 125, 160)],
            slice="day",
        )
    )

    # 3. counter unattended (5 min) — a 2-minute break is fine, a 7-minute absence alerts
    cam = camera(
        "cam-counter-2", [zs[1]], [rc(rule_id="jewellery.counter.counter_unattended")], role="counter"
    )
    actors = [
        Actor("person", 0, 300, (0.4, 0.05, 0.55, 0.39)),
        Actor("person", 420, 900, (0.4, 0.05, 0.55, 0.39)),
        Actor("person", 1320, 1600, (0.4, 0.05, 0.55, 0.39)),
    ]
    out.append(
        Scenario(
            "counter_unattended",
            cam,
            site(),
            _at(15),
            render(actors, 1600, 1, 5),
            [GroundTruth("jewellery.counter.counter_unattended", 1200, 1320)],
            slice="day",
        )
    )

    # 4. covered face at the door (helmet) vs. normal visitors
    door = zone("door", ZoneKind.DOOR, ((0.3, 0.2), (0.7, 0.2), (0.7, 1.0), (0.3, 1.0)))
    cam = camera(
        "cam-entrance", [door], [rc(rule_id="jewellery.security.covered_face_entry")], role="entrance"
    )
    actors = [
        Actor(
            "person",
            30,
            45,
            (0.35, 0.3, 0.45, 0.9),
            attrs={"helmet": 0.05, "mask": 0.1, "covered_face": 0.05},
        ),
        Actor(
            "person", 120, 135, (0.4, 0.3, 0.5, 0.9), attrs={"helmet": 0.92, "mask": 0.1, "covered_face": 0.3}
        ),
        Actor(
            "person",
            300,
            330,
            (0.45, 0.3, 0.55, 0.9),
            attrs={"helmet": 0.1, "mask": 0.35, "covered_face": 0.1},
        ),
    ]
    out.append(
        Scenario(
            "covered_face",
            cam,
            site(),
            _at(11),
            render(actors, 400, 3, 6),
            [GroundTruth("jewellery.security.covered_face_entry", 120, 135)],
            slice="day",
        )
    )

    # 5. fire / smoke: sustained fire alerts; a puja lamp inside an ignore zone never does
    lamp = zone("lamp", ZoneKind.GENERIC, ((0.85, 0.1), (0.99, 0.1), (0.99, 0.3), (0.85, 0.3)))
    cam = camera(
        "cam-godown",
        [lamp],
        [rc(rule_id="logistics.safety.fire_smoke", thresholds={"ignore_zone_ids": ["lamp"]})],
    )
    actors = [
        Actor("fire", 0, 900, (0.88, 0.15, 0.95, 0.25), score=0.7),
        Actor("fire", 600, 640, (0.3, 0.5, 0.45, 0.7), score=0.75),
        Actor("smoke", 605, 660, (0.25, 0.2, 0.5, 0.5), score=0.6),
    ]
    out.append(
        Scenario(
            "fire_smoke",
            cam,
            site(),
            _at(2),
            render(actors, 900, 2, 7, blips_per_min=0.5, blip_cls="fire"),
            [GroundTruth("logistics.safety.fire_smoke", 600, 660)],
            slice="night",
        )
    )

    # 6. PPE zone: one worker without vest
    ppe = zone("loading", ZoneKind.PPE, FULL)
    cam = camera("cam-dock-ppe", [ppe], [rc(rule_id="logistics.safety.ppe_violation")])
    actors = [
        Actor(
            "person",
            0,
            600,
            (0.1, 0.3, 0.2, 0.8),
            (0.5, 0.3, 0.6, 0.8),
            attrs={"hi_vis_vest": 0.9, "hard_hat": 0.85},
        ),
        Actor("person", 200, 260, (0.7, 0.3, 0.8, 0.8), attrs={"hi_vis_vest": 0.1, "hard_hat": 0.8}),
    ]
    out.append(
        Scenario(
            "ppe",
            cam,
            site(),
            _at(14),
            render(actors, 600, 2, 8),
            [GroundTruth("logistics.safety.ppe_violation", 200, 260)],
            slice="day",
        )
    )

    # 7. forklift / pedestrian near miss
    cam = camera("cam-warehouse", [], [rc(rule_id="logistics.safety.forklift_proximity")])
    actors = [
        Actor("forklift", 0, 15, (0.0, 0.5, 0.15, 0.8), (0.45, 0.5, 0.6, 0.8)),  # ~0.03 frame-widths/s
        Actor("person", 0, 120, (0.62, 0.45, 0.68, 0.8)),
        Actor("person", 0, 120, (0.05, 0.05, 0.1, 0.25)),  # far away, never close
    ]
    out.append(
        Scenario(
            "forklift_proximity",
            cam,
            site(),
            _at(16),
            render(actors, 120, 5, 9),
            [GroundTruth("logistics.safety.forklift_proximity", 10, 16)],
            slice="day",
        )
    )

    # 8. tamper: camera covered after 10 min
    cam = camera("cam-tamper", [], [rc(rule_id="platform.health.camera_tamper")])
    frames = render(
        [], 1200, 1, 10, signals=lambda t: {"tamper": {"status": "covered" if 600 <= t < 900 else "ok"}}
    )
    out.append(
        Scenario(
            "tamper",
            cam,
            site(),
            _at(1),
            frames,
            [GroundTruth("platform.health.camera_tamper", 600, 900)],
            slice="night",
        )
    )

    # 9. unauthorised zone
    rz = zone("cash", ZoneKind.RESTRICTED, ((0.6, 0.0), (1.0, 0.0), (1.0, 1.0), (0.6, 1.0)))
    cam = camera("cam-cash", [rz], [rc(rule_id="logistics.safety.unauthorised_zone")])
    actors = [
        Actor("person", 0, 100, (0.1, 0.3, 0.2, 0.8), (0.3, 0.3, 0.4, 0.8)),
        Actor("person", 200, 240, (0.7, 0.3, 0.8, 0.8)),
    ]
    out.append(
        Scenario(
            "unauthorised_zone",
            cam,
            site(),
            _at(10, 30),
            render(actors, 300, 2, 11),
            [GroundTruth("logistics.safety.unauthorised_zone", 200, 240)],
            slice="day",
        )
    )
    return out
