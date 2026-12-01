"""Logistics rule packs: gate ledger (ANPR), dock & loading, safety & security."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import Field

from vision_worker.domain import (
    CARTON_CLASSES,
    FIRE,
    FORKLIFT,
    PERSON,
    SMOKE,
    TRUCK_CLASSES,
    VEHICLE_CLASSES,
    Candidate,
    FrameObservation,
    Severity,
    Track,
)
from vision_worker.geometry import ZoneKind, crossing_direction, ground_distance
from vision_worker.rules.base import (
    CameraContext,
    KeyedSustained,
    Rule,
    groups,
    in_zone,
    mean_conf,
    register,
)
from vision_worker.rules.jewellery import AfterHoursIntrusion
from vision_worker.schedules import ScheduleMode


def _iso(t: float) -> str:
    return datetime.fromtimestamp(t, UTC).isoformat().replace("+00:00", "Z")


# ============================================================================== GATE
@register
class GateVehicleMovement(Rule):
    """ANPR entry/exit at the gate line with site-level pairing (time on site)."""

    rule_id = "logistics.gate.vehicle_movement"
    pack = "logistics.gate"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    zone_kinds = (ZoneKind.LINE,)
    requires_zones = True
    needs = frozenset({"plate"})

    class Params(Rule.Params):
        plate_wait_s: float = Field(8.0, ge=0)  # wait for OCR votes after the crossing

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._prev: dict[str, tuple[float, float]] = {}
        self._pending: dict[str, tuple[float, int, str, Track]] = {}  # track -> (ts, dir, zone, track)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        lines = self.zones(ctx)
        vehicles = obs.of_set(VEHICLE_CLASSES)
        by_id = {v.track_id: v for v in vehicles}
        for v in vehicles:
            prev = self._prev.get(v.track_id)
            if prev is not None:
                for ln in lines:
                    d = crossing_direction(prev, v.foot, ln)
                    if d and v.track_id not in self._pending:
                        self._pending[v.track_id] = (obs.t, d, ln.id, v)
            self._prev[v.track_id] = v.foot
        out = []
        for tid, (t0, d, zid, last) in list(self._pending.items()):
            cur = by_id.get(tid, last)
            plate = cur.attributes.get("plate")
            if plate or obs.t - t0 >= p.plate_wait_s or (tid not in by_id and obs.t - t0 > 1.0):
                del self._pending[tid]
                out.append(self._emit(obs, ctx, cur, d, zid, t0, str(plate) if plate else None))
        if len(self._prev) > 500:
            self._prev = {k: v for k, v in self._prev.items() if k in by_id}
        return out

    def _emit(
        self,
        obs: FrameObservation,
        ctx: CameraContext,
        v: Track,
        d: int,
        zid: str,
        t0: float,
        plate: str | None,
    ) -> Candidate:
        direction = "entry" if d > 0 else "exit"
        attrs: dict[str, Any] = {"direction": direction, "plate": plate, "vehicle_class": v.cls}
        if plate:
            attrs["plate_confidence"] = round(v.attr("plate_confidence"), 3)
            if direction == "entry":
                ctx.gate_ledger.enter(plate, t0, obs.camera_id)
            else:
                dwell = ctx.gate_ledger.exit(plate, t0)
                attrs["paired"] = dwell is not None
                if dwell is not None:
                    attrs["time_on_site_s"] = round(dwell)
                    attrs["entry_at"] = _iso(t0 - dwell)
        return self.candidate(
            obs,
            started_at=t0,
            confidence=v.score * (v.attr("plate_confidence", 0.5) if plate else 0.5),
            zone_ids=[zid],
            objects=[v],
            attributes=attrs,
            dedupe_key=f"{plate or v.track_id}:{direction}",
            bypass_suppression=True,
        )


@register
class GateDetention(Rule):
    """Vehicle on site longer than N hours (exit minus entry, open visits)."""

    rule_id = "logistics.gate.detention"
    pack = "logistics.gate"
    default_severity = Severity.HIGH
    default_cooldown_s = 0.0
    always_verify = False  # plate + ledger evidence; nothing visual to verify now

    class Params(Rule.Params):
        max_hours: float = Field(4.0, gt=0)
        check_every_s: float = Field(30.0, gt=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._next = 0.0

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        if obs.t < self._next:
            return []
        self._next = obs.t + p.check_every_s
        return [
            self.candidate(
                obs,
                started_at=entered,
                confidence=0.95,
                attributes={"plate": plate, "entry_at": _iso(entered), "duration_s": round(obs.t - entered)},
                dedupe_key=plate,
            )
            for plate, entered in ctx.gate_ledger.overdue(obs.t, p.max_hours * 3600)
        ]


@register
class UnknownVehicle(Rule):
    """Entry of a plate not in the expected list (logistics ERP / e-way bill import)."""

    rule_id = "logistics.gate.unknown_vehicle"
    pack = "logistics.gate"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 3600.0
    always_verify = False

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._cursor = 0.0

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        out = []
        new = [e for e in ctx.gate_ledger.entries if e[0] > self._cursor and e[2] == obs.camera_id]
        if new:
            self._cursor = max(e[0] for e in new)
        if ctx.expected_plates is None:
            return []
        for ts, plate, _cam in new:
            if plate not in ctx.expected_plates:
                out.append(
                    self.candidate(
                        obs,
                        started_at=ts,
                        confidence=0.85,
                        attributes={"plate": plate, "expected": False},
                        dedupe_key=plate,
                    )
                )
        return out


# ============================================================================== DOCK
def _trucks_in(obs: FrameObservation, zone: Any) -> list[Track]:
    return [t for t in obs.of_set(TRUCK_CLASSES) if zone.contains_bbox(t.bbox, 0.3)]


@register
class DockOccupancy(Rule):
    """Dock occupied / vacated with turnaround (dock-in to dock-out), joined to plate when known."""

    rule_id = "logistics.dock.occupancy"
    pack = "logistics.dock"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    zone_kinds = (ZoneKind.DOCK,)
    requires_zones = True

    class Params(Rule.Params):
        arrive_s: float = Field(30.0, ge=0)
        depart_s: float = Field(60.0, ge=0)
        max_turnaround_minutes: float | None = Field(None, gt=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._arr = KeyedSustained(gap_s=self.params.depart_s, ttl_s=7 * 86400)
        self._occupied: dict[str, tuple[float, str | None]] = {}  # zone -> (arrived_at, plate)
        self._last_truck: dict[str, float] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        for zone in self.zones(ctx):
            trucks = _trucks_in(obs, zone)
            if trucks:
                self._last_truck[zone.id] = obs.t
            dur = self._arr.update(zone.id, obs.t, bool(trucks), p.arrive_s)
            if dur is not None and zone.id not in self._occupied:
                plate = next((str(t.attributes["plate"]) for t in trucks if t.attributes.get("plate")), None)
                self._occupied[zone.id] = (obs.t - dur, plate)
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=mean_conf(trucks),
                        zone_ids=[zone.id],
                        objects=trucks,
                        attributes={"state": "occupied", "plate": plate},
                        bypass_suppression=True,
                    )
                )
            elif zone.id in self._occupied:
                arrived, plate = self._occupied[zone.id]
                if not plate:
                    plate = next(
                        (str(t.attributes["plate"]) for t in trucks if t.attributes.get("plate")), None
                    )
                    self._occupied[zone.id] = (arrived, plate)
                last = self._last_truck.get(zone.id, arrived)
                if not trucks and obs.t - last > p.depart_s:
                    del self._occupied[zone.id]
                    turnaround = last - arrived
                    exceeded = (
                        p.max_turnaround_minutes is not None and turnaround > p.max_turnaround_minutes * 60
                    )
                    out.append(
                        self.candidate(
                            obs,
                            started_at=arrived,
                            ended_at=last,
                            confidence=0.9,
                            severity=Severity.MEDIUM if exceeded else Severity.INFO,
                            zone_ids=[zone.id],
                            attributes={
                                "state": "vacated",
                                "plate": plate,
                                "turnaround_s": round(turnaround),
                                "turnaround_exceeded": exceeded,
                            },
                            bypass_suppression=not exceeded,
                        )
                    )
        return out


@register
class DockIdleWithTruck(Rule):
    """Truck present in the dock but no loading activity (people / forklifts / cartons moving)."""

    rule_id = "logistics.dock.idle_with_truck"
    pack = "logistics.dock"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 1800.0
    zone_kinds = (ZoneKind.DOCK, ZoneKind.DOCK_ACTIVITY)
    requires_zones = True

    class Params(Rule.Params):
        idle_minutes: float = Field(10.0, gt=0)
        min_activity_speed: float = Field(0.01, ge=0)
        gap_s: float = Field(20.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=self.params.gap_s, ttl_s=86400)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        actors = obs.of(PERSON, FORKLIFT) + obs.of_set(CARTON_CLASSES)
        for g, zs in groups(self.zones(ctx)).items():
            docks = [z for z in zs if z.kind is ZoneKind.DOCK]
            act_z = [z for z in zs if z.kind is ZoneKind.DOCK_ACTIVITY] or docks
            if not docks:
                continue
            trucks = [t for d in docks for t in _trucks_in(obs, d)]
            active = any(
                a.speed >= p.min_activity_speed or a.cls in CARTON_CLASSES
                for a in actors
                if any(in_zone(a, z, "centre") for z in act_z)
            )
            dur = self._s.update(g, obs.t, bool(trucks) and not active, p.idle_minutes * 60)
            if dur is not None:
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=mean_conf(trucks),
                        zone_ids=[z.id for z in zs],
                        objects=trucks,
                        attributes={"idle_s": round(dur)},
                        dedupe_key=g,
                    )
                )
        return out


@register
class CartonCount(Rule):
    """Cartons / bags crossing the truck-door line (v1.5). ``in_direction`` of the line = loading."""

    rule_id = "logistics.dock.carton_count"
    pack = "logistics.dock"
    phase = "v1.5"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    zone_kinds = (ZoneKind.LINE,)
    requires_zones = True

    class Params(Rule.Params):
        flush_after_idle_s: float = Field(120.0, gt=0)
        min_score: float = Field(0.4, ge=0, le=1)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._prev: dict[str, tuple[float, float]] = {}
        self._counted: set[str] = set()
        self._loaded = 0
        self._unloaded = 0
        self._first: float | None = None
        self._last = 0.0

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        lines = self.zones(ctx)
        items = [t for t in obs.of_set(CARTON_CLASSES) if t.score >= p.min_score]
        for t in items:
            prev = self._prev.get(t.track_id)
            if prev is not None and t.track_id not in self._counted:
                for ln in lines:
                    d = crossing_direction(prev, t.centre, ln)
                    if d:
                        self._counted.add(t.track_id)  # one count per item track (no jitter double-count)
                        if d > 0:
                            self._loaded += 1
                        else:
                            self._unloaded += 1
                        self._first = self._first or obs.t
                        self._last = obs.t
            self._prev[t.track_id] = t.centre
        if self._first is None or obs.t - self._last < p.flush_after_idle_s:
            return []
        cand = self.candidate(
            obs,
            started_at=self._first,
            ended_at=self._last,
            confidence=0.8,
            zone_ids=[z.id for z in lines],
            attributes={"loaded": self._loaded, "unloaded": self._unloaded},
            bypass_suppression=True,
        )
        self._loaded = self._unloaded = 0
        self._first = None
        self._prev.clear()
        self._counted.clear()
        return [cand]


# ============================================================================== SAFETY
@register
class PPEViolation(Rule):
    rule_id = "logistics.safety.ppe_violation"
    pack = "logistics.safety"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 600.0
    zone_kinds = (ZoneKind.PPE,)
    requires_zones = True
    needs = frozenset({"ppe"})

    class Params(Rule.Params):
        required: tuple[str, ...] = ("hi_vis_vest", "hard_hat")
        present_score: float = Field(0.5, ge=0, le=1)
        min_duration_s: float = Field(5.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=2.0)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        seen: set[str] = set()
        for zone in self.zones(ctx):
            for t in obs.of(PERSON):
                if not in_zone(t, zone):
                    continue
                if any(r not in t.attributes for r in p.required):
                    continue  # not yet classified: never alert on unknowns
                missing = [r for r in p.required if t.attr(r) < p.present_score]
                key = f"{zone.id}:{t.track_id}"
                seen.add(key)
                dur = self._s.update(key, obs.t, bool(missing), p.min_duration_s)
                if dur is not None:
                    out.append(
                        self.candidate(
                            obs,
                            started_at=obs.t - dur,
                            confidence=t.score * (1 - min(t.attr(m) for m in missing)),
                            zone_ids=[zone.id],
                            objects=[t],
                            attributes={"missing": missing},
                            dedupe_key=f"{zone.id}:{t.track_id}",
                        )
                    )
        self._s.tick(obs.t, seen)
        return out


@register
class FireSmoke(Rule):
    """Fire / smoke: k-of-n temporal voting; always critical, always verified, never dropped (A01)."""

    rule_id = "logistics.safety.fire_smoke"
    pack = "logistics.safety"
    default_severity = Severity.CRITICAL
    default_cooldown_s = 600.0
    always_verify = True

    class Params(Rule.Params):
        min_score: float = Field(0.45, ge=0, le=1)
        window_s: float = Field(6.0, gt=0)
        min_hits: int = Field(4, ge=1)
        reset_after_s: float = Field(60.0, gt=0)
        ignore_zone_ids: list[str] = Field(default_factory=list)  # e.g. puja lamp / kitchen

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._hits: list[float] = []
        self._first: float | None = None
        self._fired_at: float | None = None
        self._last_hit = 0.0

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        ignore = [ctx.zones[z] for z in p.ignore_zone_ids if z in ctx.zones]
        zones = self.zones(ctx)
        dets = [
            t
            for t in obs.of(FIRE, SMOKE)
            if t.score >= p.min_score
            and not any(in_zone(t, z, "centre") for z in ignore)
            and (not zones or any(in_zone(t, z, "bbox") for z in zones))
        ]
        if dets:
            self._hits.append(obs.t)
            self._last_hit = obs.t
            self._first = self._first or obs.t
        self._hits = [h for h in self._hits if obs.t - h <= p.window_s]
        if self._fired_at is not None and obs.t - self._last_hit > p.reset_after_s:
            self._fired_at = None
            self._first = None
        if not self._hits and self._fired_at is None:
            self._first = None
        if self._fired_at is None and len(self._hits) >= p.min_hits:
            self._fired_at = obs.t
            kinds = sorted({d.cls for d in dets}) or ["fire"]
            return [
                self.candidate(
                    obs,
                    started_at=self._first or obs.t,
                    confidence=max((d.score for d in dets), default=p.min_score),
                    zone_ids=[z.id for z in zones],
                    objects=dets,
                    attributes={"kind": kinds, "hits": len(self._hits)},
                )
            ]
        return []


@register
class LogisticsIntrusion(AfterHoursIntrusion):
    rule_id = "logistics.safety.intrusion"
    pack = "logistics.safety"
    default_severity = Severity.HIGH


@register
class IdleLabour(Rule):
    rule_id = "logistics.safety.idle_labour"
    pack = "logistics.safety"
    default_severity = Severity.LOW
    default_cooldown_s = 1800.0
    default_schedule_mode = ScheduleMode.DURING

    class Params(Rule.Params):
        idle_minutes: float = Field(10.0, gt=0)
        max_speed: float = Field(0.005, ge=0)
        gap_s: float = Field(10.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=self.params.gap_s, ttl_s=3600)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        out = []
        seen: set[str] = set()
        for t in obs.of(PERSON):
            if zones and not any(in_zone(t, z) for z in zones):
                continue
            seen.add(t.track_id)
            dur = self._s.update(t.track_id, obs.t, t.speed <= p.max_speed, p.idle_minutes * 60)
            if dur is not None:
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=t.score * 0.8,
                        zone_ids=[z.id for z in zones if in_zone(t, z)],
                        objects=[t],
                        attributes={"idle_s": round(dur)},
                        dedupe_key=t.track_id,
                    )
                )
        self._s.tick(obs.t, seen)
        return out


@register
class UnauthorisedZone(Rule):
    rule_id = "logistics.safety.unauthorised_zone"
    pack = "logistics.safety"
    default_severity = Severity.HIGH
    default_cooldown_s = 600.0
    zone_kinds = (ZoneKind.RESTRICTED,)
    requires_zones = True

    class Params(Rule.Params):
        min_duration_s: float = Field(3.0, ge=0)
        authorised_staff_ids: list[str] = Field(default_factory=list)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=2.0)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        seen: set[str] = set()
        for zone in self.zones(ctx):
            for t in obs.of(PERSON):
                if not in_zone(t, zone):
                    continue
                if t.attributes.get("staff_id") in p.authorised_staff_ids:
                    continue
                key = f"{zone.id}:{t.track_id}"
                seen.add(key)
                dur = self._s.update(key, obs.t, True, p.min_duration_s)
                if dur is not None:
                    out.append(
                        self.candidate(
                            obs,
                            started_at=obs.t - dur,
                            confidence=t.score,
                            zone_ids=[zone.id],
                            objects=[t],
                            dedupe_key=zone.id,
                        )
                    )
        self._s.tick(obs.t, seen)
        return out


@register
class ForkliftProximity(Rule):
    """v2: moving forklift within ``min_distance`` person-heights of a pedestrian (near miss)."""

    rule_id = "logistics.safety.forklift_proximity"
    pack = "logistics.safety"
    phase = "v2"
    default_severity = Severity.HIGH
    default_cooldown_s = 60.0

    class Params(Rule.Params):
        min_distance: float = Field(0.8, gt=0)  # ~1.4 m
        min_forklift_speed: float = Field(0.02, ge=0)
        min_duration_s: float = Field(0.3, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=1.0)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        seen: set[str] = set()
        people = obs.of(PERSON)
        for f in obs.of(FORKLIFT):
            if f.speed < p.min_forklift_speed:
                continue
            for person in people:
                dist = ground_distance(f.bbox, person.bbox)
                key = f"{f.track_id}:{person.track_id}"
                seen.add(key)
                dur = self._s.update(key, obs.t, dist < p.min_distance, p.min_duration_s)
                if dur is not None:
                    out.append(
                        self.candidate(
                            obs,
                            started_at=obs.t - dur,
                            confidence=min(f.score, person.score),
                            objects=[f, person],
                            attributes={
                                "distance_person_heights": round(dist, 2),
                                "forklift_speed": round(f.speed, 3),
                            },
                            dedupe_key=key,
                        )
                    )
        self._s.tick(obs.t, seen)
        return out
