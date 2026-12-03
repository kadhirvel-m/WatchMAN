"""Rule test-on-clip (BL-11 / BL-21 "test before you trust").

A requester (api-gateway on behalf of the rule editor, or ai-brain after compiling a prompt rule)
publishes ``wm.cmd.rule_test.request.<tenant_id>`` on core NATS (no stream). Exactly one
vision-worker replica receives it (queue group ``vision-worker-rule-test``), replays the frames
through the *same* pipeline as live analysis (privacy masks -> detection -> tracking -> secondary
models -> scene analyzers -> rule -> A05 suppression) in a sandbox that never publishes events,
verifies, uploads or escrows anything, and publishes ``wm.event.rule_test.result.<tenant_id>``
(WM_EVENTS) with a per-frame timeline and the list of moments the rule would have fired.

Frame sources
- ``frames``: inline base64 JPEGs (<= ``max_inline_frames``), for the editor's "test on this
  snapshot sequence" button.
- ``clip``: a stored clip (``clips`` bucket key produced by the existing clip-request flow). A time
  range on a camera is turned into a clip by the requester first (``wm.cmd.clip.request`` ->
  ``wm.cmd.clip.ready``), so no new stream-gateway endpoint is needed.

The requester retries if no result arrives within its timeout (core NATS has no redelivery);
``job_id`` makes results idempotent (Msg-Id ``rt:<job_id>``).
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import contextlib
import os
import tempfile
import time
from collections import Counter
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import cv2
import numpy as np
import structlog
from pydantic import BaseModel, ConfigDict, Field, model_validator

from vision_worker import metrics as m
from vision_worker.config_store import CameraConfig, TenantConfig
from vision_worker.domain import PERSON, VEHICLE_CLASSES, Candidate, ImageArray, iso_ms, xyxy_to_xywh
from vision_worker.geometry import Zone
from vision_worker.rules.base import RuleConfig, resolve_rule
from vision_worker.schedules import ScheduleMode

log = structlog.get_logger(__name__)

SCHEMA_VERSION = 1
UUID_RE = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
REQUEST_SUBJECT = "wm.cmd.rule_test.request.*"
QUEUE_GROUP = "vision-worker-rule-test"
TIMELINE_MAX = 240


class RuleTestError(Exception):
    """Job-level failure reported in the result (``status = error``)."""


class FramesSource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["frames"]
    frames: list[str] = Field(min_length=1)  # base64 JPEG
    fps: float = Field(default=2.0, gt=0, le=15)
    start_at: datetime | None = None


class ClipSource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["clip"]
    storage_bucket: Literal["clips"] = "clips"
    storage_key: str = Field(min_length=1, max_length=1024)
    start_at: datetime | None = None  # wall-clock time of the clip's first frame (schedules)

    @model_validator(mode="after")
    def _safe(self) -> ClipSource:
        if ".." in self.storage_key or self.storage_key.startswith("/"):
            raise ValueError("invalid storage_key")
        return self


class RuleTestRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    schema_version: int = 1
    job_id: str = Field(pattern=UUID_RE)
    tenant_id: str = Field(pattern=UUID_RE)
    camera_id: str = Field(pattern=UUID_RE)
    rule: RuleConfig
    zones: list[Zone] | None = None  # draft zones from the editor (else the camera's saved zones)
    source: FramesSource | ClipSource = Field(discriminator="kind")
    fps: float = Field(default=2.0, gt=0, le=5)  # analysis rate for clips
    max_frames: int = Field(default=600, ge=1, le=3600)
    ignore_schedule: bool = True  # evaluate the rule regardless of business hours / arm state
    requested_by: str | None = Field(default=None, max_length=64)


@dataclass
class _Fire:
    cand: Candidate
    offset_s: float
    suppressed: str | None


FrameIter = AsyncIterator[tuple[datetime, bytes]]
WorkerFactory = Callable[[CameraConfig, TenantConfig, str], Any]
ClipFetcher = Callable[[str, str], Awaitable[bytes]]


class RuleTestRunner:
    """Executes jobs one at a time per replica (``max_concurrent``) with hard limits."""

    def __init__(
        self,
        worker_factory: WorkerFactory,
        fetch_clip: ClipFetcher | None,
        *,
        max_inline_frames: int = 120,
        max_clip_bytes: int = 200 * 1024 * 1024,
        timeout_s: float = 300.0,
        max_concurrent: int = 1,
    ) -> None:
        self._factory = worker_factory
        self._fetch = fetch_clip
        self.max_inline_frames = max_inline_frames
        self.max_clip_bytes = max_clip_bytes
        self.timeout_s = timeout_s
        self._sem = asyncio.Semaphore(max_concurrent)

    async def run(self, req: RuleTestRequest, tenant: TenantConfig) -> dict[str, Any]:
        started = datetime.now(UTC)
        t0 = time.perf_counter()
        async with self._sem:
            try:
                result = await asyncio.wait_for(self._run(req, tenant), timeout=self.timeout_s)
                status = "ok"
            except TimeoutError:
                result, status = {"error": f"timed out after {self.timeout_s:.0f}s"}, "error"
            except RuleTestError as e:
                result, status = {"error": str(e)[:500]}, "error"
        dur = time.perf_counter() - t0
        m.RULE_TEST_JOBS.labels(status=status).inc()
        m.RULE_TEST_SECONDS.observe(dur)
        return {
            "schema_version": SCHEMA_VERSION,
            "job_id": req.job_id,
            "tenant_id": req.tenant_id,
            "camera_id": req.camera_id,
            "rule_id": req.rule.rule_id,
            "status": status,
            "started_at": iso_ms(started),
            "finished_at": iso_ms(datetime.now(UTC)),
            "processing_s": round(dur, 3),
            **result,
        }

    # ------------------------------------------------------------------ internals
    def _camera(self, req: RuleTestRequest, tenant: TenantConfig) -> CameraConfig:
        cam = next((c for c in tenant.cameras if c.id == req.camera_id), None)
        if cam is None:
            raise RuleTestError("camera not found for tenant")
        if resolve_rule(req.rule.rule_id) is None:
            raise RuleTestError(f"unknown rule_id {req.rule.rule_id!r}")
        rule = req.rule.model_copy(update={"enabled": True})
        if req.ignore_schedule:
            rule = rule.model_copy(update={"schedule_mode": ScheduleMode.ALWAYS, "schedule_id": None})
        rules = [rule]
        for default in ("platform.health.camera_tamper", "platform.health.image_quality"):
            if default != rule.rule_id:
                rules.append(RuleConfig(rule_id=default, enabled=False))
        update: dict[str, Any] = {"rules": rules}
        if req.zones is not None:
            update["zones"] = req.zones
        try:
            return CameraConfig.model_validate({**cam.model_dump(), **update})
        except ValueError as e:
            raise RuleTestError(f"invalid rule/zones: {e}") from e

    async def _run(self, req: RuleTestRequest, tenant: TenantConfig) -> dict[str, Any]:
        cam = self._camera(req, tenant)
        try:
            worker = self._factory(cam, tenant, f"rt-{req.job_id}")
        except Exception as e:
            raise RuleTestError(f"rule could not be built: {e}") from e
        fires: list[_Fire] = []
        timeline: list[dict[str, Any]] = []
        first: datetime | None = None
        n = 0
        async for at, jpeg in self._frames(req):
            if n >= req.max_frames:
                break
            first = first or at
            img = await asyncio.to_thread(_decode, jpeg)
            if img is None:
                continue
            masker = worker.extras.masker
            if masker.active:
                img = masker.apply(img)
            res = await worker.analyse(img, jpeg, at, publish_side_effects=False)
            n += 1
            if res is None:
                continue
            decision, _fx = res
            off = (at - first).total_seconds()
            tracks = worker.last_tracks
            timeline.append(_timeline_point(off, tracks, decision))
            for c in decision.passed:
                if c.rule_id == req.rule.rule_id:
                    fires.append(_Fire(c, off, None))
            for c, reason in decision.suppressed:
                if c.rule_id == req.rule.rule_id:
                    fires.append(_Fire(c, off, reason))
        if n == 0:
            raise RuleTestError("no decodable frames")
        live = [f for f in fires if f.suppressed is None]
        return {
            "frames_analysed": n,
            "duration_s": round(timeline[-1]["offset_s"], 3) if timeline else 0.0,
            "would_fire": bool(live),
            "fires": [_fire_dict(f) for f in fires[:100]],
            "timeline": _downsample(timeline, TIMELINE_MAX),
            "summary": {
                "fires": len(live),
                "suppressed": len(fires) - len(live),
                "suppressed_by_reason": dict(Counter(f.suppressed for f in fires if f.suppressed)),
                "max_persons": max((p["persons"] for p in timeline), default=0),
                "max_vehicles": max((p["vehicles"] for p in timeline), default=0),
            },
        }

    async def _frames(self, req: RuleTestRequest) -> FrameIter:
        src = req.source
        if isinstance(src, FramesSource):
            if len(src.frames) > self.max_inline_frames:
                raise RuleTestError(f"at most {self.max_inline_frames} inline frames")
            start = src.start_at or datetime.now(UTC)
            for i, b64 in enumerate(src.frames):
                try:
                    data = base64.b64decode(b64, validate=True)
                except (binascii.Error, ValueError) as e:
                    raise RuleTestError(f"frame {i}: invalid base64") from e
                yield start + timedelta(seconds=i / src.fps), data
            return
        if self._fetch is None:
            raise RuleTestError("clip source unavailable (no storage configured)")
        try:
            blob = await self._fetch(src.storage_bucket, src.storage_key)
        except Exception as e:
            raise RuleTestError(f"clip download failed: {type(e).__name__}") from e
        if len(blob) > self.max_clip_bytes:
            raise RuleTestError("clip too large")
        frames = await asyncio.to_thread(sample_video, blob, req.fps, req.max_frames)
        if not frames:
            raise RuleTestError("clip could not be decoded")
        start = src.start_at or datetime.now(UTC)
        for off, jpeg in frames:
            yield start + timedelta(seconds=off), jpeg


def sample_video(blob: bytes, fps: float, max_frames: int) -> list[tuple[float, bytes]]:
    """Decode a clip (any container OpenCV/FFmpeg reads) and sample it at ``fps``."""
    fd, path = tempfile.mkstemp(suffix=".mp4", prefix="wm-ruletest-")
    out: list[tuple[float, bytes]] = []
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(blob)
        cap = cv2.VideoCapture(path)
        try:
            if not cap.isOpened():
                return []
            src_fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
            if not np.isfinite(src_fps) or src_fps <= 0:
                src_fps = 25.0
            step = max(src_fps / fps, 1.0)
            idx, next_pick = 0, 0.0
            while len(out) < max_frames:
                ok = cap.grab()
                if not ok:
                    break
                if idx + 1e-6 >= next_pick:
                    ok, frame = cap.retrieve()
                    if ok and frame is not None:
                        enc_ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
                        if enc_ok:
                            out.append((idx / src_fps, buf.tobytes()))
                    next_pick += step
                idx += 1
        finally:
            cap.release()
    finally:
        with contextlib.suppress(OSError):
            os.unlink(path)
    return out


def _decode(jpeg: bytes) -> ImageArray | None:
    img = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    if img is None or not img.size:
        return None
    return np.asarray(img, dtype=np.uint8)


def _timeline_point(off: float, tracks: list[Any], decision: Any) -> dict[str, Any]:
    return {
        "offset_s": round(off, 3),
        "persons": sum(1 for t in tracks if t.cls == PERSON),
        "vehicles": sum(1 for t in tracks if t.cls in VEHICLE_CLASSES),
        "objects": len(tracks),
        "candidates": len(decision.passed) + len(decision.suppressed),
    }


def _fire_dict(f: _Fire) -> dict[str, Any]:
    c = f.cand
    return {
        "at": iso_ms(c.detected_at),
        "offset_s": round(f.offset_s, 3),
        "severity": c.severity.value,
        "confidence": round(float(c.confidence), 4),
        "zone_ids": list(c.zone_ids),
        "objects": [
            {"class": t.cls, "bbox": [round(v, 4) for v in xyxy_to_xywh(t.bbox)], "track_id": t.track_id}
            for t in c.objects[:20]
        ],
        "attributes": {k: v for k, v in c.attributes.items() if _jsonable(v) and not k.startswith("_")},
        "suppressed": f.suppressed,
    }


def _jsonable(v: Any) -> bool:
    if v is None or isinstance(v, str | int | float | bool):
        return True
    if isinstance(v, list | tuple):
        return all(_jsonable(x) for x in v)
    if isinstance(v, dict):
        return all(isinstance(k, str) and _jsonable(x) for k, x in v.items())
    return False


def _downsample(points: list[dict[str, Any]], n: int) -> list[dict[str, Any]]:
    if len(points) <= n:
        return points
    idx = np.linspace(0, len(points) - 1, n).round().astype(int)
    return [points[i] for i in idx]
