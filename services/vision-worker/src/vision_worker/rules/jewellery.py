"""Jewellery rule packs: security, counter, staff, sales (docs/07-product-spec-mvp.md)."""

from __future__ import annotations

import math
from datetime import UTC, datetime
from typing import Any

from pydantic import Field

from vision_worker.domain import PERSON, PHONE, TRAY, Candidate, FrameObservation, Severity, Track
from vision_worker.geometry import Zone, ZoneKind, contains_point, crossing_direction
from vision_worker.rules.base import (
    CameraContext,
    KeyedSustained,
    Rule,
    Sustained,
    groups,
    in_zone,
    mean_conf,
    register,
)
from vision_worker.schedules import ScheduleMode, tz

# COCO-17 keypoint indices (RTMPose body)
L_WRIST, R_WRIST, L_HIP, R_HIP, L_SHOULDER, R_SHOULDER = 9, 10, 11, 12, 5, 6


def is_staff(t: Track, staff_zones: list[Zone]) -> bool:
    return bool(t.attributes.get("staff_id")) or any(in_zone(t, z, "foot") for z in staff_zones)


# ============================================================================== SECURITY
@register
class CoveredFaceEntry(Rule):
    """Helmet / mask / covered face at the entrance during business hours."""

    rule_id = "jewellery.security.covered_face_entry"
    pack = "jewellery.security"
    default_severity = Severity.HIGH
    default_cooldown_s = 120.0
    default_schedule_mode = ScheduleMode.DURING
    zone_kinds = (ZoneKind.DOOR,)
    requires_zones = True
    needs = frozenset({"face_cover"})

    class Params(Rule.Params):
        min_score: float = Field(0.6, ge=0, le=1)
        min_duration_s: float = Field(1.5, ge=0)
        attributes: tuple[str, ...] = ("helmet", "mask", "covered_face")

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=1.0)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out: list[Candidate] = []
        seen: set[str] = set()
        for zone in self.zones(ctx):
            for t in obs.of(PERSON):
                if not in_zone(t, zone):
                    continue
                kind, score = max(((a, t.attr(a)) for a in p.attributes), key=lambda kv: kv[1])
                key = f"{zone.id}:{t.track_id}"
                seen.add(key)
                dur = self._s.update(key, obs.t, score >= p.min_score, p.min_duration_s)
                if dur is not None:
                    out.append(
                        self.candidate(
                            obs,
                            started_at=obs.t - dur,
                            confidence=score * t.score,
                            zone_ids=[zone.id],
                            objects=[t],
                            attributes={"face_cover": kind, "cover_score": round(score, 3)},
                            dedupe_key=zone.id,
                        )
                    )
        self._s.tick(obs.t, seen)
        return out


@register
class AfterHoursIntrusion(Rule):
    """Person in any configured zone (or the whole frame) outside business hours / in lockdown."""

    rule_id = "jewellery.security.after_hours_intrusion"
    pack = "jewellery.security"
    default_severity = Severity.CRITICAL
    default_cooldown_s = 600.0
    default_schedule_mode = ScheduleMode.OUTSIDE

    class Params(Rule.Params):
        min_score: float = Field(0.55, ge=0, le=1)
        min_duration_s: float = Field(2.0, ge=0)
        gap_s: float = Field(30.0, ge=0)
        min_box_h: float = Field(0.04, ge=0, le=1)  # ignore tiny far-away boxes (reflections)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = Sustained(gap_s=self.params.gap_s)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        hits: list[Track] = []
        hit_zones: set[str] = set()
        for t in obs.of(PERSON):
            if t.score < p.min_score or (t.bbox[3] - t.bbox[1]) < p.min_box_h:
                continue
            if not zones:
                hits.append(t)
                continue
            for z in zones:
                if in_zone(t, z):
                    hits.append(t)
                    hit_zones.add(z.id)
        dur = self._s.update(obs.t, bool(hits), p.min_duration_s)
        if dur is None:
            return []
        return [
            self.candidate(
                obs,
                started_at=obs.t - dur,
                confidence=mean_conf(hits),
                zone_ids=sorted(hit_zones),
                objects=hits,
                attributes={"persons": len(hits), "lockdown": ctx.lockdown},
            )
        ]

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._s.reset()


