"""Consented staff face recognition (YuNet MIT + SFace Apache-2.0, OpenCV Zoo; pinned in ml/models.yaml).

Privacy invariants (DPDP / product spec):
- Faces are matched **only** against ``staff_face_templates`` of the camera's own tenant whose
  consent is active. There is no customer gallery. Enrolment happens only from photos uploaded for a
  consented staff member (``wm.cmd.face.enrol``, :mod:`vision_worker.face_enrol`), never from camera
  footage.
- Embeddings of non-matching faces are discarded immediately; embeddings are never logged,
  published or persisted. Only ``staff_id`` + similarity leave this module.
- Consent withdrawal (P10) is applied on the next template refresh (config.changed or TTL <= 24h).

Pipeline: YuNet (``cv2.FaceDetectorYN``) finds the face and its 5 landmarks; ``FaceRecognizerSF.alignCrop``
warps it to the canonical 112x112 crop; SFace returns a 128-d feature that is L2-normalised here and
compared by cosine similarity. Weights are loaded from bytes whose sha256 was verified against the
registry (``ModelRegistry.verified_bytes``), so a tampered file is refused before OpenCV parses it.

Thresholds (cosine similarity of L2-normalised SFace features):
- 0.363 is OpenCV's reference operating point (balanced accuracy on LFW, 1:1 verification).
- 0.45 is the WatchMAN production default. Attendance is 1:N against up to a few hundred staff
  templates, and a false accept marks the wrong person present, so we trade a little recall for a
  lower false-accept rate. Genuine pairs taken years apart (glasses vs none) score 0.64-0.70 in
  ``tests/integration/test_face_models_real.py``; different people score below 0.25.
- Per tenant: feature flag ``face_match_threshold`` (clamped to [0.363, 0.8]; never laxer than OpenCV).
- A match must also beat the best *other* staff member by ``margin`` (0.05) or it is reported as no
  match (ambiguous between two enrolled people).
"""

from __future__ import annotations

import base64
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, runtime_checkable

import numpy as np
import structlog

from vision_worker.domain import BBox, ImageArray
from vision_worker.models.secondary import crop

SFACE_COSINE_OPENCV = 0.363  # OpenCV Zoo reference operating point (FaceRecognizerSF.match, cosine)
SFACE_COSINE_DEFAULT = 0.45  # WatchMAN production default for 1:N staff matching (stricter)
SFACE_THRESHOLD_BOUNDS = (SFACE_COSINE_OPENCV, 0.8)  # per-tenant overrides are clamped into this range
SFACE_MATCH_MARGIN = 0.05
SFACE_COSINE_THRESHOLD = SFACE_COSINE_DEFAULT  # backwards-compatible alias
EMBEDDING_DIM = 128

log = structlog.get_logger(__name__)


@dataclass(frozen=True)
class StaffTemplate:
    staff_id: str
    embedding: np.ndarray  # L2-normalised float32 (128,)

    @staticmethod
    def from_raw(staff_id: str, raw: Sequence[float] | str) -> StaffTemplate:
        if isinstance(raw, str):
            v = np.frombuffer(base64.b64decode(raw), dtype=np.float32)
        else:
            v = np.asarray(raw, dtype=np.float32)
        if v.ndim != 1 or v.size < 32 or not np.isfinite(v).all():
            raise ValueError("invalid face template")
        n = float(np.linalg.norm(v))
        if n == 0:
            raise ValueError("zero face template")
        return StaffTemplate(staff_id, (v / n).astype(np.float32))


