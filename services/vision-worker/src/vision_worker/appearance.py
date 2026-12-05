"""Appearance descriptors for search across cameras WITHOUT face identity (BL-15) and for short-term
re-entry counting (recce / repeat passes, BL-12).

Privacy (DPDP)
- Person crops have the head region removed *before* the descriptor is computed, and the stored
  thumbnail has the head pixelated: the vector describes clothing colour / body appearance, never a
  face. No face model is involved.
- Persisted records (``wm.event.appearance.<tenant>`` -> ``appearance_embeddings`` pgvector) are
  produced only when the tenant flag ``appearance_search`` is on (opt-in per tenant). The short-term
  in-memory gallery used by the loitering rule lives at most ``window_s`` (30 min) and is never
  written anywhere.
- ``track_ref`` is an opaque per-day hash, so records cannot be chained across days by track id.

Descriptors
- ``hsv-parts-v1`` (CPU, no weights, default): torso and legs (or vehicle top/bottom) each get a
  16(H) x 4(S) x 2(V) histogram (128 dims), Hellinger-mapped and L2-normalised -> 256 dims.
- ONNX re-id embedder (registry ``reid-appearance``, must output 256 dims) when present.
Both produce unit vectors so pgvector cosine distance (``<=>``) ranks matches.
"""

from __future__ import annotations

import hashlib
from collections import deque
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Protocol, runtime_checkable

import cv2
import numpy as np

from vision_worker.domain import LEFT_OBJECT_CLASSES, PERSON, VEHICLE_CLASSES, ImageArray, Track
from vision_worker.geometry import iou
from vision_worker.models.detector import preprocess
from vision_worker.models.onnx_backend import OnnxSession
from vision_worker.models.registry import ModelSpec
from vision_worker.models.secondary import crop

EMBED_DIM = 256
HEAD_FRACTION = 0.2
FALLBACK_MODEL = "hsv-parts-v1@1.0.0"
INDEXED_CLASSES = frozenset({PERSON}) | VEHICLE_CLASSES | frozenset({"scooter", "bicycle"})


def strip_head(person_crop: ImageArray, fraction: float = HEAD_FRACTION) -> ImageArray:
    """Drop the top ``fraction`` of a person crop (no face pixels reach the descriptor)."""
    h = person_crop.shape[0]
    cut = min(max(round(h * fraction), 1), max(h - 2, 1))
    return person_crop[cut:]


@runtime_checkable
class AppearanceEmbedder(Protocol):
    model: str  # "<name>@<version>"

    def embed(self, crops: Sequence[ImageArray], kinds: Sequence[str]) -> list[np.ndarray]: ...


class HistogramEmbedder:
    """Deterministic CPU descriptor (see module docstring)."""

    model = FALLBACK_MODEL

    def embed(self, crops: Sequence[ImageArray], kinds: Sequence[str]) -> list[np.ndarray]:
        return [self._one(c, k) for c, k in zip(crops, kinds, strict=True)]

    @staticmethod
    def _part(hsv: np.ndarray) -> np.ndarray:
        if hsv.size == 0:
            return np.zeros(128, np.float32)
        hist = np.asarray(
            cv2.calcHist([hsv], [0, 1, 2], None, [16, 4, 2], [0, 180, 0, 256, 0, 256]), np.float32
        ).ravel()
        s = float(hist.sum())
        if s > 0:
            hist = hist / s
        return np.sqrt(hist).astype(np.float32)

    def _one(self, c: ImageArray, kind: str) -> np.ndarray:
        src: np.ndarray = strip_head(c) if kind == PERSON else c
        if src.ndim == 2:
            src = np.asarray(cv2.cvtColor(src, cv2.COLOR_GRAY2BGR))
        small = np.asarray(cv2.resize(src, (32, 64), interpolation=cv2.INTER_AREA))
        hsv = np.asarray(cv2.cvtColor(small, cv2.COLOR_BGR2HSV))
        split = 28 if kind == PERSON else 32  # torso ends a little above the crop middle
        v = np.concatenate([self._part(hsv[:split]), self._part(hsv[split:])])
        n = float(np.linalg.norm(v))
        return (v / n if n > 0 else v).astype(np.float32)