@register
class SafeOpening(Rule):
    """Safe / locker door opening log; alert if outside allowed hours or without identified staff.

    Door state comes from the pipeline's ROI appearance model (``signals['door_state'][zone_id]``).
    """

    rule_id = "jewellery.security.safe_opening"
    pack = "jewellery.security"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    zone_kinds = (ZoneKind.SAFE_DOOR,)
    requires_zones = True
    needs = frozenset({"door_state", "face"})

    class Params(Rule.Params):
        alert_severity: Severity = Severity.HIGH
        require_identified_staff: bool = True
        authorised_staff_ids: list[str] = Field(default_factory=list)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._state: dict[str, str] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        states: dict[str, str] = obs.signals.get("door_state", {})
        out: list[Candidate] = []
        safe_zones = ctx.zones_of(ZoneKind.SAFE)
        for door in self.zones(ctx):
            st = states.get(door.id)
            if st is None:
                continue
            prev = self._state.get(door.id)
            self._state[door.id] = st
            if prev != "closed" or st != "open":
                continue
            area = [z for z in safe_zones if z.group == door.group] or safe_zones
            people = [t for t in obs.of(PERSON) if not area or any(in_zone(t, z) for z in area)]
            staff_ids = sorted(
                {str(t.attributes["staff_id"]) for t in people if t.attributes.get("staff_id")}
            )
            authorised = (
                any(s in p.authorised_staff_ids for s in staff_ids)
                if p.authorised_staff_ids
                else bool(staff_ids)
            )
            within_hours = self.schedule(ctx).is_open(obs.ts)
            reasons = []
            if not within_hours:
                reasons.append("outside_allowed_hours")
            if p.require_identified_staff and not authorised:
                reasons.append("no_authorised_staff")
            out.append(
                self.candidate(
                    obs,
                    confidence=0.9 if people else 0.6,
                    severity=p.alert_severity if reasons else Severity.INFO,
                    zone_ids=[door.id, *(z.id for z in area)],
                    objects=people,
                    attributes={
                        "door_state": "open",
                        "persons": len(people),
                        "staff_ids": staff_ids,
                        "alert_reasons": reasons,
                    },
                    dedupe_key=door.id,
                    bypass_suppression=not reasons,
                )
            )
        return out


@register
class CrowdDistraction(Rule):
    """>= N customers at a counter served by <= M staff, with rapid movement (distraction theft)."""

    rule_id = "jewellery.security.crowd_distraction"
    pack = "jewellery.security"
    phase = "v1.5"
    default_severity = Severity.HIGH
    default_cooldown_s = 300.0
    default_schedule_mode = ScheduleMode.DURING
    zone_kinds = (ZoneKind.CUSTOMER, ZoneKind.STAFF)
    requires_zones = True

    class Params(Rule.Params):
        min_customers: int = Field(3, ge=2)
        max_staff: int = Field(1, ge=0)
        min_mean_speed: float = Field(0.12, ge=0)  # normalised frame units / s
        min_duration_s: float = Field(3.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=1.5)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out: list[Candidate] = []
        persons = obs.of(PERSON)
        for g, zs in groups(self.zones(ctx)).items():
            cust_z = [z for z in zs if z.kind is ZoneKind.CUSTOMER]
            staff_z = [z for z in zs if z.kind is ZoneKind.STAFF]
            if not cust_z:
                continue
            customers = [
                t for t in persons if any(in_zone(t, z) for z in cust_z) and not t.attributes.get("staff_id")
            ]
            staff = [t for t in persons if is_staff(t, staff_z)]
            speed = sum(t.speed for t in customers) / len(customers) if customers else 0.0
            cond = (
                len(customers) >= p.min_customers and len(staff) <= p.max_staff and speed >= p.min_mean_speed
            )
            dur = self._s.update(g, obs.t, cond, p.min_duration_s)
            if dur is not None:
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=min(
                            1.0, 0.5 + 0.1 * (len(customers) - p.min_customers) + mean_conf(customers) / 2
                        ),
                        zone_ids=[z.id for z in zs],
                        objects=customers + staff,
                        attributes={
                            "customers": len(customers),
                            "staff": len(staff),
                            "mean_speed": round(speed, 3),
                        },
                        dedupe_key=g,
                    )
                )
        return out


