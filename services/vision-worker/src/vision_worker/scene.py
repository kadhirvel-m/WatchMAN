"""ROI scene models: rolling-shutter / dock-door state (BL-07, BL-30) and ROI change vs a learned
background (object removed, BL-44).

``ShutterStateModel`` (CPU, no weights) classifies a shutter ROI into ``open | closed | partial``:
a rolling shutter is a stack of horizontal slats, so a closed band of the ROI has much more
vertical-gradient energy (horizontal edges) than horizontal-gradient energy and its rows are nearly
uniform left-to-right. The ROI is cut into horizontal bands; ``closed_fraction`` is the share of
bands that look like shutter. Once the model has seen a confident "closed" view it keeps that
appearance as a reference, which also covers plain (unslatted) doors. An optional learned
classifier (registry ``attr-shutter-state``) overrides the heuristic when present. A small
hysteresis (``confirm_n`` consecutive identical readings) keeps the published state stable.

``RoiChangeModel`` learns the empty-ROI appearance while nobody occludes it and reports the mean
absolute difference (0..255 scale) of the current ROI vs that reference.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

import cv2
import numpy as np

from vision_worker.domain import BBox, ImageArray
from vision_worker.geometry import Zone
from vision_worker.models.secondary import crop

STATES = ("open", "closed", "partial")


def zone_bbox(zone: Zone) -> BBox:
    xs = [p[0] for p in zone.polygon]
    ys = [p[1] for p in zone.polygon]
    return (min(xs), min(ys), max(xs), max(ys))


def _roi_gray(img: ImageArray, zone: Zone, size: tuple[int, int]) -> np.ndarray:
    c = crop(img, zone_bbox(zone), pad=0.0)
    g = cv2.cvtColor(c, cv2.COLOR_BGR2GRAY) if c.ndim == 3 else c
    return cv2.resize(g, size, interpolation=cv2.INTER_AREA).astype(np.float32)


@dataclass(frozen=True)
class ShutterReading:
    state: str
    closed_fraction: float
    confidence: float
    raw_state: str  # before hysteresis

    def as_signal(self) -> dict[str, float | str]:
        return {
            "state": self.state,
            "closed_fraction": round(self.closed_fraction, 3),
            "confidence": round(self.confidence, 3),
            "raw_state": self.raw_state,
        }


class ShutterStateModel:
    BANDS = 12
    SIZE = (64, 96)  # (w, h)

    def __init__(
        self,
        zone: Zone,
        slat_threshold: float = 0.62,
        closed_at: float = 0.85,
        open_at: float = 0.2,
        confirm_n: int = 3,
    ) -> None:
        self.zone = zone
        self.slat_threshold = slat_threshold
        self.closed_at = closed_at
        self.open_at = open_at
        self.confirm_n = confirm_n
        self.closed_ref: np.ndarray | None = None
        self.state: str | None = None
        self._pending: str | None = None
        self._pending_n = 0

    # ---------------------------------------------------------------- band analysis
    def band_scores(self, roi: np.ndarray) -> np.ndarray:
        gy = np.abs(cv2.Sobel(roi, cv2.CV_32F, 0, 1, ksize=3))
        gx = np.abs(cv2.Sobel(roi, cv2.CV_32F, 1, 0, ksize=3))
        h = roi.shape[0]
        out = np.zeros(self.BANDS, np.float32)
        for i in range(self.BANDS):
            sl = slice(i * h // self.BANDS, (i + 1) * h // self.BANDS)
            ey, ex = float(gy[sl].sum()), float(gx[sl].sum())
            band = roi[sl]
            orient = ey / (ey + ex + 1e-6)
            row_std = float(band.std(axis=1).mean())
            col_profile_std = float(band.mean(axis=1).std())
            uniform = col_profile_std / (row_std + col_profile_std + 1e-6)
            textured = 1.0 if (ey + ex) / band.size > 2.0 else 0.0
            out[i] = textured * (0.6 * orient + 0.4 * uniform)
        if self.closed_ref is not None:
            for i in range(self.BANDS):
                sl = slice(i * h // self.BANDS, (i + 1) * h // self.BANDS)
                if _ncc(roi[sl], self.closed_ref[sl]) > 0.8:
                    out[i] = max(out[i], 0.9)
        return out

    def classify(self, img: ImageArray, learned: Mapping[str, float] | None = None) -> ShutterReading:
        """``learned``: optional classifier probabilities ``{open, closed, partial}``."""
        roi = _roi_gray(img, self.zone, self.SIZE)
        if learned and all(k in learned for k in STATES):
            raw = max(STATES, key=lambda k: float(learned[k]))
            conf = float(learned[raw])
            frac = float(learned["closed"]) + 0.5 * float(learned["partial"])
        else:
            scores = self.band_scores(roi)
            closed_bands = scores >= self.slat_threshold
            frac = float(closed_bands.mean())
            if frac >= self.closed_at:
                raw = "closed"
            elif frac <= self.open_at:
                raw = "open"
            else:
                raw = "partial"
            margin = min(abs(frac - self.closed_at), abs(frac - self.open_at))
            conf = float(min(0.55 + margin * 2.0, 0.99))
        if raw == "closed" and frac >= 0.95:
            self.closed_ref = roi if self.closed_ref is None else 0.9 * self.closed_ref + 0.1 * roi
        return ShutterReading(self._debounce(raw), frac, conf, raw)

    def _debounce(self, raw: str) -> str:
        if self.state is None:
            self.state = raw
            return raw
        if raw == self.state:
            self._pending, self._pending_n = None, 0
            return self.state
        if raw == self._pending:
            self._pending_n += 1
        else:
            self._pending, self._pending_n = raw, 1
        if self._pending_n >= self.confirm_n:
            self.state, self._pending, self._pending_n = raw, None, 0
        return self.state


class RoiChangeModel:
    SIZE = (48, 48)

    def __init__(self, zone: Zone, learn_alpha: float = 0.05) -> None:
        self.zone = zone
        self.alpha = learn_alpha
        self.ref: np.ndarray | None = None
        self._stable = 0

    def update(self, img: ImageArray, occluded: bool, allow_learning: bool = True) -> float | None:
        """Returns the mean abs diff vs the learned empty-ROI reference (None until learned).

        Learning only happens while not occluded *and* the view is close to the reference (or
        before any reference exists), so an item that disappears never becomes "normal" quickly;
        ``allow_learning=False`` freezes the reference (e.g. while armed / after hours).
        """
        roi = _roi_gray(img, self.zone, self.SIZE)
        if self.ref is None:
            if not occluded and allow_learning:
                self._stable += 1
                if self._stable >= 3:
                    self.ref = roi
            return None
        diff = float(np.abs(roi - self.ref).mean())
        if not occluded and allow_learning and diff < 6.0:
            self.ref = (1 - self.alpha) * self.ref + self.alpha * roi
        return diff


def _ncc(a: np.ndarray, b: np.ndarray) -> float:
    a = a - a.mean()
    b = b - b.mean()
    d = float(np.sqrt((a * a).sum() * (b * b).sum()))
    return float((a * b).sum() / d) if d > 1e-6 else 0.0
