"""Cross-vertical behaviour rules (platform pack): loitering / recce (BL-12), object left / removed
(BL-44), man-down and fight (BL-28), crowding, queue length (BL-26), zone headcount (BL-29) and
night-watchman presence / patrol (BL-22).

None of these use face identity. Re-entry counting uses short-lived, in-memory clothing / body
descriptors (``appearance_visits`` from :mod:`vision_worker.appearance`), never stored.
"""

from __future__ import annotations

import math
from collections import Counter, deque
from datetime import UTC, datetime, timedelta
from typing import Any

from pydantic import Field

from vision_worker.domain import (
    LEFT_OBJECT_CLASSES,
    PERSON,
    RECCE_VEHICLE_CLASSES,
    TRUCK_CLASSES,
    Candidate,
    FrameObservation,
    Severity,
    Track,
)
from vision_worker.geometry import Zone, ZoneKind, ground_distance
from vision_worker.rules.base import (
    CameraContext,
    KeyedSustained,
    Rule,
    Sustained,
    in_zone,
    mean_conf,
    register,
)
from vision_worker.schedules import ScheduleMode, tz

# COCO-17 keypoints
NOSE, L_SHOULDER, R_SHOULDER, L_WRIST, R_WRIST, L_HIP, R_HIP = 0, 5, 6, 9, 10, 11, 12


def frame_aspect(obs: FrameObservation) -> float:
    w, h = obs.frame_size
    return (w / h) if w and h else 16.0 / 9.0