# ============================================================================== COUNTER
def _trays_in(obs: FrameObservation, zones: list[Zone], min_score: float) -> list[Track]:
    return [t for t in obs.of(TRAY) if t.score >= min_score and any(in_zone(t, z, "centre") for z in zones)]


@register
class TrayOutTooLong(Rule):
    rule_id = "jewellery.counter.tray_out_too_long"
    pack = "jewellery.counter"
    default_severity = Severity.HIGH
    default_cooldown_s = 900.0
    zone_kinds = (ZoneKind.COUNTER,)
    requires_zones = True

    class Params(Rule.Params):
        max_minutes: float = Field(10.0, gt=0)
        gap_s: float = Field(20.0, ge=0)  # tolerate occlusion by hands / heads
        min_score: float = Field(0.5, ge=0, le=1)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=self.params.gap_s, ttl_s=self.params.max_minutes * 120)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        for zone in self.zones(ctx):
            trays = _trays_in(obs, [zone], p.min_score)
            dur = self._s.update(zone.id, obs.t, bool(trays), p.max_minutes * 60)
            if dur is not None:
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=mean_conf(trays),
                        zone_ids=[zone.id],
                        objects=trays,
                        attributes={
                            "duration_s": round(dur),
                            "trays": len(trays),
                            "limit_s": p.max_minutes * 60,
                        },
                        dedupe_key=zone.id,
                    )
                )
        return out


@register
class CustomerAloneWithTray(Rule):
    rule_id = "jewellery.counter.customer_alone_with_tray"
    pack = "jewellery.counter"
    default_severity = Severity.HIGH
    default_cooldown_s = 300.0
    zone_kinds = (ZoneKind.COUNTER, ZoneKind.CUSTOMER, ZoneKind.STAFF)
    requires_zones = True

    class Params(Rule.Params):
        max_alone_s: float = Field(10.0, ge=0)
        min_score: float = Field(0.5, ge=0, le=1)
        gap_s: float = Field(2.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=self.params.gap_s)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        persons = obs.of(PERSON)
        for g, zs in groups(self.zones(ctx)).items():
            counter = [z for z in zs if z.kind is ZoneKind.COUNTER]
            cust = [z for z in zs if z.kind is ZoneKind.CUSTOMER]
            staff_z = [z for z in zs if z.kind is ZoneKind.STAFF]
            if not (counter and cust and staff_z):
                continue
            trays = _trays_in(obs, counter, p.min_score)
            customers = [
                t for t in persons if any(in_zone(t, z) for z in cust) and not t.attributes.get("staff_id")
            ]
            staff = [t for t in persons if is_staff(t, staff_z)]
            cond = bool(trays) and bool(customers) and not staff
            dur = self._s.update(g, obs.t, cond, p.max_alone_s)
            if dur is not None:
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=min(mean_conf(trays), mean_conf(customers)),
                        zone_ids=[z.id for z in zs],
                        objects=trays + customers,
                        attributes={
                            "alone_s": round(dur, 1),
                            "customers": len(customers),
                            "trays": len(trays),
                        },
                        dedupe_key=g,
                    )
                )
        return out