class OnnxAppearanceEmbedder:
    """Body / vehicle re-id network exported to ONNX (registry ``reid-appearance``)."""

    def __init__(self, spec: ModelSpec, session: OnnxSession) -> None:
        self.spec = spec
        self.model = spec.key
        self.session = session

    def embed(self, crops: Sequence[ImageArray], kinds: Sequence[str]) -> list[np.ndarray]:
        if not crops:
            return []
        prepared = [strip_head(c) if k == PERSON else c for c, k in zip(crops, kinds, strict=True)]
        x = preprocess(prepared, self.spec.input_size, self.spec.input_format)
        (out,) = self.session.run({self.session.input_name: x})[:1]
        out = np.asarray(out, np.float32).reshape(len(prepared), -1)
        if out.shape[1] != EMBED_DIM:
            raise ValueError(f"{self.model}: embedding dim {out.shape[1]} != {EMBED_DIM}")
        norms = np.linalg.norm(out, axis=1, keepdims=True)
        return list(out / np.maximum(norms, 1e-9))


# ------------------------------------------------------------------------------ attributes
_HUES = (
    (8, "red"),
    (22, "orange"),
    (34, "yellow"),
    (85, "green"),
    (100, "cyan"),
    (130, "blue"),
    (150, "purple"),
    (170, "pink"),
    (181, "red"),
)