def posture(t: Track, aspect: float, lying_ratio: float = 1.15) -> str:
    """``lying`` | ``upright`` | ``unknown`` from pose (torso angle) or the bbox pixel aspect."""
    kps = t.attributes.get("keypoints")
    if isinstance(kps, list | tuple) and len(kps) >= 13:
        pts = [kps[i] for i in (L_SHOULDER, R_SHOULDER, L_HIP, R_HIP)]
        if all(len(p) >= 3 and p[2] >= 0.3 for p in pts):
            sx, sy = (pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2
            hx, hy = (pts[2][0] + pts[3][0]) / 2, (pts[2][1] + pts[3][1]) / 2
            dx, dy = (hx - sx) * aspect, hy - sy
            if abs(dx) + abs(dy) > 1e-6:
                angle = math.degrees(math.atan2(abs(dx), abs(dy)))  # 0 = vertical torso
                return "lying" if angle > 55 else "upright"
    bw, bh = (t.bbox[2] - t.bbox[0]) * aspect, t.bbox[3] - t.bbox[1]
    if bh <= 0:
        return "unknown"
    r = bw / bh
    if r >= lying_ratio:
        return "lying"
    if r <= 0.75:
        return "upright"
    return "unknown"


def _local_iso(ts: datetime, ctx: CameraContext) -> str:
    return ts.astimezone(tz(ctx.timezone)).isoformat(timespec="seconds")


# ============================================================================== LOITERING (BL-12)
@register
class Loitering(Rule):
    """Dwell near the entrance / showcase / outside the shutter, repeat passes, or a two-wheeler /
    car stopped in front of the shop. ``info`` in business hours, ``high`` when armed; always
    VLM-verified."""

    rule_id = "platform.security.loitering"
    pack = "platform.security"
    default_severity = Severity.HIGH
    default_cooldown_s = 600.0
    always_verify = True
    zone_kinds = (ZoneKind.DOOR, ZoneKind.OUTSIDE, ZoneKind.SHUTTER, ZoneKind.DISPLAY)
    requires_zones = True
    needs = frozenset({"appearance"})

    class Params(Rule.Params):
        dwell_s_open: float = Field(180.0, gt=0)  # business hours
        dwell_s_armed: float = Field(60.0, gt=0)
        repeat_passes: int = Field(3, ge=2, le=20)
        repeat_window_s: float = Field(1800.0, gt=0)
        vehicle_dwell_s: float = Field(300.0, gt=0)
        vehicle_max_speed: float = Field(0.01, ge=0)
        gap_s: float = Field(10.0, ge=0)
        min_score: float = Field(0.5, ge=0, le=1)
        include_vehicles: bool = True
        severity_open: Severity = Severity.INFO
        severity_armed: Severity = Severity.HIGH

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._dwell = KeyedSustained(gap_s=self.params.gap_s, ttl_s=7200)
        self._veh = KeyedSustained(gap_s=self.params.gap_s, ttl_s=7200)
        self._inside: dict[str, set[str]] = {}  # zone -> track ids currently inside
        self._passes: dict[str, deque[tuple[float, str]]] = {}  # zone -> (entered_at, track)
        self._repeat_fired: dict[str, float] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        armed = ctx.is_armed(obs.ts)
        sev = p.severity_armed if armed else p.severity_open
        dwell_min = p.dwell_s_armed if armed else p.dwell_s_open
        out: list[Candidate] = []
        seen_p: set[str] = set()
        seen_v: set[str] = set()
        for zone in self.zones(ctx):
            inside_now: set[str] = set()
            for t in obs.tracks:
                if t.score < p.min_score or not in_zone(t, zone):
                    continue
                key = f"{zone.id}:{t.track_id}"
                if t.cls == PERSON:
                    inside_now.add(t.track_id)
                    seen_p.add(key)
                    dur = self._dwell.update(key, obs.t, True, dwell_min)
                    if dur is not None:
                        out.append(self._cand(obs, zone, [t], sev, "dwell", armed, dwell_s=dur, key=key))
                    visits = int(t.attr("appearance_visits", 1))
                    if visits >= p.repeat_passes and self._can_repeat(zone.id, obs.t, p):
                        out.append(
                            self._cand(
                                obs, zone, [t], sev, "repeat_appearance", armed, passes=visits, key=zone.id
                            )
                        )
                elif p.include_vehicles and t.cls in RECCE_VEHICLE_CLASSES:
                    seen_v.add(key)
                    dur = self._veh.update(key, obs.t, t.speed <= p.vehicle_max_speed, p.vehicle_dwell_s)
                    if dur is not None:
                        out.append(
                            self._cand(obs, zone, [t], sev, "vehicle_stopped", armed, dwell_s=dur, key=key)
                        )
            prev = self._inside.get(zone.id, set())
            q = self._passes.setdefault(zone.id, deque(maxlen=256))
            for tid in inside_now - prev:
                q.append((obs.t, tid))
            while q and obs.t - q[0][0] > p.repeat_window_s:
                q.popleft()
            self._inside[zone.id] = inside_now
            # the same track walking in and out repeatedly (a recce pass without leaving the view)
            counts = Counter(tid for _, tid in q)
            repeaters = [tid for tid, n in counts.items() if n >= p.repeat_passes and tid in inside_now]
            if repeaters and self._can_repeat(zone.id, obs.t, p):
                movers = [t for t in obs.tracks if t.track_id in repeaters]
                out.append(
                    self._cand(
                        obs,
                        zone,
                        movers,
                        sev,
                        "repeat_entries",
                        armed,
                        passes=counts[repeaters[0]],
                        key=zone.id,
                    )
                )
        self._dwell.tick(obs.t, seen_p)
        self._veh.tick(obs.t, seen_v)
        return out

    def _can_repeat(self, zone_id: str, t: float, p: Any) -> bool:
        last = self._repeat_fired.get(zone_id)
        if last is not None and t - last < p.repeat_window_s:
            return False
        self._repeat_fired[zone_id] = t
        return True

    def _cand(
        self,
        obs: FrameObservation,
        zone: Zone,
        objs: list[Track],
        sev: Severity,
        kind: str,
        armed: bool,
        *,
        key: str,
        dwell_s: float | None = None,
        passes: int | None = None,
    ) -> Candidate:
        attrs: dict[str, Any] = {"kind": kind, "armed": armed, "object_class": objs[0].cls}
        if dwell_s is not None:
            attrs["dwell_s"] = round(dwell_s)
        if passes is not None:
            attrs["passes"] = passes
        return self.candidate(
            obs,
            started_at=obs.t - (dwell_s or 0.0),
            confidence=mean_conf(objs) * (0.9 if kind != "dwell" else 0.8),
            severity=sev,
            zone_ids=[zone.id],
            objects=objs,
            attributes=attrs,
            dedupe_key=f"{kind}:{key}",
        )


# ============================================================================== OBJECT LEFT / REMOVED (BL-44)
@register
class ObjectLeft(Rule):
    """A bag / parcel stationary in a zone with nobody near it for ``unattended_s``."""

    rule_id = "platform.security.object_left"
    pack = "platform.security"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 900.0
    always_verify = True

    class Params(Rule.Params):
        classes: tuple[str, ...] = tuple(sorted(LEFT_OBJECT_CLASSES))
        min_stationary_s: float = Field(60.0, ge=0)
        unattended_s: float = Field(30.0, ge=0)
        owner_distance: float = Field(1.5, gt=0)  # person heights
        max_speed: float = Field(0.006, ge=0)
        min_score: float = Field(0.4, ge=0, le=1)
        armed_severity: Severity = Severity.HIGH

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._still = KeyedSustained(gap_s=3.0, ttl_s=3600)
        self._alone = KeyedSustained(gap_s=3.0, ttl_s=3600)
        self._fired: set[str] = set()

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        people = obs.of(PERSON)
        out: list[Candidate] = []
        seen: set[str] = set()
        for o in obs.tracks:
            if o.cls not in p.classes or o.score < p.min_score:
                continue
            if zones and not any(in_zone(o, z, "centre") for z in zones):
                continue
            seen.add(o.track_id)
            self._still.update(o.track_id, obs.t, o.speed <= p.max_speed, 0.0)
            still = self._still.get(o.track_id)
            stationary_s = still.duration(obs.t) if still and still.active else 0.0
            near = any(ground_distance(o.bbox, person.bbox) < p.owner_distance for person in people)
            alone_cond = stationary_s >= p.min_stationary_s and not near
            dur = self._alone.update(o.track_id, obs.t, alone_cond, p.unattended_s)
            if dur is not None and o.track_id not in self._fired:
                self._fired.add(o.track_id)
                armed = ctx.is_armed(obs.ts)
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - stationary_s,
                        confidence=o.score * 0.85,
                        severity=p.armed_severity if armed else self.severity,
                        zone_ids=[z.id for z in zones if in_zone(o, z, "centre")],
                        objects=[o],
                        attributes={
                            "object_class": o.cls,
                            "stationary_s": round(stationary_s),
                            "unattended_s": round(dur),
                            "armed": armed,
                        },
                        dedupe_key=o.track_id,
                    )
                )
        self._still.tick(obs.t, seen)
        self._alone.tick(obs.t, seen)
        if len(self._fired) > 1000:
            self._fired = {k for k in self._fired if k in seen}
        return out