@register
class CounterUnattended(Rule):
    rule_id = "jewellery.counter.counter_unattended"
    pack = "jewellery.counter"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 1800.0
    default_schedule_mode = ScheduleMode.DURING
    zone_kinds = (ZoneKind.STAFF,)
    requires_zones = True

    class Params(Rule.Params):
        max_empty_minutes: float = Field(5.0, gt=0)
        gap_s: float = Field(5.0, ge=0)  # staff must be back for this long to reset

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=self.params.gap_s, ttl_s=86400)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        persons = obs.of(PERSON)
        for zone in self.zones(ctx):
            empty = not any(in_zone(t, zone) for t in persons)
            dur = self._s.update(zone.id, obs.t, empty, p.max_empty_minutes * 60)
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
class TrayCount(Rule):
    """Trays taken out vs returned per counter session (v1.5).

    With a LINE zone (between showcase and counter) crossings are counted directionally; the line's
    ``in_direction`` marks "tray taken out to the counter". Without a line, a tray track that
    appears on the counter counts as out and one that disappears for ``lost_s`` counts as returned.
    A session closes after ``close_after_s`` with no tray on the counter; out != in => alert.
    """

    rule_id = "jewellery.counter.tray_count"
    pack = "jewellery.counter"
    phase = "v1.5"
    default_severity = Severity.HIGH
    default_cooldown_s = 0.0
    zone_kinds = (ZoneKind.COUNTER, ZoneKind.LINE)
    requires_zones = True

    class Params(Rule.Params):
        close_after_s: float = Field(180.0, gt=0)
        lost_s: float = Field(8.0, gt=0)
        min_score: float = Field(0.5, ge=0, le=1)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._out = 0
        self._in = 0
        self._session_start: float | None = None
        self._last_activity = 0.0
        self._prev: dict[str, tuple[float, float]] = {}
        self._last_seen: dict[str, float] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        counters = self.zones(ctx, ZoneKind.COUNTER)
        lines = self.zones(ctx, ZoneKind.LINE)
        trays = [t for t in obs.of(TRAY) if t.score >= p.min_score]
        on_counter = [t for t in trays if any(in_zone(t, z, "centre") for z in counters)]
        if lines:
            for t in trays:
                prev = self._prev.get(t.track_id)
                if prev is not None:
                    for ln in lines:
                        d = crossing_direction(prev, t.centre, ln)
                        if d > 0:
                            self._out += 1
                        elif d < 0:
                            self._in += 1
                        if d:
                            self._touch(obs.t)
                self._prev[t.track_id] = t.centre
        else:
            for t in on_counter:
                if t.track_id not in self._last_seen:
                    self._out += 1
                    self._touch(obs.t)
                self._last_seen[t.track_id] = obs.t
            for tid, last in list(self._last_seen.items()):
                if obs.t - last > p.lost_s:
                    del self._last_seen[tid]
                    self._in += 1
                    self._touch(obs.t)
        if on_counter:
            self._last_activity = obs.t
        if len(self._prev) > 200:
            live = {t.track_id for t in trays}
            self._prev = {k: v for k, v in self._prev.items() if k in live}
        if self._session_start is None or obs.t - self._last_activity < p.close_after_s or on_counter:
            return []
        # close session
        out_n, in_n, start = self._out, self._in, self._session_start
        self._out = self._in = 0
        self._session_start = None
        mismatch = out_n != in_n
        return [
            self.candidate(
                obs,
                started_at=start,
                ended_at=self._last_activity,
                confidence=0.7 if mismatch else 0.9,
                severity=self.severity if mismatch else Severity.INFO,
                zone_ids=[z.id for z in counters + lines],
                attributes={
                    "trays_out": out_n,
                    "trays_in": in_n,
                    "outcome": "mismatch" if mismatch else "balanced",
                },
                bypass_suppression=not mismatch,
            )
        ]

    def _touch(self, t: float) -> None:
        if self._session_start is None:
            self._session_start = t
        self._last_activity = t


