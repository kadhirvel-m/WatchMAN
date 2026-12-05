"""Per-camera analyzers added by the competitor backlog, wired into :class:`CameraWorker`:

- privacy masks before analysis (BL-09)                      -> :mod:`vision_worker.privacy`
- image-quality health + ``wm.health.quality``  (BL-20)       -> :mod:`vision_worker.quality`
- shutter / dock-door state signals (BL-07, BL-30)           -> :mod:`vision_worker.scene`
- ROI background change for "object removed" (BL-44)          -> :mod:`vision_worker.scene`
- seal OCR voting for the gate photo set (BL-23)
- appearance descriptors (re-entry counting, BL-12; opt-in search index, BL-15)
- heat-map accumulation (BL-19)                               -> :mod:`vision_worker.analytics`
- evidence-escrow keyframe selection (BL-01)                  -> :mod:`vision_worker.escrow`
- learned suppression (BL-05)                                 -> :mod:`vision_worker.learned_suppression`

Everything here is synchronous CPU work called from the camera's worker thread; anything that has to
be published is returned as :class:`Outgoing` items and sent by the worker asynchronously, so a slow
NATS / storage never stalls frame processing.
"""

from __future__ import annotations

import uuid
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import structlog

from vision_worker import metrics as m
from vision_worker.analytics import HeatmapAccumulator
from vision_worker.appearance import AppearanceEmbedder, AppearanceIndexer, AppearanceRecord, track_ref
from vision_worker.domain import (
    PERSON,
    VEHICLE_CLASSES,
    Candidate,
    ImageArray,
    Severity,
    Track,
    iso_ms,
    xyxy_to_xywh,
)
from vision_worker.escrow import KeyframeSelector
from vision_worker.geometry import Zone, ZoneKind
from vision_worker.learned_suppression import LearnedSuppressor, SuppressionEntry
from vision_worker.models.secondary import crop
from vision_worker.plates import PlateVoter
from vision_worker.privacy import PrivacyMasker, blur_head_region
from vision_worker.publisher import uuid7
from vision_worker.quality import ImageQualityAnalyzer, QualityReport
from vision_worker.scene import RoiChangeModel, ShutterStateModel, zone_bbox

log = structlog.get_logger(__name__)


@dataclass
class Outgoing:
    subject: str
    payload: dict[str, Any]
    msg_id: str
    priority: bool = False
    upload: tuple[str, ImageArray] | None = None  # (storage key, image) to upload before publishing


@dataclass
class ExtrasConfig:
    quality_interval_s: float = 300.0
    quality_enabled: bool = True
    hits_flush_s: float = 60.0
    state_dir: Path | None = None


@dataclass
class FrameExtras:
    signals: dict[str, Any] = field(default_factory=dict)
    out: list[Outgoing] = field(default_factory=list)


SCHEMA_VERSION = 1
PreFilter = Callable[[list[Candidate]], tuple[list[Candidate], list[tuple[Candidate, str]]]]


