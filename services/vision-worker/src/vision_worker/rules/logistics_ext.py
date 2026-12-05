"""Logistics additions: smoking (BL-27), dock door open without a truck (BL-30), load / unload
activity segments per dock tied to a shipment / LR reference (BL-24), gate photo set with seal
capture and seal mismatch (BL-23).

Forklift-pedestrian proximity and PPE already exist in :mod:`vision_worker.rules.logistics`.
"""

from __future__ import annotations

from typing import Any

from pydantic import Field

from vision_worker.domain import (
    CARTON_CLASSES,
    CIGARETTE,
    FORKLIFT,
    PERSON,
    TRUCK_CLASSES,
    VEHICLE_CLASSES,
    Candidate,
    FrameObservation,
    Severity,
    Track,
)
from vision_worker.geometry import Zone, ZoneKind, crossing_direction, iou
from vision_worker.rules.base import CameraContext, KeyedSustained, Rule, groups, in_zone, mean_conf, register
from vision_worker.rules.behaviour import NOSE, frame_aspect
from vision_worker.rules.premises import OPEN_STATES, shutter_states
from vision_worker.scene import zone_bbox

L_WRIST, R_WRIST = 9, 10


def _trucks_in(obs: FrameObservation, zone: Zone) -> list[Track]:
    return [t for t in obs.of_set(TRUCK_CLASSES) if zone.contains_bbox(t.bbox, 0.3)]


def hand_to_mouth(t: Track, aspect: float, max_dist: float = 0.22) -> bool:
    """Wrist within ``max_dist`` person-heights of the nose (COCO keypoints)."""
    kps = t.attributes.get("keypoints")
    if not isinstance(kps, list | tuple) or len(kps) < 11:
        return False
    nose = kps[NOSE]
    if len(nose) < 3 or nose[2] < 0.3:
        return False
    h = max(t.bbox[3] - t.bbox[1], 1e-3)
    for wi in (L_WRIST, R_WRIST):
        w = kps[wi]
        if len(w) >= 3 and w[2] >= 0.3:
            d = (((w[0] - nose[0]) * aspect) ** 2 + (w[1] - nose[1]) ** 2) ** 0.5
            if d / h <= max_dist:
                return True
    return False


# ============================================================================== SMOKING (BL-27)
@register
class Smoking(Rule):
    """Smoking near stock: a crop classifier (``smoking`` attribute) and / or a cigarette detection
    at the upper body, corroborated by repeated hand-to-mouth gestures (pose). Gestures alone
    (drinking, eating) never fire. Zone + schedule limited, always VLM-verified."""

    rule_id = "logistics.safety.smoking"
    pack = "logistics.safety"
    default_severity = Severity.HIGH
    default_cooldown_s = 1800.0
    always_verify = True
    needs = frozenset({"smoking", "body_pose"})

    class Params(Rule.Params):
        classifier_score: float = Field(0.7, ge=0, le=1)
        classifier_min_s: float = Field(4.0, ge=0)
        cigarette_score: float = Field(0.35, ge=0, le=1)
        window_s: float = Field(60.0, gt=0)
        min_gestures: int = Field(2, ge=1)
        min_cigarette_hits: int = Field(3, ge=1)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._clf = KeyedSustained(gap_s=2.0, ttl_s=600)
        self._gestures: dict[str, list[float]] = {}
        self._cig: dict[str, list[float]] = {}
        self._in_gesture: dict[str, bool] = {}
        self._fired: dict[str, float] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        zones = self.zones(ctx)
        aspect = frame_aspect(obs)
        cigs = [c for c in obs.of(CIGARETTE) if c.score >= p.cigarette_score]
        out: list[Candidate] = []
        seen: set[str] = set()
        for t in obs.of(PERSON):
            if zones and not any(in_zone(t, z) for z in zones):
                continue
            tid = t.track_id
            seen.add(tid)
            x1, y1, x2, y2 = t.bbox
            upper = (x1, y1, x2, y1 + 0.55 * (y2 - y1))
            if any(iou(c.bbox, upper) > 0 for c in cigs):
                self._cig.setdefault(tid, []).append(obs.t)
            g = hand_to_mouth(t, aspect)
            if g and not self._in_gesture.get(tid, False):
                self._gestures.setdefault(tid, []).append(obs.t)  # count gesture onsets, not frames
            self._in_gesture[tid] = g
            for d in (self._gestures, self._cig):
                if tid in d:
                    d[tid] = [x for x in d[tid] if obs.t - x <= p.window_s]
            n_g, n_c = len(self._gestures.get(tid, [])), len(self._cig.get(tid, []))
            score = t.attr("smoking", 0.0)
            clf_dur = self._clf.update(tid, obs.t, score >= p.classifier_score, p.classifier_min_s)
            evidence = None
            if clf_dur is not None:
                evidence = "classifier"
            elif n_c >= p.min_cigarette_hits and (n_g >= 1 or score >= p.classifier_score * 0.6):
                evidence = "cigarette_detection"
            elif n_g >= p.min_gestures and (n_c >= 1 or score >= p.classifier_score * 0.6):
                evidence = "gesture"
            if evidence is None:
                continue
            last = self._fired.get(tid)
            if last is not None and obs.t - last < p.window_s:
                continue  # one candidate per person per window (engine cooldown does the rest)
            self._fired[tid] = obs.t
            self._gestures.pop(tid, None)
            self._cig.pop(tid, None)
            out.append(
                self.candidate(
                    obs,
                    confidence=max(score, 0.5) * t.score,
                    zone_ids=[z.id for z in zones if in_zone(t, z)],
                    objects=[t, *[c for c in cigs if iou(c.bbox, upper) > 0]],
                    attributes={
                        "evidence": evidence,
                        "smoking_score": round(score, 3),
                        "gestures": n_g,
                        "cigarette_hits": n_c,
                    },
                    dedupe_key=tid,
                )
            )
        self._clf.tick(obs.t, seen)
        for hist in (self._gestures, self._cig):
            for k in [k for k in hist if k not in seen and len(hist) > 200]:
                del hist[k]
        for k in [k for k in self._in_gesture if k not in seen and len(self._in_gesture) > 200]:
            del self._in_gesture[k]
        for k in [k for k, v in self._fired.items() if obs.t - v > p.window_s]:
            del self._fired[k]
        return out