@register
class ItemSwapSuspicion(Rule):
    """v2 research: customer's wrist enters a tray then moves to the hip/pocket region shortly after.

    Behind tenant flag ``item_swap_v2`` and always VLM-verified.
    """

    rule_id = "jewellery.counter.item_swap_suspicion"
    pack = "jewellery.counter"
    phase = "v2"
    feature_flag = "item_swap_v2"
    always_verify = True
    default_severity = Severity.HIGH
    default_cooldown_s = 120.0
    zone_kinds = (ZoneKind.CUSTOMER, ZoneKind.STAFF)
    needs = frozenset({"pose"})

    class Params(Rule.Params):
        window_s: float = Field(4.0, gt=0)
        tray_margin: float = Field(0.01, ge=0)
        pocket_radius: float = Field(0.6, gt=0)  # x torso length
        min_kp_score: float = Field(0.3, ge=0, le=1)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._left_tray: dict[str, float] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        trays = obs.of(TRAY)
        staff_z = self.zones(ctx, ZoneKind.STAFF)
        out = []
        for t in obs.of(PERSON):
            if is_staff(t, staff_z):
                continue
            kps = t.attributes.get("keypoints")
            if not isinstance(kps, list | tuple) or len(kps) < 17:
                continue
            wrists = [kps[i] for i in (L_WRIST, R_WRIST) if kps[i][2] >= p.min_kp_score]
            if any(contains_point(tr.bbox, (w[0], w[1]), p.tray_margin) for w in wrists for tr in trays):
                self._left_tray[t.track_id] = obs.t  # still / again in the tray
                continue
            left = self._left_tray.get(t.track_id)
            if left is None or obs.t - left > p.window_s:
                continue
            hips = [kps[i] for i in (L_HIP, R_HIP) if kps[i][2] >= p.min_kp_score]
            shoulders = [kps[i] for i in (L_SHOULDER, R_SHOULDER) if kps[i][2] >= p.min_kp_score]
            if not hips or not shoulders:
                continue
            hip = (sum(h[0] for h in hips) / len(hips), sum(h[1] for h in hips) / len(hips))
            sh = (
                sum(s[0] for s in shoulders) / len(shoulders),
                sum(s[1] for s in shoulders) / len(shoulders),
            )
            torso = max(math.dist(hip, sh), 1e-3)
            near = [w for w in wrists if math.dist((w[0], w[1]), hip) <= p.pocket_radius * torso]
            if near:
                del self._left_tray[t.track_id]
                out.append(
                    self.candidate(
                        obs,
                        started_at=left,
                        confidence=0.5,
                        objects=[t, *trays],
                        attributes={"pattern": "tray_to_pocket", "elapsed_s": round(obs.t - left, 2)},
                        dedupe_key=t.track_id,
                    )
                )
        for k in [k for k, v in self._left_tray.items() if obs.t - v > 4 * p.window_s]:
            del self._left_tray[k]
        return out


# ============================================================================== STAFF
@register
class PhoneUse(Rule):
    rule_id = "jewellery.staff.phone_use"
    pack = "jewellery.staff"
    default_severity = Severity.LOW
    default_cooldown_s = 900.0
    default_schedule_mode = ScheduleMode.DURING
    zone_kinds = (ZoneKind.STAFF,)
    requires_zones = True
    needs = frozenset({"phone"})

    class Params(Rule.Params):
        min_duration_s: float = Field(30.0, ge=0)
        min_score: float = Field(0.5, ge=0, le=1)
        gap_s: float = Field(3.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=self.params.gap_s)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        phones = [ph for ph in obs.of(PHONE) if ph.score >= p.min_score]
        out = []
        seen: set[str] = set()
        for t in obs.of(PERSON):
            if not any(in_zone(t, z) for z in zones):
                continue
            seen.add(t.track_id)
            x1, y1, x2, y2 = t.bbox
            upper = (x1, y1, x2, y1 + 0.75 * (y2 - y1))
            holding = t.attr("phone_in_hand") >= p.min_score or any(
                contains_point(upper, ph.centre) for ph in phones
            )
            dur = self._s.update(t.track_id, obs.t, holding, p.min_duration_s)
            if dur is not None:
                out.append(
                    self.candidate(
                        obs,
                        started_at=obs.t - dur,
                        confidence=max(t.attr("phone_in_hand"), mean_conf(phones)),
                        zone_ids=[z.id for z in zones if in_zone(t, z)],
                        objects=[t],
                        attributes={"duration_s": round(dur), "staff_id": t.attributes.get("staff_id")},
                        dedupe_key=str(t.attributes.get("staff_id") or t.track_id),
                    )
                )
        self._s.tick(obs.t, seen)
        return out


