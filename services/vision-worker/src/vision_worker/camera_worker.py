"""Per-camera pipeline: intake -> decode -> tamper/profile -> batched detection -> tracking ->
secondary models -> rules -> suppression -> verification -> publication.

Each camera runs in its own asyncio task under a supervisor (crash isolation, A07): an exception
in one camera never affects another; the supervisor restarts it with backoff.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections import OrderedDict, deque
from dataclasses import dataclass
from dataclasses import field as dc_field
from datetime import UTC, datetime
from typing import Any

import cv2
import numpy as np
import structlog

from vision_worker import metrics as m
from vision_worker.appearance import describe
from vision_worker.camera_extras import CameraExtras, ExtrasConfig, FrameExtras, Outgoing
from vision_worker.config_store import CameraConfig, TenantConfig
from vision_worker.domain import (
    PERSON,
    PLATE,
    TRAY,
    VEHICLE_CLASSES,
    Candidate,
    FrameObservation,
    ImageArray,
    Severity,
    Track,
    VerificationStatus,
    never_suppress,
)
from vision_worker.emergency import EmergencyState
from vision_worker.geometry import Zone, ZoneKind, contains_point
from vision_worker.intake.mjpeg import JpegFrame
from vision_worker.learned_suppression import MAX_EXEMPLARS
from vision_worker.model_hub import ModelHub
from vision_worker.models.faces import StaffGallery
from vision_worker.models.secondary import crop
from vision_worker.plates import PlateVoter
from vision_worker.privacy import PrivacyMasker, encode_jpeg
from vision_worker.publisher import EventPublisher, SnapshotStore, build_event, uuid7, wants_clip
from vision_worker.rules.base import CameraContext
from vision_worker.rules.custom import CustomRule, VlmBudget
from vision_worker.rules.engine import CameraRuleEngine
from vision_worker.scheduler import BatchScheduler, Superseded
from vision_worker.schedules import DayNightSelector, tz
from vision_worker.suppression import Decision, SuppressionConfig
from vision_worker.tamper import TamperAnalyzer, TamperStatus, thumbnail
from vision_worker.tracing import current_traceparent, span
from vision_worker.tracking.bytetrack import ByteTracker
from vision_worker.verification import VerificationOutcome, VerificationResult, Verifier, verify_candidate

log = structlog.get_logger(__name__)


@dataclass
class RecentEvent:
    rule_id: str
    severity: str
    detected_at: datetime
    objects: list[tuple[str, tuple[float, float, float, float]]]  # (class, xyxy)
    exemplars: list[tuple[str, np.ndarray]]
    snapshot_key: str | None


@dataclass
class WorkerDeps:
    scheduler: BatchScheduler
    hub: ModelHub
    publisher: EventPublisher
    verifier: Verifier | None
    emergency: EmergencyState
    gallery: StaffGallery
    suppression: SuppressionConfig
    verify_min_severity: Any
    publish_rejected: bool
    verify_max_frames: int = 8
    tamper_interval_s: float = 5.0
    attr_interval_s: float = 1.0
    face_interval_s: float = 2.0
    frame_ring_size: int = 48
    max_inflight_events: int = 16
    pose_interval_s: float = 0.5  # body pose for fall / smoking / guard rules (BL-27, BL-28, BL-37)
    extras: ExtrasConfig = dc_field(default_factory=ExtrasConfig)
    vlm_budget: VlmBudget | None = None  # custom-rule VLM daily cost cap (BL-11)


class DoorStateModel:
    """ROI appearance model for safe/locker doors. Learns the *closed* look only when nobody is in
    the safe area and the ROI is close to the current reference, so an open door never becomes the
    reference."""

    def __init__(self, zone: Zone, open_threshold: float = 22.0) -> None:
        self.zone = zone
        self.thr = open_threshold
        self.ref: np.ndarray | None = None

    def _roi(self, img: ImageArray) -> np.ndarray:
        xs = [p[0] for p in self.zone.polygon]
        ys = [p[1] for p in self.zone.polygon]
        c = crop(img, (min(xs), min(ys), max(xs), max(ys)), pad=0.0)
        g = cv2.cvtColor(c, cv2.COLOR_BGR2GRAY) if c.ndim == 3 else c
        return cv2.resize(g, (48, 48), interpolation=cv2.INTER_AREA).astype(np.float32)

    def update(self, img: ImageArray, people_near: bool) -> str | None:
        roi = self._roi(img)
        if self.ref is None:
            if not people_near:
                self.ref = roi
            return None if self.ref is None else "closed"
        diff = float(np.abs(roi - self.ref).mean())
        if not people_near and diff < self.thr / 2:
            self.ref = 0.95 * self.ref + 0.05 * roi
        return "open" if diff >= self.thr else "closed"


class CameraWorker:
    def __init__(self, cam: CameraConfig, tenant: TenantConfig, deps: WorkerDeps) -> None:
        self.cam = cam
        self.tenant = tenant
        self.deps = deps
        self.ctx: CameraContext = tenant.context_for(cam)
        self.engine = CameraRuleEngine(
            self.ctx,
            cam.rules,
            deps.suppression,
            on_rule_error=lambda rid, e: m.RULE_ERRORS.labels(rule_id=rid).inc(),
        )
        self.tracker = ByteTracker(id_prefix=f"{cam.id[:8]}-")
        self.tamper = TamperAnalyzer()
        self.daynight = DayNightSelector(cam.day_night)
        self.ring: deque[tuple[float, bytes]] = deque(maxlen=deps.frame_ring_size)
        self._last_tamper = 0.0
        self._tamper_signal: dict[str, Any] | None = None
        self._profile: str = "day"
        self._attr_last: dict[tuple[str, str], float] = {}
        self._voters: dict[str, PlateVoter] = {}
        self._doors = {z.id: DoorStateModel(z) for z in cam.zones if z.kind is ZoneKind.SAFE_DOOR}
        self._inflight: set[asyncio.Task[None]] = set()
        self._sem = asyncio.Semaphore(deps.max_inflight_events)
        self.frames_analysed = 0
        self.last_frame_at: float | None = None
        self.extras = CameraExtras(
            tenant.tenant_id,
            cam.site_id,
            cam.id,
            cam.zones,
            self.ctx.timezone,
            self._extras_cfg(cam),
            embedder=deps.hub.appearance_embedder(tenant.tenant_id),
            heatmap=cam.heatmap,
            escrow=cam.escrow,
        )
        self.extras.set_suppressions(tenant.suppressions_for(cam.id))
        self._optional_models_for: frozenset[str] | None = None
        self.recent_events: OrderedDict[str, RecentEvent] = OrderedDict()
        self.sched_key = cam.id  # rule test-on-clip sandboxes use their own batch-scheduler slot
        self.last_tracks: list[Track] = []

    def _extras_cfg(self, cam: CameraConfig) -> ExtrasConfig:
        base = self.deps.extras
        return ExtrasConfig(
            quality_interval_s=base.quality_interval_s,
            quality_enabled=base.quality_enabled and cam.quality_enabled,
            hits_flush_s=base.hits_flush_s,
            state_dir=base.state_dir,
        )

    # ---------------------------------------------------------------- config hot reload
    def reconfigure(self, cam: CameraConfig, tenant: TenantConfig) -> None:
        """Swap rules/zones without dropping tracker state (P13: caller validated already)."""
        ctx = tenant.context_for(cam, self.ctx.gate_sightings)
        ctx.lockdown = self.ctx.lockdown
        ctx.armed = self.ctx.armed
        engine = CameraRuleEngine(
            ctx,
            cam.rules,
            self.deps.suppression,
            on_rule_error=lambda rid, e: m.RULE_ERRORS.labels(rule_id=rid).inc(),
        )
        # keep suppression memory so a reload cannot re-fire cooled-down alerts
        engine.suppressor = self.engine.suppressor
        engine.suppressor.cooldowns = {r.rule_id: r.cooldown_s for r in engine.rules}
        self.cam, self.tenant, self.ctx, self.engine = cam, tenant, ctx, engine
        self._doors = {
            z.id: self._doors.get(z.id) or DoorStateModel(z)
            for z in cam.zones
            if z.kind is ZoneKind.SAFE_DOOR
        }
        if cam.day_night != self.daynight.cfg:
            self.daynight = DayNightSelector(cam.day_night)
        self.extras.cfg = self._extras_cfg(cam)
        self.extras.reconfigure(cam.zones, ctx.timezone, cam.heatmap, cam.escrow)
        self.extras.set_suppressions(tenant.suppressions_for(cam.id))
        self._optional_models_for = None

    # ---------------------------------------------------------------- frame processing
    async def process(self, frame: JpegFrame) -> list[Candidate]:
        """Process one frame; returns the candidates handed to publication (for tests)."""
        cam = self.cam
        ts = frame.ts.timestamp()
        self.last_frame_at = time.monotonic()
        masker = self.extras.masker
        img: ImageArray | None = None
        jpeg = frame.jpeg
        if masker.active:
            # DPDP / BL-09: masked regions never reach detection, the VLM, snapshots or the ring.
            masked = await asyncio.to_thread(_decode_masked, frame.jpeg, masker)
            if masked is None:
                m.FRAMES_DROPPED.labels(reason="decode").inc()
                return []
            img, jpeg = masked
        self.ring.append((ts, jpeg))
        if self.deps.emergency.is_paused(self.tenant.tenant_id, cam.site_id, cam.id):
            m.FRAMES_DROPPED.labels(reason="paused").inc()
            return []
        self._refresh_emergency_state()
        if not self.deps.scheduler.due(cam.id):
            m.FRAMES_DROPPED.labels(reason="fps_gate").inc()
            return []
        if img is None:
            img = await asyncio.to_thread(_decode, frame.jpeg)
        if img is None:
            m.FRAMES_DROPPED.labels(reason="decode").inc()
            return []
        analysed = await self.analyse(img, jpeg, frame.ts)
        if analysed is None:
            return []
        decision, fx = analysed
        for out in fx.out:
            self._spawn_outgoing(out)
        for c in decision.passed:
            m.RULE_CANDIDATES.labels(rule_id=c.rule_id).inc()
            if c.rule_id == "platform.health.alert_storm" and c.attributes.get("phase") == "started":
                m.STORMS.inc()
            self._spawn(c, jpeg)
        return decision.passed

    def _refresh_emergency_state(self) -> None:
        em, cam = self.deps.emergency, self.cam
        self.ctx.lockdown = em.is_lockdown(self.tenant.tenant_id, cam.site_id, cam.id)
        self.ctx.armed = em.is_armed(self.tenant.tenant_id, cam.site_id, cam.id)

    async def analyse(
        self, img: ImageArray, jpeg: bytes, at: datetime, *, publish_side_effects: bool = True
    ) -> tuple[Decision, FrameExtras] | None:
        """Detection -> tracking -> secondary -> scene analyzers -> rules for one decoded (masked)
        frame. Shared by live processing and the rule test-on-clip runner (BL-11)."""
        cam = self.cam
        ts = at.timestamp()
        needs = self.engine.needs
        self._ensure_optional_models(needs)
        signals: dict[str, Any] = {}
        if ts - self._last_tamper >= self.deps.tamper_interval_s or self._tamper_signal is None:
            self._last_tamper = ts
            self._tamper_signal, self._profile = await asyncio.to_thread(self._tamper_and_profile, img, at)
        signals["tamper"] = self._tamper_signal
        signals["profile"] = self._profile
        fx = await asyncio.to_thread(
            self.extras.pre_detection, img, at, self._profile, self._clock_night(at), needs
        )
        signals.update(fx.signals)

        key = self.deps.hub.detector_key(cam.detector, self.tenant.tenant_id)
        try:
            with span("detect", camera_id=cam.id):
                dets = await self.deps.scheduler.submit(self.sched_key, key, img)
        except Superseded:
            return None
        self.frames_analysed += 1
        m.FRAMES_ANALYSED.labels(camera_id=cam.id).inc()
        tracks = self.tracker.update(dets, ts)
        self.last_tracks = tracks
        if needs:
            await asyncio.to_thread(self._secondary, img, tracks, needs, ts)
        if self._doors:
            persons = [t for t in tracks if t.cls == PERSON]
            safe = self.ctx.zones_of(ZoneKind.SAFE)
            signals["door_state"] = {}
            for zid, model in self._doors.items():
                near = any(z.contains(t.foot) for t in persons for z in safe) if safe else bool(persons)
                st = model.update(img, near)
                if st is not None:
                    signals["door_state"][zid] = st
        armed = self.ctx.is_armed(at)
        fx2 = FrameExtras()
        await asyncio.to_thread(
            self.extras.post_tracking,
            img,
            jpeg,
            at,
            tracks,
            fx2,
            needs=needs,
            roi_zones=self.engine.zones_needing("roi_change"),
            armed=armed and publish_side_effects,
            learning_allowed=not armed,
            index_appearance=publish_side_effects and self.tenant.appearance_search,
        )
        signals.update(fx2.signals)
        fx.out.extend(fx2.out)
        obs = FrameObservation(
            tenant_id=self.tenant.tenant_id,
            site_id=cam.site_id,
            camera_id=cam.id,
            ts=at,
            tracks=tracks,
            frame_size=(img.shape[1], img.shape[0]),
            signals=signals,
        )
        m.FRAME_AGE.observe(max(0.0, datetime.now(UTC).timestamp() - ts))
        pre = self.extras.pre_filter(img, at) if self.extras.suppressor.entries else None
        decision = self.engine.evaluate(obs, pre_filter=pre)
        for c, reason in decision.suppressed:
            m.SUPPRESSED.labels(rule_id=c.rule_id, reason=reason).inc()
            if reason == "learned":
                m.LEARNED_SUPPRESSED.labels(rule_id=c.rule_id).inc()
        if not publish_side_effects:
            fx.out.clear()
        return decision, fx

    def _clock_night(self, at: datetime) -> bool:
        h = at.astimezone(tz(self.ctx.timezone)).hour
        return h >= 20 or h < 6

    def _ensure_optional_models(self, needs: frozenset[str]) -> None:
        """Lazily attach the optional models the active rules need (seal OCR, shutter classifier)."""
        if self._optional_models_for == needs:
            return
        self._optional_models_for = needs
        tenant = self.tenant.tenant_id
        self.extras.seal_reader = self.deps.hub.secondary("seal_ocr", tenant) if "seal_ocr" in needs else None
        self.extras.shutter_classifier = (
            self.deps.hub.secondary("shutter", tenant) if "shutter_state" in needs else None
        )

    async def flush(self) -> None:
        """On camera release / shutdown: publish partial heat-map buckets, pending hits."""
        for out in self.extras.flush(datetime.now(UTC)):
            self._spawn_outgoing(out)

    def _tamper_and_profile(self, img: ImageArray, ts: datetime) -> tuple[dict[str, Any], str]:
        gray, sat = thumbnail(img)
        profile = self.daynight.update(ts, saturation=sat, luma=float(gray.mean())).value
        res = self.tamper.analyze_gray(gray, profile, sat)
        m.TAMPER_STATUS.labels(camera_id=self.cam.id).set(0 if res.status is TamperStatus.OK else 1)
        return (
            {
                "status": res.status.value,
                "luma": res.luma,
                "luma_std": res.luma_std,
                "lap_var": res.lap_var,
                "shift_frac": res.shift_frac,
                "ncc": res.ncc,
            },
            profile,
        )

    # ---------------------------------------------------------------- secondary models
    def _due(self, track_id: str, kind: str, ts: float, every: float) -> bool:
        k = (track_id, kind)
        last = self._attr_last.get(k)
        if last is not None and ts - last < every:
            return False
        self._attr_last[k] = ts
        return True

    def _secondary(self, img: ImageArray, tracks: list[Track], needs: frozenset[str], ts: float) -> None:
        tenant = self.tenant.tenant_id
        persons = [t for t in tracks if t.cls == PERSON]
        for cap in ("face_cover", "ppe", "phone", "smoking"):
            if cap not in needs:
                continue
            clf = self.deps.hub.secondary(cap, tenant)
            if clf is None:
                continue
            todo = [t for t in persons if self._due(t.track_id, cap, ts, self.deps.attr_interval_s)]
            if todo:
                for t, attrs in zip(todo, clf.classify([crop(img, t.bbox) for t in todo]), strict=True):
                    for k, v in attrs.items():
                        prev = t.attributes.get(k)
                        t.attributes[k] = v if not isinstance(prev, float) else 0.6 * v + 0.4 * prev
        if "plate" in needs:
            self._plates(img, tracks, tenant, ts)
        posed: set[str] = set()
        if "pose" in needs and self.ctx.flags.get("item_swap_v2", False):
            pose = self.deps.hub.secondary("pose", tenant)
            trays = [t for t in tracks if t.cls == TRAY]
            if pose is not None and trays:
                for t, kps in zip(persons, pose.estimate(img, [p.bbox for p in persons]), strict=True):
                    t.attributes["keypoints"] = kps
                    posed.add(t.track_id)
        if "body_pose" in needs and persons:
            # fall / smoking / guard-inactive: every person, throttled per track
            body = self.deps.hub.secondary("body_pose", tenant)
            todo = [
                t
                for t in persons
                if t.track_id not in posed
                and self._due(t.track_id, "body_pose", ts, self.deps.pose_interval_s)
            ]
            if body is not None and todo:
                for t, kps in zip(todo, body.estimate(img, [p.bbox for p in todo]), strict=True):
                    t.attributes["keypoints"] = kps
                    t.attributes["keypoints_ts"] = ts
        if "face" in needs and self.deps.gallery.size(tenant) > 0:
            # consented staff only: without enrolled templates for this tenant, faces are never processed
            engine = self.deps.hub.face_engine(tenant)
            todo = [
                t
                for t in persons
                if not t.attributes.get("staff_id")
                and self._due(t.track_id, "face", ts, self.deps.face_interval_s)
            ]
            if engine is not None and todo:
                for t, emb in zip(todo, engine.embed(img, [p.bbox for p in todo]), strict=True):
                    if emb is None:
                        continue
                    hit = self.deps.gallery.match(tenant, emb)
                    del emb  # never retained
                    if hit is not None:
                        t.attributes["staff_id"], t.attributes["face_similarity"] = hit[0], round(hit[1], 3)
        if len(self._attr_last) > 4000:
            self._attr_last = {k: v for k, v in self._attr_last.items() if ts - v < 60}

    def _plates(self, img: ImageArray, tracks: list[Track], tenant: str, ts: float) -> None:
        reader = self.deps.hub.secondary("plate", tenant)
        if reader is None:
            return
        vehicles = [t for t in tracks if t.cls in VEHICLE_CLASSES and not t.attributes.get("plate_final")]
        plates = [t for t in tracks if t.cls == PLATE]
        crops, owners = [], []
        for v in vehicles:
            if not self._due(v.track_id, "plate", ts, 0.3):
                continue
            pb = next((p.bbox for p in plates if contains_point(v.bbox, p.centre)), None)
            if pb is None:  # no plate detector output: read the lower part of the vehicle
                x1, y1, x2, y2 = v.bbox
                pb = (x1, y1 + 0.55 * (y2 - y1), x2, y2)
            crops.append(crop(img, pb, pad=0.08))
            owners.append(v)
        if not crops:
            return
        for v, (text, conf) in zip(owners, reader.read(crops), strict=True):
            voter = self._voters.setdefault(v.track_id, PlateVoter())
            voter.add(text, conf)
            best = voter.best()
            if best is not None:
                v.attributes["plate"], v.attributes["plate_confidence"] = best
                if voter._counts[best[0]] >= 5:
                    v.attributes["plate_final"] = True
        if len(self._voters) > 300:
            live = {t.track_id for t in tracks}
            self._voters = {k: v for k, v in self._voters.items() if k in live}

    # ---------------------------------------------------------------- event handling
    def _spawn(self, cand: Candidate, jpeg: bytes) -> None:
        frames = self._evidence_frames(cand)
        extra = self._extra_snapshot_frames(cand)
        task = asyncio.create_task(self._handle(cand, jpeg, frames, extra), name=f"event-{cand.rule_id}")
        self._track(task)

    def _track(self, task: asyncio.Task[None]) -> None:
        self._inflight.add(task)
        task.add_done_callback(self._inflight.discard)

    def _spawn_outgoing(self, out: Outgoing) -> None:
        """Publish analytics / health / escrow messages without blocking the frame loop."""
        if len(self._inflight) >= 4 * self.deps.max_inflight_events and not out.priority:
            m.EVENTS_DROPPED.labels(reason="backpressure").inc()
            return
        self._track(asyncio.create_task(self._send_outgoing(out), name=f"out-{out.subject.split('.')[2]}"))

    async def _send_outgoing(self, out: Outgoing) -> None:
        try:
            if out.upload is not None:
                key, image = out.upload
                data = await asyncio.to_thread(encode_jpeg, image, 80)
                if not await self.deps.publisher.upload_snapshot(key, data):
                    for k, v in out.payload.items():  # do not reference an object that is not there
                        if v == key:
                            out.payload[k] = None
            await self.deps.publisher.send(out.subject, out.payload, out.msg_id, out.priority, None)
        except Exception:
            log.exception("outgoing_publish_failed", subject=out.subject, camera_id=self.cam.id)

    def _extra_snapshot_frames(self, cand: Candidate) -> list[bytes]:
        """Gate photo set / dock proof frames (BL-23, BL-24): evenly spread over the episode."""
        n = cand.extra_snapshots
        if n <= 0:
            return []
        start = cand.started_at.timestamp()
        pool = [j for t, j in self.ring if t >= start]
        if len(pool) < n:  # short episode: the most recent frames instead
            pool = [j for _, j in self.ring][-n:]
        if len(pool) <= n:
            return pool
        idx = np.linspace(0, len(pool) - 1, n).round().astype(int)
        return [pool[i] for i in idx]

    def _evidence_frames(self, cand: Candidate) -> list[bytes]:
        start = cand.started_at.timestamp() - 2.0
        pool = [j for t, j in self.ring if t >= start] or [j for _, j in list(self.ring)[-1:]]
        n = self.deps.verify_max_frames
        if len(pool) <= n:
            return pool
        idx = np.linspace(0, len(pool) - 1, n).round().astype(int)
        return [pool[i] for i in idx]

    async def _handle(
        self, cand: Candidate, snapshot_jpeg: bytes, frames: list[bytes], extra: list[bytes] | None = None
    ) -> None:
        async with self._sem:
            try:
                await self._handle_inner(cand, snapshot_jpeg, frames, extra or [])
            except Exception:
                log.exception("event_handling_failed", rule_id=cand.rule_id, camera_id=self.cam.id)

    def _vlm_gate(self, cand: Candidate) -> tuple[bool, str | None]:
        """Custom-rule VLM daily cost cap + per-camera interval (BL-11). Catalogue rules are capped
        by ai-brain's own budget only."""
        budget = self.deps.vlm_budget
        rule = next((r for r in self.engine.rules if r.rule_id == cand.rule_id), None)
        if budget is None or not isinstance(rule, CustomRule) or rule.spec.vlm is None:
            return True, None
        vlm = rule.spec.vlm
        cap = vlm.daily_cost_cap_paise
        if cap is None:
            cap = self.tenant.custom_rule_vlm_cap_paise  # None -> the budget's service default
        return budget.allow(
            self.tenant.tenant_id,
            self.cam.id,
            cand.detected_at,
            self.ctx.timezone,
            cap_paise=cap,
            min_interval_s=vlm.min_interval_s,
        )

    async def _verify(
        self, cand: Candidate, draft: dict[str, Any], frames: list[bytes]
    ) -> VerificationOutcome:
        cam = self.cam
        rcfg = self.engine.rule_config(cand.rule_id)
        policy: dict[str, Any] = {
            "rule_id": cand.rule_id,
            "severity": cand.severity.value,
            "camera_name": cam.name,
        }
        is_custom = cand.rule_id.startswith("custom.")
        if cand.verify_question:
            policy["vlm_question"] = cand.verify_question
        if is_custom:
            policy["rule_source"] = "prompt"
            ok, why = self._vlm_gate(cand)
            if not ok:
                m.VLM_BUDGET_DENIED.labels(reason=why or "denied").inc()
                cand.attributes["vlm_skipped"] = why
                if cand.severity >= Severity.HIGH:
                    # never silently lose a high/critical custom alert because of the cap (A01)
                    res = VerificationResult(VerificationStatus.UNVERIFIED, reason=why)
                    return VerificationOutcome(res, True)
                return VerificationOutcome(
                    VerificationResult(VerificationStatus.SKIPPED, reason=why), False, why
                )
        outcome = await verify_candidate(
            cand,
            self.deps.verifier,
            draft,
            frames,
            min_severity=self.deps.verify_min_severity,
            publish_rejected=self.deps.publish_rejected,
            on_unavailable=rcfg.on_verifier_unavailable if rcfg else None,
            policy=policy,
        )
        if is_custom and self.deps.vlm_budget is not None:
            self.deps.vlm_budget.settle(
                self.tenant.tenant_id,
                cand.detected_at,
                outcome.result.cost_paise if outcome.result.cost_paise is not None else 0,
                self.ctx.timezone,
            )
        return outcome

    async def _upload_extras(
        self, cand: Candidate, event_id: str, snapshot_jpeg: bytes, extra: list[bytes]
    ) -> None:
        """Extra proof frames and named crops; keys land in ``attributes.photo_keys`` / ``crop_keys``."""
        tenant, cam = self.tenant.tenant_id, self.cam
        base = SnapshotStore.object_key(tenant, cam.site_id, cam.id, event_id, cand.detected_at)
        stem = base[: -len(".jpg")] if base.endswith(".jpg") else base
        photo_keys: list[str] = []
        for i, data in enumerate(extra, start=1):
            key = f"{stem}-{i}.jpg"
            if await self.deps.publisher.upload_snapshot(key, data):
                photo_keys.append(key)
        if photo_keys:
            cand.attributes["photo_keys"] = photo_keys
        if cand.snapshot_crops:
            crops = await asyncio.to_thread(_crop_jpegs, snapshot_jpeg, cand.snapshot_crops)
            crop_keys: dict[str, str] = {}
            for name, data in crops.items():
                key = f"{stem}-{name}.jpg"
                if await self.deps.publisher.upload_snapshot(key, data):
                    crop_keys[name] = key
            if crop_keys:
                cand.attributes["crop_keys"] = crop_keys

    async def _handle_inner(
        self, cand: Candidate, snapshot_jpeg: bytes, frames: list[bytes], extra: list[bytes]
    ) -> None:
        cam, tenant = self.cam, self.tenant.tenant_id
        event_id = uuid7()
        esc = self.extras.escrow_now(cand, cand.detected_at.timestamp(), snapshot_jpeg, event_id)
        if esc is not None:
            self._spawn_outgoing(esc)
        with span("event", rule_id=cand.rule_id, camera_id=cam.id, tenant_id=tenant):
            trace = (
                current_traceparent() or f"00-{event_id.replace('-', '')}-{event_id.replace('-', '')[:16]}-01"
            )
            trace_id = trace.split("-")[1] if trace.count("-") >= 3 else event_id
            pending = VerificationResult(VerificationStatus.PENDING)
            draft = build_event(
                cand,
                event_id=event_id,
                tenant_id=tenant,
                site_id=cam.site_id,
                camera_id=cam.id,
                verification=pending,
                snapshot_key=None,
                clip_request_id=None,
                trace_id=trace_id,
            )
            outcome = await self._verify(cand, draft, frames)
            if not outcome.publish:
                m.EVENTS_DROPPED.labels(reason=outcome.drop_reason or "policy").inc()
                log.info("event_not_published", rule_id=cand.rule_id, reason=outcome.drop_reason)
                return
            snap_key = SnapshotStore.object_key(tenant, cam.site_id, cam.id, event_id, cand.detected_at)
            clip_task = (
                asyncio.create_task(
                    self.deps.publisher.request_clip(cand, tenant, cam.site_id, cam.id, event_id, trace)
                )
                if wants_clip(cand)
                else None
            )
            ann = await asyncio.to_thread(self._annotate, cand, snapshot_jpeg)
            uploaded = await self.deps.publisher.upload_snapshot(snap_key, snapshot_jpeg)
            if extra or cand.snapshot_crops:
                await self._upload_extras(cand, event_id, snapshot_jpeg, extra)
            clip_id = await clip_task if clip_task else None
            payload = build_event(
                cand,
                event_id=event_id,
                tenant_id=tenant,
                site_id=cam.site_id,
                camera_id=cam.id,
                verification=outcome.result,
                snapshot_key=snap_key if uploaded else None,
                clip_request_id=clip_id,
                trace_id=trace_id,
            )
            await self.deps.publisher.publish_event(payload, trace)
            self._remember(event_id, cand, ann, snap_key if uploaded else None)
            m.EVENT_LATENCY.observe(max(0.0, time.time() - cand.detected_at.timestamp()))
            log.info(
                "event_published",
                event_id=event_id,
                rule_id=cand.rule_id,
                severity=cand.severity.value,
                tenant_id=tenant,
                site_id=cam.site_id,
                camera_id=cam.id,
                verification=outcome.result.status.value,
            )

    # ---------------------------------------------------------------- event annotations / memory
    def _annotate(self, cand: Candidate, snapshot_jpeg: bytes) -> list[tuple[str, np.ndarray]]:
        """Coarse appearance attributes for search (``attributes.appearance``: colours, carrying,
        headwear, vehicle type/colour; never face-derived) and suppression exemplars (BL-05)."""
        objs = [o for o in cand.objects if o.cls == PERSON or o.cls in VEHICLE_CLASSES]
        if not objs:
            return []
        img = _decode(snapshot_jpeg)
        if img is None:
            return []
        primary = next((o for o in objs if o.cls == PERSON), objs[0])
        try:
            cand.attributes.setdefault(
                "appearance", describe(crop(img, primary.bbox, pad=0.0), primary, cand.objects)
            )
        except Exception as e:  # attributes are best effort
            log.debug("appearance_attributes_failed", error=str(e))
        if never_suppress(cand.rule_id) or self.extras.embedder is None:
            return []
        return self.extras.embed_crops(img, [(o.cls, o.bbox) for o in objs[:MAX_EXEMPLARS]])

    def _remember(
        self, event_id: str, cand: Candidate, exemplars: list[tuple[str, np.ndarray]], snap_key: str | None
    ) -> None:
        """Recent published events, so a false-alarm feedback can become a suppression proposal
        without re-downloading the snapshot (bounded: 256 events / 24 h per camera)."""
        self.recent_events[event_id] = RecentEvent(
            rule_id=cand.rule_id,
            severity=cand.severity.value,
            detected_at=cand.detected_at,
            objects=[(o.cls, o.bbox) for o in cand.objects],
            exemplars=exemplars,
            snapshot_key=snap_key,
        )
        cutoff = cand.detected_at.timestamp() - 86400
        while self.recent_events and (
            len(self.recent_events) > 256
            or next(iter(self.recent_events.values())).detected_at.timestamp() < cutoff
        ):
            self.recent_events.popitem(last=False)

    async def drain(self, timeout: float) -> None:
        if self._inflight:
            _done, pending = await asyncio.wait(set(self._inflight), timeout=timeout)
            for t in pending:
                t.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await t


def _decode_masked(jpeg: bytes, masker: PrivacyMasker) -> tuple[ImageArray, bytes] | None:
    img = _decode(jpeg)
    if img is None:
        return None
    masked = masker.apply(img)
    return masked, encode_jpeg(masked)


def _crop_jpegs(jpeg: bytes, boxes: dict[str, Any]) -> dict[str, bytes]:
    img = _decode(jpeg)
    if img is None:
        return {}
    out: dict[str, bytes] = {}
    for name, box in boxes.items():
        c = crop(img, box, pad=0.05)
        if c.size:
            out[name] = encode_jpeg(c, 85)
    return out


def _decode(jpeg: bytes) -> ImageArray | None:
    arr = np.frombuffer(jpeg, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None or not img.size:
        return None
    return np.asarray(img, dtype=np.uint8)


decode_jpeg = _decode