def dominant_colour(img: ImageArray) -> str:
    """Coarse colour name of the dominant pixel mass (search filter 'red shirt')."""
    if img.size == 0:
        return "unknown"
    src: np.ndarray = img
    if src.ndim == 2:
        src = np.asarray(cv2.cvtColor(src, cv2.COLOR_GRAY2BGR))
    hsv = cv2.cvtColor(cv2.resize(src, (16, 16), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2HSV)
    px = hsv.reshape(-1, 3).astype(np.int32)
    names: list[str] = []
    for h, s, v in px:
        if v < 50:
            names.append("black")
        elif s < 45:
            names.append("white" if v > 180 else "grey")
        else:
            names.append(next(n for lim, n in _HUES if h < lim))
    vals, counts = np.unique(np.array(names), return_counts=True)
    return str(vals[int(np.argmax(counts))])


def describe(img_crop: ImageArray, track: Track, others: Sequence[Track]) -> dict[str, object]:
    if track.cls == PERSON:
        body = strip_head(img_crop)
        mid = int(body.shape[0] * 0.45)
        bag = any(o.cls in LEFT_OBJECT_CLASSES and iou(o.bbox, track.bbox) > 0.02 for o in others)
        # keys match ai-brain's search filter (contracts/additions/schemas/ai-brain/search.request.json)
        attrs: dict[str, object] = {
            "upper_color": dominant_colour(body[:mid]),
            "lower_color": dominant_colour(body[mid:]),
        }
        if bag:
            attrs["carrying"] = "bag"
        if "helmet" in track.attributes and track.attr("helmet") >= 0.5:
            attrs["headwear"] = "helmet"
        return attrs
    return {"vehicle_type": track.cls, "vehicle_color": dominant_colour(img_crop)}


# ------------------------------------------------------------------------------ per-camera indexer
@dataclass
class _Acc:
    cls: str
    first: float
    last: float
    n: int = 0
    vec: np.ndarray = field(default_factory=lambda: np.zeros(EMBED_DIM, np.float32))
    best_area: float = 0.0
    best_crop: ImageArray | None = None
    best_attrs: dict[str, object] = field(default_factory=dict)
    last_sample: float = float("-inf")
    visits: int = 1
    matched: bool = False

    def mean(self) -> np.ndarray:
        n = float(np.linalg.norm(self.vec))
        return self.vec / n if n > 0 else self.vec


@dataclass(frozen=True)
class AppearanceRecord:
    track_id: str
    object_class: str
    first_seen: float
    last_seen: float
    embedding: np.ndarray
    model: str
    attributes: dict[str, object]
    samples: int
    thumbnail: ImageArray | None


@dataclass
class IndexerConfig:
    sample_every_s: float = 1.0
    max_samples: int = 8
    min_samples: int = 2
    min_age_s: float = 1.5
    end_after_s: float = 5.0
    min_box_h: float = 0.08  # normalised; tiny far-away boxes give useless colour
    min_score: float = 0.5
    revisit_window_s: float = 1800.0
    revisit_similarity: float = 0.88
    gallery_max: int = 500


class AppearanceIndexer:
    """Accumulates per-track descriptors; finalises a record when a track ends."""

    def __init__(self, embedder: AppearanceEmbedder, cfg: IndexerConfig | None = None) -> None:
        self.embedder = embedder
        self.cfg = cfg or IndexerConfig()
        self._acc: dict[str, _Acc] = {}
        # short-term gallery for re-entry counting: (ended_at, class, unit vector)
        self._gallery: deque[tuple[float, str, np.ndarray]] = deque(maxlen=self.cfg.gallery_max)

    def observe(self, img: ImageArray, tracks: Sequence[Track], ts: float) -> None:
        cfg = self.cfg
        todo: list[tuple[Track, _Acc]] = []
        for t in tracks:
            if t.cls not in INDEXED_CLASSES or t.score < cfg.min_score:
                continue
            if (t.bbox[3] - t.bbox[1]) < cfg.min_box_h:
                continue
            acc = self._acc.get(t.track_id)
            if acc is None:
                acc = self._acc[t.track_id] = _Acc(t.cls, ts, ts)
            acc.last = ts
            if acc.n >= cfg.max_samples or ts - acc.last_sample < cfg.sample_every_s:
                t.attributes["appearance_visits"] = acc.visits
                continue
            acc.last_sample = ts
            todo.append((t, acc))
        if not todo:
            return
        crops = [crop(img, t.bbox, pad=0.0) for t, _ in todo]
        vecs = self.embedder.embed(crops, [t.cls for t, _ in todo])
        for (t, acc), c, v in zip(todo, crops, vecs, strict=True):
            acc.vec = acc.vec + v
            acc.n += 1
            area = (t.bbox[2] - t.bbox[0]) * (t.bbox[3] - t.bbox[1]) * t.score
            if area > acc.best_area:
                acc.best_area, acc.best_crop = area, c.copy()
                acc.best_attrs = describe(c, t, tracks)
            if not acc.matched and acc.n >= self.cfg.min_samples:
                acc.visits = 1 + self._revisits(acc.cls, acc.mean(), ts)
                acc.matched = True
            t.attributes["appearance_visits"] = acc.visits

    def _revisits(self, cls: str, vec: np.ndarray, ts: float) -> int:
        cfg = self.cfg
        return sum(
            1
            for ended, c, g in self._gallery
            if c == cls
            and ts - ended <= cfg.revisit_window_s
            and float(np.dot(vec, g)) >= cfg.revisit_similarity
        )

    def finalize(self, ts: float, force: bool = False) -> list[AppearanceRecord]:
        cfg = self.cfg
        out: list[AppearanceRecord] = []
        for tid in [k for k, a in self._acc.items() if force or ts - a.last > cfg.end_after_s]:
            acc = self._acc.pop(tid)
            if acc.n < cfg.min_samples or acc.last - acc.first < cfg.min_age_s:
                continue
            vec = acc.mean()
            self._gallery.append((acc.last, acc.cls, vec))
            out.append(
                AppearanceRecord(
                    track_id=tid,
                    object_class=acc.cls,
                    first_seen=acc.first,
                    last_seen=acc.last,
                    embedding=vec,
                    model=self.embedder.model,
                    attributes=dict(acc.best_attrs),
                    samples=acc.n,
                    thumbnail=acc.best_crop,
                )
            )
        while self._gallery and ts - self._gallery[0][0] > cfg.revisit_window_s:
            self._gallery.popleft()
        return out


def track_ref(camera_id: str, track_id: str, day: str) -> str:
    """Opaque per-day reference (records cannot be chained across days by track id)."""
    return hashlib.sha256(f"{camera_id}:{track_id}:{day}".encode()).hexdigest()[:16]


def cosine(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    return float(np.dot(a, b) / (na * nb)) if na > 0 and nb > 0 else 0.0