@register
class ObjectRemoved(Rule):
    """Display / counter area changed vs its learned empty appearance while nobody occludes it
    (background difference, ``roi_change`` signal) — an item taken after hours."""

    rule_id = "platform.security.object_removed"
    pack = "platform.security"
    default_severity = Severity.HIGH
    default_cooldown_s = 1800.0
    default_schedule_mode = ScheduleMode.OUTSIDE
    always_verify = True
    zone_kinds = (ZoneKind.DISPLAY, ZoneKind.COUNTER)
    requires_zones = True
    needs = frozenset({"roi_change"})

    class Params(Rule.Params):
        min_change: float = Field(18.0, gt=0)  # mean abs diff on 0..255
        persist_s: float = Field(20.0, ge=0)
        clear_s: float = Field(60.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=2.0, ttl_s=86400)
        self._cleared_since: dict[str, float] = {}
        self._fired: set[str] = set()

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        sig: dict[str, Any] = obs.signals.get("roi_change") or {}
        out: list[Candidate] = []
        for zone in self.zones(ctx):
            info = sig.get(zone.id)
            if not isinstance(info, dict) or info.get("diff") is None:
                continue
            diff = float(info["diff"])
            occluded = bool(info.get("occluded", False))
            changed = diff >= p.min_change and not occluded
            if occluded:
                continue  # neither evidence nor clearance while someone stands in front
            if diff < p.min_change / 2:
                since = self._cleared_since.setdefault(zone.id, obs.t)
                if zone.id in self._fired and obs.t - since >= p.clear_s:
                    self._fired.discard(zone.id)
            else:
                self._cleared_since.pop(zone.id, None)
            dur = self._s.update(zone.id, obs.t, changed, p.persist_s)
            if dur is not None and zone.id not in self._fired:
                self._fired.add(zone.id)
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=min(0.5 + (diff - p.min_change) / 60.0, 0.95),
                        zone_ids=[zone.id],
                        attributes={"change_score": round(diff, 1), "kind": "background_change"},
                        dedupe_key=zone.id,
                    )
                )
        return out

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._s.reset()
        self._fired.clear()