# ============================================================================== DOCK DOOR (BL-30)
@register
class DockDoorOpenNoTruck(Rule):
    """Dock shutter open with no truck docked for ``open_minutes`` (``armed_open_minutes`` and
    ``high`` when armed / after hours: theft and cold-chain loss)."""

    rule_id = "logistics.dock.door_open_no_truck"
    pack = "logistics.dock"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 1800.0
    always_verify = True
    zone_kinds = (ZoneKind.DOCK_DOOR, ZoneKind.DOCK)
    requires_zones = True
    needs = frozenset({"shutter_state"})

    class Params(Rule.Params):
        open_minutes: float = Field(10.0, ge=0)
        armed_open_minutes: float = Field(2.0, ge=0)
        armed_severity: Severity = Severity.HIGH

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=20.0, ttl_s=86400)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        states = shutter_states(obs)
        armed = ctx.is_armed(obs.ts)
        limit = (p.armed_open_minutes if armed else p.open_minutes) * 60
        out = []
        for g, zs in groups(self.zones(ctx)).items():
            doors = [z for z in zs if z.kind is ZoneKind.DOCK_DOOR]
            docks = [z for z in zs if z.kind is ZoneKind.DOCK] or doors
            for door in doors:
                st = states.get(door.id)
                if st is None:
                    continue
                truck = any(_trucks_in(obs, d) for d in docks)
                cond = st["state"] in OPEN_STATES and not truck
                dur = self._s.update(door.id, obs.t, cond, limit)
                if dur is not None:
                    out.append(
                        self.candidate(
                            obs,
                            started_at=obs.t - dur,
                            confidence=float(st.get("confidence", 0.8)) * 0.9,
                            severity=p.armed_severity if armed else self.severity,
                            zone_ids=[z.id for z in zs],
                            attributes={
                                "state": st["state"],
                                "open_s": round(dur),
                                "armed": armed,
                                "dock": g,
                            },
                            dedupe_key=door.id,
                        )
                    )
        return out