class StaffGallery:
    """Tenant-partitioned template store. ``match`` can never see another tenant's templates."""

    def __init__(
        self,
        threshold: float = SFACE_COSINE_DEFAULT,
        margin: float = SFACE_MATCH_MARGIN,
        bounds: tuple[float, float] = SFACE_THRESHOLD_BOUNDS,
    ) -> None:
        self.threshold = threshold
        self.margin = margin
        self.bounds = bounds
        self._by_tenant: dict[str, tuple[np.ndarray, list[str]]] = {}
        self._loaded_at: dict[str, float] = {}
        self._tenant_threshold: dict[str, float] = {}
        self._lock = threading.Lock()

    def set_threshold(self, tenant_id: str, value: float | None) -> float:
        """Per-tenant cosine threshold (``face_match_threshold`` flag); ``None`` = service default.
        Values are clamped to ``bounds``: a tenant can be stricter, never laxer than OpenCV's 0.363."""
        with self._lock:
            if value is None:
                self._tenant_threshold.pop(tenant_id, None)
                return self.threshold
            lo, hi = self.bounds
            eff = min(hi, max(lo, float(value)))
            if eff != value:
                log.warning("face_threshold_clamped", tenant_id=tenant_id, requested=value, effective=eff)
            self._tenant_threshold[tenant_id] = eff
            return eff

    def threshold_for(self, tenant_id: str) -> float:
        return self._tenant_threshold.get(tenant_id, self.threshold)

    def set(self, tenant_id: str, templates: Sequence[StaffTemplate]) -> None:
        dim = templates[0].embedding.shape[0] if templates else EMBEDDING_DIM
        good = [t for t in templates if t.embedding.shape[0] == dim]
        mat = np.stack([t.embedding for t in good]) if good else np.zeros((0, dim), np.float32)
        with self._lock:
            self._by_tenant[tenant_id] = (mat, [t.staff_id for t in good])
            self._loaded_at[tenant_id] = time.monotonic()

    def revoke(self, tenant_id: str, staff_id: str) -> None:
        with self._lock:
            if tenant_id not in self._by_tenant:
                return
            mat, ids = self._by_tenant[tenant_id]
            keep = [i for i, s in enumerate(ids) if s != staff_id]
            self._by_tenant[tenant_id] = (mat[keep], [ids[i] for i in keep])

    def clear(self, tenant_id: str) -> None:
        with self._lock:
            self._by_tenant.pop(tenant_id, None)
            self._loaded_at.pop(tenant_id, None)

    def is_stale(self, tenant_id: str, ttl_s: float) -> bool:
        t = self._loaded_at.get(tenant_id)
        return t is None or time.monotonic() - t > ttl_s

    def size(self, tenant_id: str) -> int:
        return len(self._by_tenant.get(tenant_id, (None, []))[1])

    def match(self, tenant_id: str, embedding: np.ndarray) -> tuple[str, float] | None:
        """Best staff member above the tenant threshold that also beats every *other* staff member
        by ``margin`` (several templates per person are fine); else ``None``."""
        with self._lock:
            entry = self._by_tenant.get(tenant_id)
            thr = self._tenant_threshold.get(tenant_id, self.threshold)
        if entry is None or not entry[1]:
            return None
        mat, ids = entry
        e = np.asarray(embedding, dtype=np.float32).ravel()
        n = float(np.linalg.norm(e))
        if n == 0 or not np.isfinite(n) or e.shape[0] != mat.shape[1]:
            return None
        sims = mat @ (e / n)
        i = int(sims.argmax())
        best_id, best = ids[i], float(sims[i])
        if best < thr:
            return None
        others = [float(s) for s, sid in zip(sims, ids, strict=True) if sid != best_id]
        if others and best - max(others) < self.margin:
            return None  # ambiguous between two enrolled staff members: report no match
        return best_id, best


@runtime_checkable
class FaceEngine(Protocol):
    def embed(self, img: ImageArray, person_boxes: Sequence[BBox]) -> list[np.ndarray | None]: ...


@dataclass(frozen=True)
class FaceModelParams:
    """Operating points; defaults mirror ``ml/models.yaml`` (``thresholds`` of face-yunet / face-sface)."""

    score: float = 0.8
    nms: float = 0.3
    top_k: int = 50
    match_min_face_px: float = 36.0  # camera faces smaller than this give unreliable SFace features
    enrol_min_score: float = 0.9
    enrol_min_face_px: float = 80.0
    enrol_min_sharpness: float = 40.0

    @staticmethod
    def from_thresholds(det: Mapping[str, float], rec: Mapping[str, float]) -> FaceModelParams:
        d = FaceModelParams()
        return FaceModelParams(
            score=float(det.get("score", d.score)),
            nms=float(det.get("nms", d.nms)),
            top_k=int(det.get("top_k", d.top_k)),
            match_min_face_px=float(det.get("match_min_face_px", d.match_min_face_px)),
            enrol_min_score=float(det.get("enrol_min_score", d.enrol_min_score)),
            enrol_min_face_px=float(det.get("enrol_min_face_px", d.enrol_min_face_px)),
            enrol_min_sharpness=float(rec.get("enrol_min_sharpness", d.enrol_min_sharpness)),
        )