@register
class StaffAbsence(Rule):
    """Named (consented, face-enrolled) staff not seen at their post for too long during hours."""

    rule_id = "jewellery.staff.staff_absence"
    pack = "jewellery.staff"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 3600.0
    default_schedule_mode = ScheduleMode.DURING
    needs = frozenset({"face"})

    class Params(Rule.Params):
        staff_ids: list[str] = Field(default_factory=list)
        max_absent_minutes: float = Field(15.0, gt=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._last: dict[str, float] = {}
        self._alerted: set[str] = set()

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        for t in obs.of(PERSON):
            sid = t.attributes.get("staff_id")
            if sid and (not zones or any(in_zone(t, z) for z in zones)):
                self._last[str(sid)] = obs.t
                self._alerted.discard(str(sid))
        out = []
        for sid in p.staff_ids:
            last = self._last.setdefault(sid, obs.t)  # shift start counts as last seen
            if sid not in self._alerted and obs.t - last > p.max_absent_minutes * 60:
                self._alerted.add(sid)
                out.append(
                    self.candidate(
                        obs,
                        started_at=last,
                        confidence=0.8,
                        zone_ids=[z.id for z in zones],
                        attributes={"staff_id": sid, "absent_s": round(obs.t - last)},
                        dedupe_key=sid,
                    )
                )
        return out

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._last.clear()
        self._alerted.clear()


@register
class FaceAttendance(Rule):
    """Consented staff attendance (YuNet + SFace); emits in/out records. Never processes customers:
    the pipeline only attaches ``staff_id`` when a face matches a consented template of this tenant."""

    rule_id = "jewellery.staff.face_attendance"
    pack = "jewellery.staff"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    needs = frozenset({"face"})

    class Params(Rule.Params):
        session_gap_s: float = Field(1800.0, gt=0)
        min_similarity: float = Field(0.0, ge=0, le=1)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._last: dict[str, float] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out = []
        for t in obs.of(PERSON):
            sid = t.attributes.get("staff_id")
            if not sid or t.attr("face_similarity", 1.0) < p.min_similarity:
                continue
            sid = str(sid)
            last = self._last.get(sid)
            if last is None or obs.t - last > p.session_gap_s:
                if last is not None:
                    out.append(self._record(obs, sid, "out", last))
                out.append(self._record(obs, sid, "in", obs.t, t))
            self._last[sid] = obs.t
        for sid, last in list(self._last.items()):
            if obs.t - last > p.session_gap_s:
                del self._last[sid]
                out.append(self._record(obs, sid, "out", last))
        return out

    def _record(
        self, obs: FrameObservation, sid: str, direction: str, at: float, t: Track | None = None
    ) -> Candidate:
        return self.candidate(
            obs,
            started_at=at,
            ended_at=at if direction == "out" else None,
            confidence=t.attr("face_similarity", 0.9) if t else 0.9,
            objects=[t] if t else [],
            attributes={
                "staff_id": sid,
                "direction": direction,
                "at": datetime.fromtimestamp(at, UTC).isoformat(),
            },
            dedupe_key=f"{sid}:{direction}:{int(at)}",
            bypass_suppression=True,
        )


@register
class WorkshopZoneViolation(Rule):
    """v2: unauthorised person in the karigar workshop / gold-handling zone."""

    rule_id = "jewellery.staff.workshop_zone_violation"
    pack = "jewellery.staff"
    phase = "v2"
    default_severity = Severity.HIGH
    default_cooldown_s = 600.0
    zone_kinds = (ZoneKind.WORKSHOP,)
    requires_zones = True
    needs = frozenset({"face"})

    class Params(Rule.Params):
        authorised_staff_ids: list[str] = Field(default_factory=list)
        min_duration_s: float = Field(10.0, ge=0)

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
                sid = t.attributes.get("staff_id")
                ok = bool(sid) and (not p.authorised_staff_ids or sid in p.authorised_staff_ids)
                key = f"{zone.id}:{t.track_id}"
                seen.add(key)
                dur = self._s.update(key, obs.t, not ok, p.min_duration_s)
                if dur is not None:
                    out.append(
                        self.candidate(
                            obs,
                            started_at=obs.t - dur,
                            confidence=t.score,
                            zone_ids=[zone.id],
                            objects=[t],
                            attributes={"identified_staff_id": sid},
                            dedupe_key=zone.id,
                        )
                    )
        self._s.tick(obs.t, seen)
        return out


# ============================================================================== SALES
@register
class Footfall(Rule):
    """Door line-crossing counts, emitted as hourly (tenant-local) summaries."""

    rule_id = "jewellery.sales.footfall"
    pack = "jewellery.sales"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    zone_kinds = (ZoneKind.LINE,)
    requires_zones = True

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._prev: dict[str, tuple[float, float]] = {}
        self._in = 0
        self._out = 0
        self._bucket: datetime | None = None

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        lines = self.zones(ctx)
        local = obs.ts.astimezone(tz(ctx.timezone)).replace(minute=0, second=0, microsecond=0)
        out: list[Candidate] = []
        if self._bucket is None:
            self._bucket = local
        elif local != self._bucket:
            if self._in or self._out:
                out.append(
                    self.candidate(
                        obs,
                        started_at=self._bucket.astimezone(UTC),
                        ended_at=local.astimezone(UTC),
                        confidence=0.9,
                        zone_ids=[z.id for z in lines],
                        attributes={
                            "hour_start_local": self._bucket.isoformat(),
                            "in": self._in,
                            "out": self._out,
                        },
                        bypass_suppression=True,
                    )
                )
            self._bucket, self._in, self._out = local, 0, 0
        live = set()
        for t in obs.of(PERSON):
            live.add(t.track_id)
            prev = self._prev.get(t.track_id)
            if prev is not None:
                for ln in lines:
                    d = crossing_direction(prev, t.foot, ln)
                    if d > 0:
                        self._in += 1
                    elif d < 0:
                        self._out += 1
            self._prev[t.track_id] = t.foot
        if len(self._prev) > 500:
            self._prev = {k: v for k, v in self._prev.items() if k in live}
        return out


@register
class CounterDwell(Rule):
    """Customer visit sessions per counter (dwell). Joined with ERP bills downstream for walk-outs
    and conversion (gateway / ai-brain own the ERP join)."""

    rule_id = "jewellery.sales.counter_dwell"
    pack = "jewellery.sales"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    default_schedule_mode = ScheduleMode.DURING
    zone_kinds = (ZoneKind.CUSTOMER,)
    requires_zones = True

    class Params(Rule.Params):
        min_dwell_s: float = Field(20.0, ge=0)
        exit_grace_s: float = Field(5.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._sessions: dict[tuple[str, str], list[float]] = {}  # (zone, track) -> [start, last]

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        for t in obs.of(PERSON):
            if t.attributes.get("staff_id"):
                continue
            for z in zones:
                if in_zone(t, z):
                    s = self._sessions.setdefault((z.id, t.track_id), [obs.t, obs.t])
                    s[1] = obs.t
        return self._flush(obs, zones, p, force=False)

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._sessions.clear()

    def _flush(self, obs: FrameObservation, zones: list[Zone], p: Any, force: bool) -> list[Candidate]:
        out = []
        groups_by_id = {z.id: z.group for z in zones}
        for (zid, tid), (start, last) in list(self._sessions.items()):
            if force or obs.t - last > p.exit_grace_s:
                del self._sessions[(zid, tid)]
                if last - start >= p.min_dwell_s:
                    out.append(
                        self.candidate(
                            obs,
                            started_at=start,
                            ended_at=last,
                            confidence=0.8,
                            zone_ids=[zid],
                            attributes={
                                "visitor_track": tid,
                                "dwell_s": round(last - start, 1),
                                "counter": groups_by_id.get(zid),
                            },
                            bypass_suppression=True,
                        )
                    )
        return out