# ============================================================================== MAN DOWN / FIGHT (BL-28)
@register
class ManDown(Rule):
    """Fall / man-down: upright -> lying within ``fall_window_s`` then no movement for ``still_s``.
    Critical, always verified, never suppressed (learned suppression hard rule)."""

    rule_id = "platform.safety.man_down"
    pack = "platform.safety"
    default_severity = Severity.CRITICAL
    default_cooldown_s = 300.0
    always_verify = True
    needs = frozenset({"body_pose"})

    class Params(Rule.Params):
        fall_window_s: float = Field(3.0, gt=0)
        still_s: float = Field(30.0, ge=0)
        max_speed: float = Field(0.01, ge=0)
        lying_ratio: float = Field(1.15, gt=0.5)
        require_fall: bool = True  # False: any person lying still (e.g. collapsed off-camera)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._upright_at: dict[str, float] = {}
        self._lying_since: dict[str, float] = {}
        self._fell: set[str] = set()
        self._still = KeyedSustained(gap_s=2.0, ttl_s=600)
        self._fired: set[str] = set()

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        aspect = frame_aspect(obs)
        out: list[Candidate] = []
        live: set[str] = set()
        for t in obs.of(PERSON):
            if zones and not any(in_zone(t, z, "centre") for z in zones):
                continue
            tid = t.track_id
            live.add(tid)
            post = posture(t, aspect, p.lying_ratio)
            if post == "upright":
                self._upright_at[tid] = obs.t
                self._lying_since.pop(tid, None)
                self._fell.discard(tid)
                self._fired.discard(tid)
                self._still.update(tid, obs.t, False, 0.0)
                continue
            if post != "lying":
                continue
            if tid not in self._lying_since:
                self._lying_since[tid] = obs.t
                up = self._upright_at.get(tid)
                if up is not None and obs.t - up <= p.fall_window_s:
                    self._fell.add(tid)
            if p.require_fall and tid not in self._fell:
                continue
            dur = self._still.update(tid, obs.t, t.speed <= p.max_speed, p.still_s)
            if dur is not None and tid not in self._fired:
                self._fired.add(tid)
                out.append(
                    self.candidate(
                        obs,
                        started_at=self._lying_since[tid],
                        confidence=t.score * (0.9 if tid in self._fell else 0.7),
                        zone_ids=[z.id for z in zones if in_zone(t, z, "centre")],
                        objects=[t],
                        attributes={
                            "fall_detected": tid in self._fell,
                            "still_s": round(dur),
                            "posture_source": "pose" if t.attributes.get("keypoints") else "bbox",
                        },
                        dedupe_key=tid,
                    )
                )
        self._still.tick(obs.t, live)
        for d in (self._upright_at, self._lying_since):
            for k in [k for k, v in d.items() if k not in live and obs.t - v > 120]:
                del d[k]
        return out


@register
class Fight(Rule):
    """Detector-gated fight candidate (>= 2 people close together, both moving fast) for a VLM
    check: always verified with an explicit question; never alerts on motion alone."""

    rule_id = "platform.safety.fight"
    pack = "platform.safety"
    default_severity = Severity.HIGH
    default_cooldown_s = 300.0
    always_verify = True

    class Params(Rule.Params):
        proximity: float = Field(0.7, gt=0)  # person heights
        min_speed: float = Field(0.08, gt=0)
        min_duration_s: float = Field(3.0, ge=0)
        question: str = "Is there a physical fight or assault between people in these frames?"

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = Sustained(gap_s=1.5)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        people = [t for t in obs.of(PERSON) if not zones or any(in_zone(t, z) for z in zones)]
        involved: dict[str, Track] = {}
        for i, a in enumerate(people):
            for b in people[i + 1 :]:
                if ground_distance(a.bbox, b.bbox) < p.proximity and min(a.speed, b.speed) >= p.min_speed:
                    involved[a.track_id], involved[b.track_id] = a, b
        dur = self._s.update(obs.t, len(involved) >= 2, p.min_duration_s)
        if dur is None:
            return []
        objs = list(involved.values())
        c = self.candidate(
            obs,
            started_at=obs.t - dur,
            confidence=mean_conf(objs) * 0.6,
            zone_ids=[z.id for z in zones],
            objects=objs,
            attributes={"people": len(objs), "mean_speed": round(sum(o.speed for o in objs) / len(objs), 3)},
        )
        c.verify_question = p.question
        return [c]


