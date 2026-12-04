"""Consented staff face recognition (YuNet + SFace, OpenCV Zoo, Apache-2.0).

Privacy invariants (DPDP / product spec):
- Faces are matched **only** against ``staff_face_templates`` of the camera's own tenant whose
  consent is active. There is no customer gallery. Enrolment happens only from photos uploaded for a
  consented staff member (``wm.cmd.face.enrol``, :mod:`vision_worker.face_enrol`), never from camera
  footage.
- Embeddings of non-matching faces are discarded immediately; embeddings are never logged,
  published or persisted. Only ``staff_id`` + similarity leave this module.
- Consent withdrawal (P10) is applied on the next template refresh (config.changed or TTL <= 24h).
"""

from __future__ import annotations

import base64
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, runtime_checkable

import numpy as np

from vision_worker.domain import BBox, ImageArray
from vision_worker.models.secondary import crop

SFACE_COSINE_THRESHOLD = 0.363  # OpenCV Zoo recommended operating point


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

    def __init__(self, threshold: float = SFACE_COSINE_THRESHOLD) -> None:
        self.threshold = threshold
        self._by_tenant: dict[str, tuple[np.ndarray, list[str]]] = {}
        self._loaded_at: dict[str, float] = {}
        self._lock = threading.Lock()

    def set(self, tenant_id: str, templates: Sequence[StaffTemplate]) -> None:
        mat = np.stack([t.embedding for t in templates]) if templates else np.zeros((0, 128), np.float32)
        with self._lock:
            self._by_tenant[tenant_id] = (mat, [t.staff_id for t in templates])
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
        with self._lock:
            entry = self._by_tenant.get(tenant_id)
        if entry is None or not entry[1]:
            return None
        mat, ids = entry
        e = np.asarray(embedding, dtype=np.float32).ravel()
        n = float(np.linalg.norm(e))
        if n == 0 or e.shape[0] != mat.shape[1]:
            return None
        sims = mat @ (e / n)
        i = int(sims.argmax())
        s = float(sims[i])
        return (ids[i], s) if s >= self.threshold else None


@runtime_checkable
class FaceEngine(Protocol):
    def embed(self, img: ImageArray, person_boxes: Sequence[BBox]) -> list[np.ndarray | None]: ...


class OpenCVFaceEngine:
    """YuNet face detection on the upper part of each person box, SFace alignment + embedding."""

    def __init__(self, yunet_path: Path, sface_path: Path, score_threshold: float = 0.8) -> None:
        import cv2

        self._cv2 = cv2
        self._det = cv2.FaceDetectorYN.create(str(yunet_path), "", (320, 320), score_threshold, 0.3, 50)
        self._rec = cv2.FaceRecognizerSF.create(str(sface_path), "")
        self._lock = threading.Lock()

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
                aligned = self._rec.alignCrop(c, best)
                feat = self._rec.feature(aligned)
            out.append(np.asarray(feat, dtype=np.float32).ravel())
        return out

    def enrol(self, img: ImageArray) -> EnrolFace:
        """Enrolment photo (whole frame, one person facing the camera): exactly one sharp,
        large, confident face, else a rejection reason. Large photos are downscaled to 1280 px."""
        cv2 = self._cv2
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
            big = [f for f in faces if min(f[2], f[3]) >= ENROL_MIN_FACE_PX * 0.5]
            if len(big) > 1:
                return EnrolFace(None, 0.0, "multiple_faces")
            best = faces[int(np.argmax(faces[:, -1]))]
            score = float(best[-1])
            face_px = float(min(best[2], best[3]))
            if face_px < ENROL_MIN_FACE_PX:
                return EnrolFace(None, 0.0, "face_too_small")
            if score < ENROL_MIN_SCORE:
                return EnrolFace(None, 0.0, "low_confidence")
            aligned = self._rec.alignCrop(img, best)
            gray = cv2.cvtColor(aligned, cv2.COLOR_BGR2GRAY)
            sharp = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            if sharp < ENROL_MIN_SHARPNESS:
                return EnrolFace(None, 0.0, "blurry")
            feat = self._rec.feature(aligned)
        return EnrolFace(np.asarray(feat, dtype=np.float32).ravel(), enrol_quality(score, face_px, sharp))


@dataclass(frozen=True)
class EnrolFace:
    """Result of analysing one enrolment photo: an embedding + quality, or a rejection reason."""

    embedding: np.ndarray | None
    quality: float
    reason: str | None = None  # no_face | multiple_faces | face_too_small | low_confidence | blurry


@runtime_checkable
class EnrolEngine(Protocol):
    def enrol(self, img: ImageArray) -> EnrolFace: ...


ENROL_MIN_FACE_PX = 80
ENROL_MIN_SCORE = 0.9
ENROL_MIN_SHARPNESS = 40.0  # variance of the Laplacian on the aligned 112x112 crop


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
