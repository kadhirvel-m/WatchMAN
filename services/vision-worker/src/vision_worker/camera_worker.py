"""Per-camera pipeline: intake -> decode -> tamper/profile -> batched detection -> tracking ->
secondary models -> rules -> suppression -> verification -> publication.

Each camera runs in its own asyncio task under a supervisor (crash isolation, A07): an exception
in one camera never affects another; the supervisor restarts it with backoff.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import cv2
import numpy as np
import structlog

from vision_worker import metrics as m
from vision_worker.config_store import CameraConfig, TenantConfig
from vision_worker.domain import (
    PERSON,
    PLATE,
    TRAY,
    VEHICLE_CLASSES,
    Candidate,
    FrameObservation,
    ImageArray,
    Track,
    VerificationStatus,
)
from vision_worker.emergency import EmergencyState
from vision_worker.geometry import Zone, ZoneKind, contains_point
from vision_worker.intake.mjpeg import JpegFrame
from vision_worker.model_hub import ModelHub
from vision_worker.models.faces import StaffGallery
from vision_worker.models.secondary import crop
from vision_worker.plates import PlateVoter
from vision_worker.publisher import EventPublisher, SnapshotStore, build_event, uuid7, wants_clip
from vision_worker.rules.base import CameraContext, GateLedger
from vision_worker.rules.engine import CameraRuleEngine
from vision_worker.scheduler import BatchScheduler, Superseded
from vision_worker.schedules import DayNightSelector
from vision_worker.suppression import SuppressionConfig
from vision_worker.tamper import TamperAnalyzer, TamperStatus, thumbnail
from vision_worker.tracing import current_traceparent, span
from vision_worker.tracking.bytetrack import ByteTracker
from vision_worker.verification import VerificationResult, Verifier, verify_candidate

log = structlog.get_logger(__name__)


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
    ledger_for: Callable[[str, str], GateLedger] = field(default=lambda t, s: GateLedger())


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
        ledger = deps.ledger_for(tenant.tenant_id, cam.site_id)
        self.ctx: CameraContext = tenant.context_for(cam, ledger)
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

    # ---------------------------------------------------------------- config hot reload
    def reconfigure(self, cam: CameraConfig, tenant: TenantConfig) -> None:
        """Swap rules/zones without dropping tracker state (P13: caller validated already)."""
        ledger = self.ctx.gate_ledger
        ctx = tenant.context_for(cam, ledger)
        ctx.lockdown = self.ctx.lockdown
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

    # ---------------------------------------------------------------- frame processing
    async def process(self, frame: JpegFrame) -> list[Candidate]:
        """Process one frame; returns the candidates handed to publication (for tests)."""
        cam = self.cam
        ts = frame.ts.timestamp()
        self.ring.append((ts, frame.jpeg))
        self.last_frame_at = time.monotonic()
        if self.deps.emergency.is_paused(self.tenant.tenant_id, cam.site_id, cam.id):
            m.FRAMES_DROPPED.labels(reason="paused").inc()
            return []
        self.ctx.lockdown = self.deps.emergency.is_lockdown(self.tenant.tenant_id, cam.site_id, cam.id)
        if not self.deps.scheduler.due(cam.id):
            m.FRAMES_DROPPED.labels(reason="fps_gate").inc()
            return []
        img = await asyncio.to_thread(_decode, frame.jpeg)
        if img is None:
            m.FRAMES_DROPPED.labels(reason="decode").inc()
            return []
        signals: dict[str, Any] = {}
        if ts - self._last_tamper >= self.deps.tamper_interval_s or self._tamper_signal is None:
            self._last_tamper = ts
            self._tamper_signal, self._profile = await asyncio.to_thread(
                self._tamper_and_profile, img, frame.ts
            )
        signals["tamper"] = self._tamper_signal
        signals["profile"] = self._profile

        key = self.deps.hub.detector_key(cam.detector, self.tenant.tenant_id)
        try:
            with span("detect", camera_id=cam.id):
                dets = await self.deps.scheduler.submit(cam.id, key, img)
        except Superseded:
            return []
        self.frames_analysed += 1
        m.FRAMES_ANALYSED.labels(camera_id=cam.id).inc()
        tracks = self.tracker.update(dets, ts)
        needs = self.engine.needs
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
        obs = FrameObservation(
            tenant_id=self.tenant.tenant_id,
            site_id=cam.site_id,
            camera_id=cam.id,
            ts=frame.ts,
            tracks=tracks,
            frame_size=(img.shape[1], img.shape[0]),
            signals=signals,
        )
        m.FRAME_AGE.observe(max(0.0, datetime.now(UTC).timestamp() - ts))
        decision = self.engine.evaluate(obs)
        for c, reason in decision.suppressed:
            m.SUPPRESSED.labels(rule_id=c.rule_id, reason=reason).inc()
        for c in decision.passed:
            m.RULE_CANDIDATES.labels(rule_id=c.rule_id).inc()
            if c.rule_id == "platform.health.alert_storm" and c.attributes.get("phase") == "started":
                m.STORMS.inc()
            self._spawn(c, frame)
        return decision.passed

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
        for cap in ("face_cover", "ppe", "phone"):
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
        if "pose" in needs and self.ctx.flags.get("item_swap_v2", False):
            pose = self.deps.hub.secondary("pose", tenant)
            trays = [t for t in tracks if t.cls == TRAY]
            if pose is not None and trays:
                for t, kps in zip(persons, pose.estimate(img, [p.bbox for p in persons]), strict=True):
                    t.attributes["keypoints"] = kps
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
    def _spawn(self, cand: Candidate, frame: JpegFrame) -> None:
        frames = self._evidence_frames(cand)
        task = asyncio.create_task(self._handle(cand, frame.jpeg, frames), name=f"event-{cand.rule_id}")
        self._inflight.add(task)
        task.add_done_callback(self._inflight.discard)

    def _evidence_frames(self, cand: Candidate) -> list[bytes]:
        start = cand.started_at.timestamp() - 2.0
        pool = [j for t, j in self.ring if t >= start] or [j for _, j in list(self.ring)[-1:]]
        n = self.deps.verify_max_frames
        if len(pool) <= n:
            return pool
        idx = np.linspace(0, len(pool) - 1, n).round().astype(int)
        return [pool[i] for i in idx]

    async def _handle(self, cand: Candidate, snapshot_jpeg: bytes, frames: list[bytes]) -> None:
        async with self._sem:
            try:
                await self._handle_inner(cand, snapshot_jpeg, frames)
            except Exception:
                log.exception("event_handling_failed", rule_id=cand.rule_id, camera_id=self.cam.id)

    async def _handle_inner(self, cand: Candidate, snapshot_jpeg: bytes, frames: list[bytes]) -> None:
        cam, tenant = self.cam, self.tenant.tenant_id
        event_id = uuid7()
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
            rcfg = self.engine.rule_config(cand.rule_id)
            outcome = await verify_candidate(
                cand,
                self.deps.verifier,
                draft,
                frames,
                min_severity=self.deps.verify_min_severity,
                publish_rejected=self.deps.publish_rejected,
                on_unavailable=rcfg.on_verifier_unavailable if rcfg else None,
                policy={"rule_id": cand.rule_id, "severity": cand.severity.value, "camera_name": cam.name},
            )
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
            uploaded = await self.deps.publisher.upload_snapshot(snap_key, snapshot_jpeg)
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

    async def drain(self, timeout: float) -> None:
        if self._inflight:
            _done, pending = await asyncio.wait(set(self._inflight), timeout=timeout)
            for t in pending:
                t.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await t


def _decode(jpeg: bytes) -> ImageArray | None:
    arr = np.frombuffer(jpeg, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None or not img.size:
        return None
    return np.asarray(img, dtype=np.uint8)