# ============================================================================== CROWDING / QUEUE / HEADCOUNT
@register
class Crowding(Rule):
    """Too many people in a zone (or the frame) for ``min_duration_s``."""

    rule_id = "platform.safety.crowding"
    pack = "platform.safety"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 1800.0

    class Params(Rule.Params):
        max_people: int = Field(10, ge=1)
        min_duration_s: float = Field(30.0, ge=0)
        gap_s: float = Field(5.0, ge=0)
        exclude_staff: bool = False

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=self.params.gap_s, ttl_s=86400)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones: list[Zone | None] = list(self.zones(ctx)) or [None]
        out: list[Candidate] = []
        for zone in zones:
            people = [
                t
                for t in obs.of(PERSON)
                if (zone is None or in_zone(t, zone))
                and not (p.exclude_staff and t.attributes.get("staff_id"))
            ]
            key = zone.id if zone else "_frame"
            dur = self._s.update(key, obs.t, len(people) > p.max_people, p.min_duration_s)
            if dur is not None:
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=mean_conf(people),
                        zone_ids=[zone.id] if zone else [],
                        objects=people,
                        attributes={"people": len(people), "max_people": p.max_people},
                        dedupe_key=key,
                    )
                )
        return out


@register
class QueueLength(Rule):
    """Queue at the gate (trucks) or the billing counter (people): alert when ``count >= max_count``
    for ``min_duration_s``; periodic ``platform.ops.queue_summary`` records with average / peak
    length and average wait (the gateway joins plates to entry time)."""

    rule_id = "platform.ops.queue_length"
    pack = "platform.ops"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 1800.0
    zone_kinds = (ZoneKind.QUEUE,)
    requires_zones = True
    companion_rule_ids = ("platform.ops.queue_summary",)

    class Params(Rule.Params):
        classes: tuple[str, ...] = tuple(sorted(TRUCK_CLASSES))
        max_count: int = Field(5, ge=1)
        min_duration_s: float = Field(300.0, ge=0)
        summary_every_s: float = Field(900.0, ge=60)
        gap_s: float = Field(10.0, ge=0)
        exit_grace_s: float = Field(10.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=self.params.gap_s, ttl_s=86400)
        self._enter: dict[tuple[str, str], list[float]] = {}  # (zone, track) -> [entered, last_seen]
        self._waits: dict[str, list[float]] = {}
        self._plates: dict[str, set[str]] = {}
        self._area: dict[str, float] = {}  # count * seconds
        self._peak: dict[str, int] = {}
        self._win_start: float | None = None
        self._last_t: float | None = None

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out: list[Candidate] = []
        dt = 0.0 if self._last_t is None else min(max(obs.t - self._last_t, 0.0), 5.0)
        self._last_t = obs.t
        if self._win_start is None:
            self._win_start = obs.t
        zones = self.zones(ctx)
        for zone in zones:
            items = [t for t in obs.tracks if t.cls in p.classes and in_zone(t, zone)]
            for t in items:
                rec = self._enter.setdefault((zone.id, t.track_id), [obs.t, obs.t])
                rec[1] = obs.t
                if t.attributes.get("plate"):
                    self._plates.setdefault(zone.id, set()).add(str(t.attributes["plate"]))
            for key in [k for k in self._enter if k[0] == zone.id]:
                entered, last = self._enter[key]
                if obs.t - last > p.exit_grace_s:
                    del self._enter[key]
                    self._waits.setdefault(zone.id, []).append(last - entered)
            n = len(items)
            self._area[zone.id] = self._area.get(zone.id, 0.0) + n * dt
            self._peak[zone.id] = max(self._peak.get(zone.id, 0), n)
            dur = self._s.update(zone.id, obs.t, n >= p.max_count, p.min_duration_s)
            if dur is not None:
                waiting = [obs.t - e for (zid, _), (e, _) in self._enter.items() if zid == zone.id]
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=mean_conf(items),
                        zone_ids=[zone.id],
                        objects=items,
                        attributes={
                            "count": n,
                            "max_count": p.max_count,
                            "longest_wait_s": round(max(waiting, default=0.0)),
                        },
                        dedupe_key=zone.id,
                    )
                )
        if obs.t - self._win_start >= p.summary_every_s:
            for zone in zones:
                waits = self._waits.get(zone.id, [])
                span = max(obs.t - self._win_start, 1e-6)
                summary = self.candidate(
                    obs,
                    started_at=self._win_start,
                    ended_at=obs.t,
                    confidence=0.9,
                    severity=Severity.INFO,
                    zone_ids=[zone.id],
                    attributes={
                        "avg_count": round(self._area.get(zone.id, 0.0) / span, 2),
                        "peak_count": self._peak.get(zone.id, 0),
                        "completed_waits": len(waits),
                        "avg_wait_s": round(sum(waits) / len(waits)) if waits else None,
                        "max_wait_s": round(max(waits)) if waits else None,
                        "plates": sorted(self._plates.get(zone.id, set()))[:50],
                    },
                    dedupe_key=f"summary:{zone.id}:{round(obs.t)}",
                    bypass_suppression=True,
                )
                out.append(self.companion(summary, "platform.ops.queue_summary"))
            self._win_start = obs.t
            self._waits.clear()
            self._plates.clear()
            self._area.clear()
            self._peak.clear()
        return out


