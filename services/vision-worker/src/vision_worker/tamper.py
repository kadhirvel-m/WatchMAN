"""Camera tamper analysis (failure mode V05): black-out, covered/sprayed, defocused, moved.

Cheap per-frame statistics on a 160px-wide grayscale thumbnail:
- mean luma and luma std  -> black / covered (cloth, spray, hand: low texture)
- Laplacian variance vs the camera's learned baseline -> blur / defocus
- phase-correlation shift + normalised cross-correlation vs reference -> moved / re-pointed

A reference is learned per (camera, day/night profile) from healthy frames and adapted slowly so
lighting drift does not look like tampering.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

import cv2
import numpy as np

from vision_worker.domain import ImageArray

THUMB_W = 160


class TamperStatus(StrEnum):
    OK = "ok"
    BLACK = "black"
    COVERED = "covered"
    BLURRED = "blurred"
    MOVED = "moved"


@dataclass(frozen=True)
class TamperConfig:
    black_luma: float = 16.0
    covered_std: float = 7.0
    blur_ratio: float = 0.25  # current laplacian var < ratio * baseline
    blur_abs_min: float = 15.0
    move_shift_frac: float = 0.08  # phase-correlation shift > 8% of width
    move_ncc: float = 0.35  # global similarity to reference below this
    warmup_frames: int = 5
    ref_alpha: float = 0.02


@dataclass(frozen=True)
class TamperMetrics:
    status: TamperStatus
    luma: float
    luma_std: float
    lap_var: float
    baseline_lap_var: float | None
    shift_frac: float
    ncc: float
    saturation: float | None


def thumbnail(img: ImageArray) -> tuple[np.ndarray, float | None]:
    """Return (gray float32 thumbnail, mean saturation or None for single-channel input)."""
    h, w = img.shape[:2]
    scale = THUMB_W / float(w)
    small = cv2.resize(img, (THUMB_W, max(int(h * scale), 1)), interpolation=cv2.INTER_AREA)
    if small.ndim == 3 and small.shape[2] == 3:
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        sat = float(cv2.cvtColor(small, cv2.COLOR_BGR2HSV)[:, :, 1].mean())
    else:
        gray = small if small.ndim == 2 else small[:, :, 0]
        sat = None
    return gray.astype(np.float32), sat


class TamperAnalyzer:
    """Stateful per-camera analyzer; keyed references per profile (day/night, V06)."""

    def __init__(self, cfg: TamperConfig | None = None) -> None:
        self.cfg = cfg or TamperConfig()
        self._ref: dict[str, np.ndarray] = {}
        self._lap: dict[str, float] = {}
        self._seen: dict[str, int] = {}

    def reset_reference(self, profile: str | None = None) -> None:
        """Called after an operator confirms a legitimate camera re-position."""
        for d in (self._ref, self._lap, self._seen):
            if profile is None:
                d.clear()
            else:
                d.pop(profile, None)

    def analyze(self, img: ImageArray, profile: str = "day") -> TamperMetrics:
        gray, sat = thumbnail(img)
        return self.analyze_gray(gray, profile, sat)

    def analyze_gray(self, gray: np.ndarray, profile: str, saturation: float | None = None) -> TamperMetrics:
        cfg = self.cfg
        luma = float(gray.mean())
        std = float(gray.std())
        lap = float(cv2.Laplacian(gray, cv2.CV_32F).var())
        ref = self._ref.get(profile)
        base_lap = self._lap.get(profile)
        shift_frac, ncc = 0.0, 1.0
        if ref is not None and ref.shape == gray.shape:
            shift_frac, ncc = _compare(ref, gray)

        if luma < cfg.black_luma:
            status = TamperStatus.BLACK
        elif std < cfg.covered_std:
            status = TamperStatus.COVERED
        elif base_lap is not None and lap < max(cfg.blur_abs_min, cfg.blur_ratio * base_lap):
            status = TamperStatus.BLURRED
        elif ref is not None and (shift_frac > cfg.move_shift_frac or ncc < cfg.move_ncc):
            status = TamperStatus.MOVED
        else:
            status = TamperStatus.OK

        if status is TamperStatus.OK:
            self._learn(profile, gray, lap)
        return TamperMetrics(status, luma, std, lap, base_lap, shift_frac, ncc, saturation)

    def _learn(self, profile: str, gray: np.ndarray, lap: float) -> None:
        seen = self._seen.get(profile, 0) + 1
        self._seen[profile] = seen
        ref = self._ref.get(profile)
        if ref is None or ref.shape != gray.shape:
            self._ref[profile] = gray.copy()
            self._lap[profile] = lap
            return
        a = 0.3 if seen <= self.cfg.warmup_frames else self.cfg.ref_alpha
        self._ref[profile] = (1 - a) * ref + a * gray
        self._lap[profile] = (1 - a) * self._lap[profile] + a * lap


def _compare(ref: np.ndarray, cur: np.ndarray) -> tuple[float, float]:
    win = cv2.createHanningWindow((ref.shape[1], ref.shape[0]), cv2.CV_32F)
    (dx, dy), _resp = cv2.phaseCorrelate(ref.astype(np.float32), cur.astype(np.float32), win)
    shift = float(np.hypot(dx, dy)) / float(ref.shape[1])
    a = ref - ref.mean()
    b = cur - cur.mean()
    denom = float(np.sqrt((a * a).sum() * (b * b).sum()))
    ncc = float((a * b).sum() / denom) if denom > 1e-6 else 0.0
    return shift, ncc