# ============================================================================== ACTIVITY SEGMENTS (BL-24)
@register
class DockActivitySegment(Rule):
    """Load / unload activity segments per dock: starts when a docked truck sees activity (people /
    forklifts moving or cartons in the activity zone), ends after ``idle_gap_s`` of no activity or
    when the truck leaves. The record carries the shipment / LR reference assigned to the dock
    (``dock_assignments``), the plate if read, carton crossings and proof frames."""

    rule_id = "logistics.dock.activity_segment"
    pack = "logistics.dock"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    zone_kinds = (ZoneKind.DOCK, ZoneKind.DOCK_ACTIVITY, ZoneKind.LINE)
    requires_zones = True

    class Params(Rule.Params):
        idle_gap_s: float = Field(120.0, gt=0)
        min_segment_s: float = Field(60.0, ge=0)
        min_activity_speed: float = Field(0.01, ge=0)
        proof_frames: int = Field(3, ge=0, le=8)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._seg: dict[str, dict[str, Any]] = {}
        self._prev: dict[str, tuple[float, float]] = {}
        self._counted: set[str] = set()

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out: list[Candidate] = []
        actors = obs.of(PERSON, FORKLIFT) + obs.of_set(CARTON_CLASSES)
        for g, zs in groups(self.zones(ctx)).items():
            docks = [z for z in zs if z.kind is ZoneKind.DOCK]
            if not docks:
                continue
            act_z = [z for z in zs if z.kind is ZoneKind.DOCK_ACTIVITY] or docks
            lines = [z for z in zs if z.kind is ZoneKind.LINE]
            trucks = [t for d in docks for t in _trucks_in(obs, d)]
            busy = [
                a
                for a in actors
                if any(in_zone(a, z, "centre") for z in act_z)
                and (a.speed >= p.min_activity_speed or a.cls in CARTON_CLASSES)
            ]
            seg = self._seg.get(g)
            if trucks and busy:
                if seg is None:
                    seg = self._seg[g] = {
                        "start": obs.t,
                        "last_active": obs.t,
                        "active_s": 0.0,
                        "last_t": obs.t,
                        "plate": None,
                        "loaded": 0,
                        "unloaded": 0,
                        "peak_people": 0,
                    }
                seg["active_s"] += min(obs.t - seg["last_t"], 5.0)
                seg["last_active"] = obs.t
                seg["peak_people"] = max(seg["peak_people"], sum(1 for a in busy if a.cls == PERSON))
            if seg is not None:
                seg["last_t"] = obs.t
                plate = next((str(t.attributes["plate"]) for t in trucks if t.attributes.get("plate")), None)
                seg["plate"] = seg["plate"] or plate
                for c in obs.of_set(CARTON_CLASSES):
                    prev = self._prev.get(c.track_id)
                    if prev is not None and c.track_id not in self._counted:
                        for ln in lines:
                            d = crossing_direction(prev, c.centre, ln)
                            if d:
                                self._counted.add(c.track_id)
                                seg["loaded" if d > 0 else "unloaded"] += 1
                if obs.t - seg["last_active"] > p.idle_gap_s or not trucks:
                    del self._seg[g]
                    if seg["last_active"] - seg["start"] >= p.min_segment_s:
                        out.append(self._emit(obs, ctx, g, zs, docks, seg, p))
            for c in obs.of_set(CARTON_CLASSES):
                self._prev[c.track_id] = c.centre
        if len(self._prev) > 2000:
            live = {t.track_id for t in obs.tracks}
            self._prev = {k: v for k, v in self._prev.items() if k in live}
            self._counted &= live
        return out

    def _emit(
        self,
        obs: FrameObservation,
        ctx: CameraContext,
        group: str,
        zs: list[Zone],
        docks: list[Zone],
        seg: dict[str, Any],
        p: Any,
    ) -> Candidate:
        ref: dict[str, str] = {}
        for key in [d.id for d in docks] + [group]:
            if key in ctx.dock_refs:
                ref = ctx.dock_refs[key]
                break
        loaded, unloaded = seg["loaded"], seg["unloaded"]
        direction = "loading" if loaded > unloaded else "unloading" if unloaded > loaded else "unknown"
        c = self.candidate(
            obs,
            started_at=seg["start"],
            ended_at=seg["last_active"],
            confidence=0.85,
            zone_ids=[z.id for z in zs],
            attributes={
                "dock": group if group != "_default" else docks[0].id,
                "active_s": round(seg["active_s"]),
                "segment_s": round(seg["last_active"] - seg["start"]),
                "plate": seg["plate"],
                "shipment_ref": ref.get("shipment_ref"),
                "lr_number": ref.get("lr_number"),
                "direction": direction,
                "cartons_loaded": loaded,
                "cartons_unloaded": unloaded,
                "peak_people": seg["peak_people"],
            },
            dedupe_key=f"{group}:{round(seg['start'])}",
            bypass_suppression=True,
        )
        c.extra_snapshots = p.proof_frames
        return c

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._seg.clear()