@register
class ZoneHeadcount(Rule):
    """Average and peak occupancy per zone per ``interval_minutes`` (tenant-local aligned) for
    contract-labour checks and shift planning (BL-29). Info records only."""

    rule_id = "platform.ops.zone_headcount"
    pack = "platform.ops"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False

    class Params(Rule.Params):
        interval_minutes: int = Field(15, ge=1, le=60)
        classes: tuple[str, ...] = (PERSON,)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._bucket: datetime | None = None
        self._area: dict[str, float] = {}
        self._peak: dict[str, int] = {}
        self._span = 0.0
        self._last_t: float | None = None

    def _bucket_of(self, ts: datetime, ctx: CameraContext, minutes: int) -> datetime:
        local = ts.astimezone(tz(ctx.timezone))
        return local.replace(minute=(local.minute // minutes) * minutes, second=0, microsecond=0)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones: list[Zone | None] = list(self.zones(ctx)) or [None]
        bucket = self._bucket_of(obs.ts, ctx, p.interval_minutes)
        out: list[Candidate] = []
        if self._bucket is not None and bucket != self._bucket:
            out = self._emit(obs, zones, p)
        if self._bucket != bucket:
            self._bucket, self._area, self._peak, self._span = bucket, {}, {}, 0.0
        dt = 0.0 if self._last_t is None else min(max(obs.t - self._last_t, 0.0), 5.0)
        self._last_t = obs.t
        self._span += dt
        for zone in zones:
            key = zone.id if zone else "_frame"
            n = sum(1 for t in obs.tracks if t.cls in p.classes and (zone is None or in_zone(t, zone)))
            self._area[key] = self._area.get(key, 0.0) + n * dt
            self._peak[key] = max(self._peak.get(key, 0), n)
        return out

    def _emit(self, obs: FrameObservation, zones: list[Zone | None], p: Any) -> list[Candidate]:
        assert self._bucket is not None
        start = self._bucket.astimezone(UTC)
        end = start + timedelta(minutes=p.interval_minutes)
        out = []
        for zone in zones:
            key = zone.id if zone else "_frame"
            out.append(
                self.candidate(
                    obs,
                    started_at=start,
                    ended_at=end,
                    confidence=0.9,
                    zone_ids=[zone.id] if zone else [],
                    attributes={
                        "interval_start_local": self._bucket.isoformat(),
                        "interval_minutes": p.interval_minutes,
                        "avg": round(self._area.get(key, 0.0) / self._span, 2) if self._span > 0 else 0.0,
                        "peak": self._peak.get(key, 0),
                        "observed_s": round(self._span),
                    },
                    dedupe_key=f"{key}:{start.isoformat()}",
                    bypass_suppression=True,
                )
            )
        return out


# ============================================================================== NIGHT WATCHMAN (BL-22)
@register
class GuardPostEmpty(Rule):
    """Nobody at the guard post for ``empty_minutes`` while armed / after hours."""

    rule_id = "platform.security.guard_post_empty"
    pack = "platform.security"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 1800.0
    default_schedule_mode = ScheduleMode.OUTSIDE
    always_verify = False
    zone_kinds = (ZoneKind.GUARD,)
    requires_zones = True

    class Params(Rule.Params):
        empty_minutes: float = Field(10.0, gt=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        # tolerate frame gaps (low analysis fps, superseded frames); a returning guard resets it
        self._s = KeyedSustained(gap_s=30.0, ttl_s=86400)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        for zone in self.zones(ctx):
            empty = not any(in_zone(t, zone) for t in obs.of(PERSON))
            dur = self._s.update(zone.id, obs.t, empty, p.empty_minutes * 60)
            if dur is not None:
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=0.85,
                        zone_ids=[zone.id],
                        attributes={"empty_s": round(dur)},
                        dedupe_key=zone.id,
                    )
                )
        return out

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._s.reset()


@register
class GuardInactive(Rule):
    """Possible sleeping: person lying down or motionless in the guard zone for ``still_minutes``.
    VLM-verified; flagged ``notify: owner_only`` (worker monitoring needs a notice; no face ID)."""

    rule_id = "platform.security.guard_inactive"
    pack = "platform.security"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 3600.0
    default_schedule_mode = ScheduleMode.OUTSIDE
    always_verify = True
    zone_kinds = (ZoneKind.GUARD,)
    requires_zones = True
    needs = frozenset({"body_pose"})

    class Params(Rule.Params):
        still_minutes: float = Field(20.0, gt=0)
        max_speed: float = Field(0.004, ge=0)
        question: str = "Is the person in the guard post asleep or lying down?"

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=5.0, ttl_s=7200)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        aspect = frame_aspect(obs)
        out = []
        seen: set[str] = set()
        for zone in self.zones(ctx):
            for t in obs.of(PERSON):
                if not in_zone(t, zone):
                    continue
                key = f"{zone.id}:{t.track_id}"
                seen.add(key)
                post = posture(t, aspect)
                inactive = post == "lying" or t.speed <= p.max_speed
                dur = self._s.update(key, obs.t, inactive, p.still_minutes * 60)
                if dur is not None:
                    c = self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=t.score * (0.8 if post == "lying" else 0.6),
                        zone_ids=[zone.id],
                        objects=[t],
                        attributes={"posture": post, "inactive_s": round(dur), "notify": "owner_only"},
                        dedupe_key=zone.id,
                    )
                    c.verify_question = p.question
                    out.append(c)
        self._s.tick(obs.t, seen)
        return out