DNN_TARGETS = ("cpu", "cuda", "cuda_fp16")


def dnn_backend_target(cv2: Any, target: str) -> tuple[int, int, str]:
    """OpenCV DNN (backend, target, effective name). CUDA needs an OpenCV build with CUDA and a visible
    device; the pip ``opencv-python-headless`` wheels are CPU-only, so ``cuda`` falls back to CPU with
    a warning instead of failing (faces run at most every ``face_interval_s`` per track)."""
    if target not in DNN_TARGETS:
        raise ValueError(f"face DNN target must be one of {DNN_TARGETS}, got {target!r}")
    if target != "cpu":
        try:
            n = int(cv2.cuda.getCudaEnabledDeviceCount())
        except Exception:
            n = 0
        if n > 0:
            tgt = cv2.dnn.DNN_TARGET_CUDA_FP16 if target == "cuda_fp16" else cv2.dnn.DNN_TARGET_CUDA
            return int(cv2.dnn.DNN_BACKEND_CUDA), int(tgt), target
        log.warning("face_dnn_cuda_unavailable_using_cpu", requested=target)
    return int(cv2.dnn.DNN_BACKEND_DEFAULT), int(cv2.dnn.DNN_TARGET_CPU), "cpu"


def _l2(v: Any) -> np.ndarray:
    e = np.asarray(v, dtype=np.float32).ravel()
    n = float(np.linalg.norm(e))
    return e / n if n > 0 else e


class OpenCVFaceEngine:
    """YuNet face detection on the upper part of each person box, SFace alignment + embedding.

    ``yunet`` / ``sface`` are the verified model bytes (preferred: what was hashed is what is parsed)
    or paths (tests / tools)."""

    def __init__(
        self,
        yunet: bytes | Path,
        sface: bytes | Path,
        params: FaceModelParams | None = None,
        target: str = "cpu",
    ) -> None:
        import cv2

        self._cv2 = cv2
        self.params = p = params or FaceModelParams()
        backend, tgt, self.target = dnn_backend_target(cv2, target)
        if isinstance(yunet, bytes) and isinstance(sface, bytes):
            empty = np.empty(0, np.uint8)
            det_buf, rec_buf = np.frombuffer(yunet, np.uint8), np.frombuffer(sface, np.uint8)
            self._det = cv2.FaceDetectorYN.create(
                "onnx", det_buf, empty, (320, 320), p.score, p.nms, p.top_k, backend, tgt
            )
            self._rec = cv2.FaceRecognizerSF.create("onnx", rec_buf, empty, backend, tgt)
        else:
            self._det = cv2.FaceDetectorYN.create(
                str(yunet), "", (320, 320), p.score, p.nms, p.top_k, backend, tgt
            )
            self._rec = cv2.FaceRecognizerSF.create(str(sface), "", backend, tgt)
        self._lock = threading.Lock()

    def detect(self, img: ImageArray) -> np.ndarray:
        """All faces (N x 15: box, 5 landmarks, score) in a BGR image; empty array when none."""
        img = np.ascontiguousarray(img)
        with self._lock:
            self._det.setInputSize((img.shape[1], img.shape[0]))
            _, faces = self._det.detect(img)
        return np.zeros((0, 15), np.float32) if faces is None else np.asarray(faces, np.float32)

    def embed(self, img: ImageArray, person_boxes: Sequence[BBox]) -> list[np.ndarray | None]:
        out: list[np.ndarray | None] = []
        for b in person_boxes:
            upper = (b[0], b[1], b[2], b[1] + 0.45 * (b[3] - b[1]))
            c = np.ascontiguousarray(crop(img, upper, pad=0.1))
            if c.shape[0] < 24 or c.shape[1] < 24:
                out.append(None)
                continue
            with self._lock:
                self._det.setInputSize((c.shape[1], c.shape[0]))
                _, faces = self._det.detect(c)
                if faces is None or len(faces) == 0:
                    out.append(None)
                    continue
                best = faces[int(np.argmax(faces[:, -1]))]
                if min(best[2], best[3]) < self.params.match_min_face_px:
                    out.append(None)  # too small for a reliable identity feature
                    continue
                aligned = self._rec.alignCrop(c, best)
                feat = self._rec.feature(aligned)
            out.append(_l2(feat))
        return out

    def enrol(self, img: ImageArray) -> EnrolFace:
        """Enrolment photo (whole frame, one person facing the camera): exactly one sharp,
        large, confident face, else a rejection reason. Large photos are downscaled to 1280 px."""
        cv2 = self._cv2
        p = self.params
        h, w = img.shape[:2]
        scale = min(1.0, 1280.0 / max(h, w))
        if scale < 1.0:
            img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
            h, w = img.shape[:2]
        img = np.ascontiguousarray(img)
        with self._lock:
            self._det.setInputSize((w, h))
            _, faces = self._det.detect(img)
            if faces is None or len(faces) == 0:
                return EnrolFace(None, 0.0, "no_face")
            big = [f for f in faces if min(f[2], f[3]) >= p.enrol_min_face_px * 0.5]
            if len(big) > 1:
                return EnrolFace(None, 0.0, "multiple_faces")
            best = faces[int(np.argmax(faces[:, -1]))]
            score = float(best[-1])
            face_px = float(min(best[2], best[3]))
            if face_px < p.enrol_min_face_px:
                return EnrolFace(None, 0.0, "face_too_small")
            if score < p.enrol_min_score:
                return EnrolFace(None, 0.0, "low_confidence")
            aligned = self._rec.alignCrop(img, best)
            gray = cv2.cvtColor(aligned, cv2.COLOR_BGR2GRAY)
            sharp = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            if sharp < p.enrol_min_sharpness:
                return EnrolFace(None, 0.0, "blurry")
            feat = self._rec.feature(aligned)
        return EnrolFace(_l2(feat), enrol_quality(score, face_px, sharp))