class CameraExtras:
    def __init__(
        self,
        tenant_id: str,
        site_id: str,
        camera_id: str,
        zones: list[Zone],
        timezone: str,
        cfg: ExtrasConfig,
        embedder: AppearanceEmbedder | None,
        heatmap: Any = None,
        escrow: Any = None,
        seal_reader: Any = None,
    ) -> None:
        self.tenant_id, self.site_id, self.camera_id = tenant_id, site_id, camera_id
        self.cfg = cfg
        self.timezone = timezone
        self.masker = PrivacyMasker([z.polygon for z in zones if z.kind is ZoneKind.PRIVACY_MASK])
        self.quality = ImageQualityAnalyzer()
        self._quality_last: float | None = None
        self.last_quality: QualityReport | None = None
        self._state_path = (cfg.state_dir / "quality" / f"{camera_id}.npz") if cfg.state_dir else None
        if self._state_path is not None and self.quality.load(self._state_path):
            log.info("quality_state_restored", camera_id=camera_id)
        self.embedder = embedder
        self.indexer = AppearanceIndexer(embedder) if embedder is not None else None
        self.heatmap = (
            HeatmapAccumulator(heatmap, timezone) if heatmap is not None and heatmap.enabled else None
        )
        self.escrow = KeyframeSelector(escrow) if escrow is not None else None
        self.suppressor = LearnedSuppressor(camera_id, timezone)
        self._shutters: dict[str, ShutterStateModel] = {}
        self._roi: dict[str, RoiChangeModel] = {}
        self.seal_reader = seal_reader
        self.shutter_classifier: Any = None  # optional ``attr-shutter-state`` (AttributeClassifier)
        self._seal_votes: PlateVoter | None = None
        self._seal_last_vehicle = 0.0
        self._hits_last = 0.0
        self.index_enabled = False
        self.zones = zones

    # ------------------------------------------------------------------ config
    def reconfigure(self, zones: list[Zone], timezone: str, heatmap: Any, escrow: Any) -> None:
        self.zones = zones
        self.timezone = timezone
        self.masker = PrivacyMasker([z.polygon for z in zones if z.kind is ZoneKind.PRIVACY_MASK])
        if heatmap is not None and heatmap.enabled:
            if self.heatmap is None or self.heatmap.cfg != heatmap:
                self.heatmap = HeatmapAccumulator(heatmap, timezone)
        else:
            self.heatmap = None
        self.escrow = KeyframeSelector(escrow) if escrow is not None else None
        self.suppressor.timezone = timezone
        ids = {z.id for z in zones}
        self._shutters = {k: v for k, v in self._shutters.items() if k in ids}
        self._roi = {k: v for k, v in self._roi.items() if k in ids}

    def set_suppressions(self, entries: list[SuppressionEntry] | None, now: datetime | None = None) -> None:
        if entries is not None:
            self.suppressor.set_entries(entries, now)

    # ------------------------------------------------------------------ per frame (before detection)
    def pre_detection(
        self, img: ImageArray, ts: datetime, profile: str, clock_night: bool, needs: frozenset[str]
    ) -> FrameExtras:
        fx = FrameExtras()
        fx.signals["luma"] = float(img[::8, ::8].mean())
        t = ts.timestamp()
        if self.cfg.quality_enabled and (
            self._quality_last is None or t - self._quality_last >= self.cfg.quality_interval_s
        ):
            self._quality_last = t
            rep = self.quality.analyze(img, profile, clock_night)
            self.last_quality = rep
            m.CAMERA_QUALITY.labels(camera_id=self.camera_id).set(rep.overall)
            m.QUALITY_REPORTS.labels(status="ok" if not rep.issues else "degraded").inc()
            fx.out.append(self._quality_msg(rep, ts))
            if self._state_path is not None:
                try:
                    self.quality.save(self._state_path)
                except OSError as e:
                    log.warning("quality_state_save_failed", camera_id=self.camera_id, error=str(e))
        if self.last_quality is not None:
            fx.signals["quality"] = self.last_quality.to_dict()
        if "shutter_state" in needs:
            sig: dict[str, Any] = {}
            szones = [z for z in self.zones if z.kind in (ZoneKind.SHUTTER, ZoneKind.DOCK_DOOR)]
            learned: list[dict[str, float] | None] = [None] * len(szones)
            if self.shutter_classifier is not None and szones:
                try:
                    probs = self.shutter_classifier.classify(
                        [crop(img, zone_bbox(z), pad=0.0) for z in szones]
                    )
                    learned = [_shutter_probs(p) for p in probs]
                except Exception as e:  # learned override is optional: fall back to the CPU heuristic
                    log.warning("shutter_classifier_failed", camera_id=self.camera_id, error=str(e))
            for z, lp in zip(szones, learned, strict=True):
                model = self._shutters.get(z.id) or self._shutters.setdefault(z.id, ShutterStateModel(z))
                sig[z.id] = model.classify(img, lp).as_signal()
            fx.signals["shutter_state"] = sig
        return fx

    # ------------------------------------------------------------------ per frame (after tracking)
    def post_tracking(
        self,
        img: ImageArray,
        jpeg: bytes,
        ts: datetime,
        tracks: list[Track],
        fx: FrameExtras,
        *,
        needs: frozenset[str],
        roi_zones: list[Zone],
        armed: bool,
        learning_allowed: bool,
        index_appearance: bool,
    ) -> None:
        t = ts.timestamp()
        if roi_zones:
            persons = [tr.bbox for tr in tracks if tr.cls == PERSON]
            sig: dict[str, Any] = {}
            for z in roi_zones:
                model = self._roi.get(z.id) or self._roi.setdefault(z.id, RoiChangeModel(z))
                zb = zone_bbox(z)
                occluded = any(_overlap(b, zb) for b in persons)
                diff = model.update(img, occluded, learning_allowed)
                sig[z.id] = {"diff": diff, "occluded": occluded}
            fx.signals["roi_change"] = sig
        if "seal_ocr" in needs and self.seal_reader is not None:
            self._seal(img, tracks, t, fx)
        if self.indexer is not None and ("appearance" in needs or index_appearance):
            self.indexer.observe(img, tracks, t)
            self.index_enabled = index_appearance
            for rec in self.indexer.finalize(t):
                if index_appearance:
                    fx.out.append(self._appearance_msg(rec))
        if self.heatmap is not None:
            for bucket in self.heatmap.observe(tracks, ts, self.zones):
                fx.out.append(self._heatmap_msg(bucket))
        if self.escrow is not None:
            sel = self.escrow.offer(t, jpeg, tracks, armed)
            if sel is not None:
                fx.out.append(self._escrow_msg(sel))
        if t - self._hits_last >= self.cfg.hits_flush_s:
            self._hits_last = t
            hits = self.suppressor.drain_hits()
            if hits:
                fx.out.append(self._hits_msg(hits, ts))

    def _seal(self, img: ImageArray, tracks: list[Track], t: float, fx: FrameExtras) -> None:
        seals = [z for z in self.zones if z.kind is ZoneKind.SEAL]
        if not seals:
            return
        if any(tr.cls in VEHICLE_CLASSES for tr in tracks):
            self._seal_last_vehicle = t
            if self._seal_votes is None:
                self._seal_votes = PlateVoter()
            crops = [crop(img, zone_bbox(z), pad=0.0) for z in seals]
            for text, conf in self.seal_reader.read(crops):
                if text:
                    self._seal_votes.add(text, conf)
        elif self._seal_votes is not None and t - self._seal_last_vehicle > 15.0:
            self._seal_votes = None
        if self._seal_votes is not None:
            best = self._seal_votes.best()
            if best is not None:
                fx.signals["seal_text"] = {"text": best[0], "confidence": best[1]}

    # ------------------------------------------------------------------ learned suppression
    def pre_filter(self, img: ImageArray, now: datetime) -> PreFilter:
        """Returns the engine pre-filter closure for this frame (BL-05)."""
        embedder = self.embedder

        def embed(tr: Track) -> tuple[str, np.ndarray] | None:
            if embedder is None:
                return None
            vecs = embedder.embed([crop(img, tr.bbox, pad=0.0)], [tr.cls])
            return (embedder.model, vecs[0]) if vecs else None

        def _filter(cands: list[Candidate]) -> tuple[list[Candidate], list[tuple[Candidate, str]]]:
            keep: list[Candidate] = []
            dropped: list[tuple[Candidate, str]] = []
            for c in cands:
                hit = self.suppressor.match(c, embed, now)
                if hit is None:
                    keep.append(c)
                else:
                    c.attributes["suppressed_by"] = hit.id
                    dropped.append((c, "learned"))
            return keep, dropped

        return _filter

    def embed_crops(
        self, img: ImageArray, objects: list[tuple[str, tuple[float, float, float, float]]]
    ) -> list[tuple[str, np.ndarray]]:
        """Exemplar descriptors for a suppression proposal (snapshot crops, xyxy boxes)."""
        if self.embedder is None or not objects:
            return []
        crops = [crop(img, b, pad=0.0) for _, b in objects]
        vecs = self.embedder.embed(crops, [c for c, _ in objects])
        return [(self.embedder.model, v) for v in vecs]

    # ------------------------------------------------------------------ escrow on critical events
    def escrow_now(self, cand: Candidate, ts: float, jpeg: bytes, event_id: str) -> Outgoing | None:
        if self.escrow is None or not self.escrow.cfg.enabled or cand.severity is not Severity.CRITICAL:
            return None
        sel = KeyframeSelector.immediate(ts, jpeg, cand.objects, "critical_event")
        msg = self._escrow_msg(sel)
        msg.payload["event_id"] = event_id
        msg.priority = True
        return msg

    # ------------------------------------------------------------------ message builders
    def _base(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "tenant_id": self.tenant_id,
            "site_id": self.site_id,
            "camera_id": self.camera_id,
        }

    def _quality_msg(self, rep: QualityReport, ts: datetime) -> Outgoing:
        d = rep.to_dict()
        payload = {
            **self._base(),
            "status": "ok" if not rep.issues else "degraded",
            "overall": d["overall"],
            "scores": d["scores"],
            "issues": d["issues"],
            "metrics": d["metrics"],
            "profile": rep.profile,
            "obstructed_cells": d["obstructed_cells"],
            "grid": [8, 6],
            "at": iso_ms(ts),
        }
        return Outgoing(
            f"wm.health.quality.{self.tenant_id}", payload, f"q:{self.camera_id}:{int(ts.timestamp())}"
        )

    def _heatmap_msg(self, bucket: dict[str, Any]) -> Outgoing:
        payload = {**self._base(), **bucket}
        return Outgoing(
            f"wm.event.heatmap.{self.tenant_id}",
            payload,
            f"hm:{self.camera_id}:{bucket['hour_start']}:{int(bucket['partial'])}",
        )

    def _escrow_msg(self, sel: dict[str, Any]) -> Outgoing:
        fts = datetime.fromtimestamp(sel["frame_ts"], UTC)
        payload = {
            **self._base(),
            "selection_id": str(uuid.uuid4()),
            "reason": sel["reason"],
            "frame_ts": iso_ms(fts),
            "window_start": iso_ms(datetime.fromtimestamp(sel["window_start"], UTC)),
            "window_end": iso_ms(datetime.fromtimestamp(sel["window_end"], UTC)),
            "score": sel["score"],
            "persons": sel["persons"],
            "vehicles": sel["vehicles"],
            "jpeg_sha256": sel["sha256"],
            "at": iso_ms(datetime.now(UTC)),
        }
        cam = str(uuid.UUID(self.camera_id))
        return Outgoing(
            f"wm.cmd.escrow.keyframe.{uuid.UUID(self.tenant_id)!s}.{cam}",
            payload,
            f"esc:{self.camera_id}:{payload['frame_ts']}",
        )

    def _appearance_msg(self, rec: AppearanceRecord) -> Outgoing:
        aid = uuid7()
        first = datetime.fromtimestamp(rec.first_seen, UTC)
        last = datetime.fromtimestamp(rec.last_seen, UTC)
        thumb_key = None
        upload = None
        if rec.thumbnail is not None and rec.thumbnail.size:
            thumb = blur_head_region(rec.thumbnail) if rec.object_class == PERSON else rec.thumbnail
            thumb_key = (
                f"{self.tenant_id}/{self.site_id}/{self.camera_id}/{last:%Y/%m/%d}/appearance/{aid}.jpg"
            )
            upload = (thumb_key, thumb)
        payload = {
            **self._base(),
            "appearance_id": aid,
            "object_class": rec.object_class,
            "first_seen_at": iso_ms(first),
            "last_seen_at": iso_ms(last),
            "track_ref": track_ref(self.camera_id, rec.track_id, first.strftime("%Y-%m-%d")),
            "embedding": [round(float(x), 5) for x in rec.embedding],
            "embedding_model": rec.model,
            "embedding_dim": len(rec.embedding),
            "attributes": rec.attributes,
            "samples": rec.samples,
            "thumbnail_key": thumb_key,
        }
        return Outgoing(f"wm.event.appearance.{self.tenant_id}", payload, f"app:{aid}", upload=upload)

    def _hits_msg(self, hits: dict[str, tuple[int, datetime]], ts: datetime) -> Outgoing:
        payload = {
            **self._base(),
            "hits": [
                {"suppression_id": sid, "count": n, "last_hit_at": iso_ms(last)}
                for sid, (n, last) in hits.items()
            ],
            "at": iso_ms(ts),
        }
        return Outgoing(
            f"wm.event.suppression_hits.{self.tenant_id}",
            payload,
            f"sh:{self.camera_id}:{int(ts.timestamp())}",
        )

    def flush(self, now: datetime) -> list[Outgoing]:
        """On camera release / shutdown: partial heat-map bucket, pending hits, open appearance tracks."""
        out: list[Outgoing] = []
        if self.heatmap is not None:
            b = self.heatmap.flush()
            if b is not None:
                out.append(self._heatmap_msg(b))
        hits = self.suppressor.drain_hits()
        if hits:
            out.append(self._hits_msg(hits, now))
        if self.indexer is not None and self.index_enabled:
            out.extend(self._appearance_msg(r) for r in self.indexer.finalize(now.timestamp(), force=True))
        return out


def _shutter_probs(attrs: dict[str, float]) -> dict[str, float] | None:
    """``attr-shutter-state`` labels are ``shutter_open|shutter_closed|shutter_partial`` (or bare)."""
    out = {}
    for k in ("open", "closed", "partial"):
        v = attrs.get(f"shutter_{k}", attrs.get(k))
        if v is None:
            return None
        out[k] = float(v)
    return out


def _overlap(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> bool:
    return not (a[2] < b[0] or a[0] > b[2] or a[3] < b[1] or a[1] > b[3])


def objects_from_wire(objs: list[Any]) -> list[tuple[str, tuple[float, float, float, float]]]:
    out = []
    for o in objs:
        x, y, w, h = o.bbox
        out.append((o.cls, (x, y, x + w, y + h)))
    return out


def counts_by_class(tracks: list[Track]) -> dict[str, int]:
    return dict(Counter(t.cls for t in tracks))


__all__ = ["CameraExtras", "ExtrasConfig", "FrameExtras", "Outgoing", "xyxy_to_xywh"]