@register
class PatrolMissed(Rule):
    """Patrol rounds: every ``round_minutes`` each checkpoint zone must be visited (a person in it
    for ``visit_s``). Missed checkpoints alert; every round emits a ``platform.security.patrol_round``
    record (visited / missed) from which the gateway computes the nightly compliance %."""

    rule_id = "platform.security.patrol_missed"
    pack = "platform.security"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 0.0
    default_schedule_mode = ScheduleMode.OUTSIDE
    always_verify = False
    zone_kinds = (ZoneKind.CHECKPOINT,)
    requires_zones = True
    companion_rule_ids = ("platform.security.patrol_round",)

    class Params(Rule.Params):
        round_minutes: float = Field(60.0, gt=0)
        visit_s: float = Field(5.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._round_start: float | None = None
        self._visited: set[str] = set()
        self._s = KeyedSustained(gap_s=6.0, ttl_s=7200)
        self._round_no = 0

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        if self._round_start is None:
            self._round_start = obs.t
        for zone in zones:
            present = any(in_zone(t, zone) for t in obs.of(PERSON))
            if self._s.update(zone.id, obs.t, present, p.visit_s) is not None:
                self._visited.add(zone.id)
        if obs.t - self._round_start < p.round_minutes * 60:
            return []
        self._round_no += 1
        missed = [z.id for z in zones if z.id not in self._visited]
        start = self._round_start
        out: list[Candidate] = []
        for zid in missed:
            out.append(
                self.candidate(
                    obs,
                    started_at=start,
                    ended_at=obs.t,
                    confidence=0.85,
                    zone_ids=[zid],
                    attributes={"round": self._round_no, "checkpoint": zid, "round_minutes": p.round_minutes},
                    dedupe_key=f"{zid}:{self._round_no}",
                )
            )
        record = self.candidate(
            obs,
            started_at=start,
            ended_at=obs.t,
            confidence=0.9,
            severity=Severity.INFO,
            zone_ids=[z.id for z in zones],
            attributes={
                "round": self._round_no,
                "visited": sorted(self._visited),
                "missed": missed,
                "compliance": round(1.0 - len(missed) / len(zones), 3) if zones else 1.0,
                "round_started_local": _local_iso(datetime.fromtimestamp(start, UTC), ctx),
            },
            dedupe_key=f"round:{self._round_no}:{round(start)}",
            bypass_suppression=True,
        )
        out.append(self.companion(record, "platform.security.patrol_round"))
        self._round_start, self._visited = obs.t, set()
        return out

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._round_start, self._visited, self._round_no = None, set(), 0
        self._s.reset()