# ============================================================================== GATE PHOTO SET (BL-23)
@register
class GatePhotoSet(Rule):
    """Every vehicle crossing a gate line yields a photo set: the best ``frames`` frames from the ring
    plus a seal close-up crop (SEAL zones) and the voted seal number when a seal OCR model runs.
    Seal number != the ERP's expected seal for that plate raises ``logistics.gate.seal_mismatch``.
    The gateway attaches the set to the vehicle log row (plate + time window across gate cameras)."""

    rule_id = "logistics.gate.photo_set"
    pack = "logistics.gate"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    zone_kinds = (ZoneKind.LINE, ZoneKind.SEAL)
    requires_zones = True
    needs = frozenset({"seal_ocr"})
    companion_rule_ids = ("logistics.gate.seal_mismatch",)

    class Params(Rule.Params):
        frames: int = Field(4, ge=1, le=8)
        wait_s: float = Field(6.0, ge=0)  # collect plate / seal votes after the crossing
        classes: tuple[str, ...] = tuple(sorted(VEHICLE_CLASSES))
        seal_min_confidence: float = Field(0.6, ge=0, le=1)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._prev: dict[str, tuple[float, float]] = {}
        self._pending: dict[str, tuple[float, int, str, Track]] = {}
        self._done: set[str] = set()

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        lines = [z for z in self.zones(ctx) if z.kind is ZoneKind.LINE]
        seals = [z for z in self.zones(ctx) if z.kind is ZoneKind.SEAL]
        vehicles = [t for t in obs.tracks if t.cls in p.classes]
        by_id = {v.track_id: v for v in vehicles}
        for v in vehicles:
            prev = self._prev.get(v.track_id)
            self._prev[v.track_id] = v.foot
            if prev is None or v.track_id in self._pending or v.track_id in self._done:
                continue
            for ln in lines:
                d = crossing_direction(prev, v.foot, ln)
                if d:
                    self._pending[v.track_id] = (obs.t, d, ln.id, v)
                    break
        out: list[Candidate] = []
        for tid, (t0, d, zid, last) in list(self._pending.items()):
            cur = by_id.get(tid, last)
            if obs.t - t0 < p.wait_s and tid in by_id:
                continue
            del self._pending[tid]
            self._done.add(tid)
            out.extend(self._emit(obs, ctx, cur, d, zid, t0, seals, p))
        if len(self._prev) > 500:
            self._prev = {k: v for k, v in self._prev.items() if k in by_id}
            self._done &= set(by_id)
        return out

    def _emit(
        self,
        obs: FrameObservation,
        ctx: CameraContext,
        v: Track,
        d: int,
        zid: str,
        t0: float,
        seals: list[Zone],
        p: Any,
    ) -> list[Candidate]:
        plate = v.attributes.get("plate")
        seal = obs.signals.get("seal_text")
        seal_no, seal_conf = None, 0.0
        if (
            isinstance(seal, dict)
            and seal.get("text")
            and float(seal.get("confidence", 0)) >= p.seal_min_confidence
        ):
            seal_no, seal_conf = str(seal["text"]), float(seal["confidence"])
        attrs: dict[str, Any] = {
            "direction": "entry" if d > 0 else "exit",
            "vehicle_class": v.cls,
            "plate": str(plate) if plate else None,
            "photo_count": p.frames,
            "seal_number": seal_no,
            "seal_confidence": round(seal_conf, 3) if seal_no else None,
            "gate_zone_id": zid,
        }
        c = self.candidate(
            obs,
            started_at=t0,
            confidence=mean_conf([v]),
            zone_ids=[zid, *[s.id for s in seals]],
            objects=[v],
            attributes=attrs,
            dedupe_key=f"{v.track_id}:{round(t0)}",
            bypass_suppression=True,
        )
        c.extra_snapshots = p.frames - 1  # + the main snapshot
        for s in seals:
            c.snapshot_crops[f"seal-{s.id}"] = zone_bbox(s)
        out = [c]
        expected = ctx.expected_seals.get(str(plate)) if plate else None
        if expected and seal_no and _norm_seal(expected) != _norm_seal(seal_no):
            m = self.candidate(
                obs,
                started_at=t0,
                confidence=min(seal_conf, 0.95),
                severity=Severity.MEDIUM,
                zone_ids=[s.id for s in seals],
                objects=[v],
                attributes={"plate": str(plate), "seal_number": seal_no, "expected_seal": expected},
                dedupe_key=f"seal:{plate}:{round(t0)}",
            )
            m.require_verification = False
            for s in seals:
                m.snapshot_crops[f"seal-{s.id}"] = zone_bbox(s)
            out.append(self.companion(m, "logistics.gate.seal_mismatch"))
        return out


def _norm_seal(s: str) -> str:
    return "".join(ch for ch in s.upper() if ch.isalnum())