# Reasons the face models can give (a subset of face_enrol.REJECTION_REASONS, the contract list).
ENROL_REASONS = ("no_face", "multiple_faces", "face_too_small", "low_confidence", "blurry")


@dataclass(frozen=True)
class EnrolFace:
    """Result of analysing one enrolment photo: an embedding + quality, or a rejection reason."""

    embedding: np.ndarray | None
    quality: float
    reason: str | None = None  # no_face | multiple_faces | face_too_small | low_confidence | blurry


@runtime_checkable
class EnrolEngine(Protocol):
    def enrol(self, img: ImageArray) -> EnrolFace: ...


ENROL_MIN_FACE_PX = FaceModelParams.enrol_min_face_px
ENROL_MIN_SCORE = FaceModelParams.enrol_min_score
ENROL_MIN_SHARPNESS = FaceModelParams.enrol_min_sharpness  # Laplacian variance, aligned 112x112 crop


def enrol_quality(score: float, face_px: float, sharpness: float) -> float:
    """0..1: detector confidence x size factor x sharpness factor (stored as ``quality_score``)."""
    size_f = min(1.0, face_px / 160.0)
    sharp_f = min(1.0, sharpness / 150.0)
    return round(max(0.0, min(1.0, score * (0.5 + 0.5 * size_f) * (0.5 + 0.5 * sharp_f))), 3)


class FakeFaceEngine:
    def __init__(self, fn: Callable[[BBox], np.ndarray | None]) -> None:
        self._fn = fn

    def embed(self, img: ImageArray, person_boxes: Sequence[BBox]) -> list[np.ndarray | None]:
        return [self._fn(b) for b in person_boxes]

    def enrol(self, img: ImageArray) -> EnrolFace:
        h, w = img.shape[:2]
        e = self._fn((0.0, 0.0, float(w), float(h)))
        return EnrolFace(e, 0.95) if e is not None else EnrolFace(None, 0.0, "no_face")
