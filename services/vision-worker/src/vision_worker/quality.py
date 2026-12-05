"""Image-quality camera health (BL-20): blur, dirty lens / haze, IR failure at night, near-lens
obstruction (cobwebs, dirt blobs), colour cast, exposure, noise and view shift vs reference.

Cheap statistics on a 160x(90..120) thumbnail, computed every ``interval_s`` (not every frame):

| score         | signal                                                                          |
|---------------|---------------------------------------------------------------------------------|
| sharpness     | Laplacian variance vs the camera's learned baseline (per day/night profile)       |
| haze          | dark-channel prior (dirty / fogged lens lifts the per-pixel min channel) + RMS    |
| ir            | at night by clock: frame dark (IR LEDs dead) or still colourful (IR-cut stuck)    |
| obstruction   | 8x6 cells whose local texture stays far below their own baseline (persisted EMA)  |
| colour_cast   | mean Lab a*/b* offset from neutral (day profile only; IR night is grayscale)      |
| exposure      | clipped dark / bright fractions and mean luma                                     |
| noise         | robust sigma of (gray - median3)                                                  |
| view          | phase-correlation shift + NCC vs the reference (operator snapshot or learned)     |

Every score is 0..1 where 1 is healthy; ``overall`` is the minimum. ``issues`` lists the scores
below their threshold. The learned state (baselines, reference) can be persisted under
``WM_STATE_DIR`` so a restart does not forget what the healthy view looked like.
"""

from __future__ import annotations

import contextlib
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from vision_worker.domain import ImageArray

THUMB_W = 160
CELLS_X, CELLS_Y = 8, 6

ISSUES = (
    "blur",
    "dirty_lens",
    "ir_failure",
    "obstruction",
    "colour_cast",
    "underexposed",
    "overexposed",
    "noisy",
    "view_shift",
)


@dataclass(frozen=True)
class QualityConfig:
    blur_threshold: float = 0.45  # sharpness score below => blur
    haze_threshold: float = 0.5
    obstruction_threshold: float = 0.6  # score = 1 - obstructed fraction * scale
    cast_threshold: float = 0.5
    exposure_threshold: float = 0.4
    noise_threshold: float = 0.4
    view_threshold: float = 0.5
    ir_dark_luma: float = 28.0  # mean luma below this at night => IR not illuminating
    ir_colour_saturation: float = 35.0  # night + colourful => IR-cut filter stuck in day mode
    cell_low_ratio: float = 0.25  # cell texture < ratio * its baseline => obstructed this sample
    cell_persist_alpha: float = 0.25  # EMA weight of the per-cell obstruction indicator
    learn_alpha: float = 0.05
    warmup_samples: int = 3


@dataclass
class QualityReport:
    overall: float
    scores: dict[str, float]
    issues: list[str]
    metrics: dict[str, float] = field(default_factory=dict)
    profile: str = "day"
    obstructed_cells: list[int] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["overall"] = round(self.overall, 3)
        d["scores"] = {k: round(v, 3) for k, v in self.scores.items()}
        d["metrics"] = {k: round(v, 3) for k, v in self.metrics.items()}
        return d


def _thumb(img: ImageArray) -> tuple[np.ndarray, np.ndarray | None]:
    h, w = img.shape[:2]
    small = cv2.resize(
        img, (THUMB_W, max(int(h * THUMB_W / float(w)), CELLS_Y)), interpolation=cv2.INTER_AREA
    )
    if small.ndim == 2:
        return small.astype(np.float32), None
    return cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32), small


def _cells(arr: np.ndarray) -> list[np.ndarray]:
    h, w = arr.shape[:2]
    out = []
    for j in range(CELLS_Y):
        for i in range(CELLS_X):
            out.append(
                arr[j * h // CELLS_Y : (j + 1) * h // CELLS_Y, i * w // CELLS_X : (i + 1) * w // CELLS_X]
            )
    return out


class ImageQualityAnalyzer:
    """Stateful per camera; baselines are kept per profile (day/night, V06)."""

    def __init__(self, cfg: QualityConfig | None = None) -> None:
        self.cfg = cfg or QualityConfig()
        self._lap: dict[str, float] = {}
        self._cell_lap: dict[str, np.ndarray] = {}
        self._cell_ind: dict[str, np.ndarray] = {}
        self._ref: dict[str, np.ndarray] = {}
        self._pinned_ref: dict[str, np.ndarray] = {}  # operator reference snapshot (never adapted)
        self._seen: dict[str, int] = {}

    # ------------------------------------------------------------------ reference management
    def set_reference(self, img: ImageArray, profile: str = "day") -> None:
        """Operator-confirmed reference view (``cameras.reference_snapshot_key``)."""
        gray, _ = _thumb(img)
        self._pinned_ref[profile] = gray

    def reset(self, profile: str | None = None) -> None:
        for d in (self._lap, self._cell_lap, self._cell_ind, self._ref, self._seen):
            if profile is None:
                d.clear()
            else:
                d.pop(profile, None)

    # ------------------------------------------------------------------ analysis
    def analyze(self, img: ImageArray, profile: str = "day", clock_night: bool = False) -> QualityReport:
        cfg = self.cfg
        gray, colour = _thumb(img)
        luma = float(gray.mean())
        lap = float(cv2.Laplacian(gray, cv2.CV_32F).var())
        metrics: dict[str, float] = {"luma": luma, "lap_var": lap}
        scores: dict[str, float] = {}

        # sharpness vs learned baseline (absolute fallback before the baseline exists)
        base = self._lap.get(profile)
        metrics["baseline_lap_var"] = base or 0.0
        scores["sharpness"] = _clip(lap / base) if base else _clip(lap / 120.0)

        # exposure: clipped fractions + mean
        dark = float((gray < 12).mean())
        bright = float((gray > 245).mean())
        metrics["dark_fraction"], metrics["bright_fraction"] = dark, bright
        scores["exposure_low"] = _clip(1.0 - max(dark - 0.15, 0.0) * 2.0) * _clip(luma / 35.0)
        scores["exposure_high"] = _clip(1.0 - max(bright - 0.08, 0.0) * 3.0) * _clip((250.0 - luma) / 40.0)

        # noise: robust sigma of the high-pass residual on a full-resolution centre patch
        # (downscaling to the thumbnail would average the sensor noise away)
        full = img if img.ndim == 2 else cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        fh, fw = full.shape[:2]
        patch = full[max(fh // 2 - 128, 0) : fh // 2 + 128, max(fw // 2 - 128, 0) : fw // 2 + 128]
        resid = patch.astype(np.float32) - cv2.medianBlur(patch.astype(np.uint8), 3).astype(np.float32)
        sigma = float(1.4826 * np.median(np.abs(resid - np.median(resid))))
        metrics["noise_sigma"] = sigma
        scores["noise"] = _clip(1.0 - max(sigma - 4.0, 0.0) / 12.0)

        # haze / dirty lens: dark channel + RMS contrast (colour, day only)
        sat = None
        if colour is not None:
            hsv = cv2.cvtColor(colour, cv2.COLOR_BGR2HSV)
            sat = float(hsv[:, :, 1].mean())
            metrics["saturation"] = sat
        rms = float(gray.std())
        metrics["rms_contrast"] = rms
        if colour is not None and profile == "day":
            dch = cv2.erode(colour.min(axis=2), np.ones((7, 7), np.uint8))
            dark_ch = float(dch.mean())
            metrics["dark_channel"] = dark_ch
            haze = _clip((dark_ch - 70.0) / 80.0) * _clip((45.0 - rms) / 30.0 + 0.5)
            scores["haze"] = _clip(1.0 - haze)
        else:
            scores["haze"] = _clip(rms / 12.0) if luma > cfg.ir_dark_luma else 1.0

        # colour cast (day only)
        if colour is not None and profile == "day":
            lab = cv2.cvtColor(colour, cv2.COLOR_BGR2LAB).astype(np.float32)
            a, b = float(lab[:, :, 1].mean() - 128.0), float(lab[:, :, 2].mean() - 128.0)
            cast = float(np.hypot(a, b))
            metrics["cast_ab"] = cast
            scores["colour_cast"] = _clip(1.0 - max(cast - 8.0, 0.0) / 20.0)
        else:
            scores["colour_cast"] = 1.0

        # IR at night (by the clock: the profile selector itself follows the dark frame)
        ir = 1.0
        if clock_night:
            if luma < cfg.ir_dark_luma:
                ir = _clip(luma / cfg.ir_dark_luma) * 0.5
            elif sat is not None and sat > cfg.ir_colour_saturation and luma < 70:
                ir = 0.3  # night, dim and still colour: IR-cut filter stuck / IR off
        scores["ir"] = ir

        # near-lens obstruction: cells whose texture collapsed vs their own baseline, persistently
        cell_lap = np.array([float(cv2.Laplacian(c, cv2.CV_32F).var()) for c in _cells(gray)], np.float32)
        cbase = self._cell_lap.get(profile)
        ind = self._cell_ind.get(profile)
        obstructed: list[int] = []
        if cbase is not None:
            low = (cell_lap < cfg.cell_low_ratio * np.maximum(cbase, 1.0)) & (cbase > 20.0)
            ind = low.astype(np.float32) if ind is None else ind
            ind = (1 - cfg.cell_persist_alpha) * ind + cfg.cell_persist_alpha * low.astype(np.float32)
            self._cell_ind[profile] = ind
            obstructed = [int(i) for i in np.flatnonzero(ind > 0.5)]
        frac = len(obstructed) / float(CELLS_X * CELLS_Y)
        metrics["obstructed_fraction"] = frac
        scores["obstruction"] = _clip(1.0 - frac * 4.0)

        # view shift vs reference
        ref = self._pinned_ref.get(profile)
        if ref is None:
            ref = self._ref.get(profile)
        shift, ncc = 0.0, 1.0
        if ref is not None and ref.shape == gray.shape:
            shift, ncc = _compare(ref, gray)
        metrics["shift_frac"], metrics["ncc"] = shift, ncc
        scores["view"] = _clip(min(1.0 - max(shift - 0.03, 0.0) * 8.0, (ncc - 0.2) / 0.5))

        issues = self._issues(scores)
        report = QualityReport(
            overall=min(scores.values()),
            scores=scores,
            issues=issues,
            metrics=metrics,
            profile=profile,
            obstructed_cells=obstructed,
        )
        self._learn(profile, gray, lap, cell_lap, healthy=not issues)
        return report

    def _issues(self, s: dict[str, float]) -> list[str]:
        c = self.cfg
        out = []
        checks = (
            ("blur", s["sharpness"] < c.blur_threshold),
            ("dirty_lens", s["haze"] < c.haze_threshold),
            ("ir_failure", s["ir"] < 0.5),
            ("obstruction", s["obstruction"] < c.obstruction_threshold),
            ("colour_cast", s["colour_cast"] < c.cast_threshold),
            ("underexposed", s["exposure_low"] < c.exposure_threshold),
            ("overexposed", s["exposure_high"] < c.exposure_threshold),
            ("noisy", s["noise"] < c.noise_threshold),
            ("view_shift", s["view"] < c.view_threshold),
        )
        for name, bad in checks:
            if bad:
                out.append(name)
        # report root causes: a dark / hazy frame also loses texture, that is not a focus problem
        if "blur" in out and ({"underexposed", "ir_failure", "dirty_lens"} & set(out)):
            out.remove("blur")
        return out

    def _learn(self, profile: str, gray: np.ndarray, lap: float, cell_lap: np.ndarray, healthy: bool) -> None:
        seen = self._seen.get(profile, 0)
        if not healthy and seen >= self.cfg.warmup_samples:
            return  # never learn a degraded view as the new normal
        self._seen[profile] = seen + 1
        a = 0.5 if seen < self.cfg.warmup_samples else self.cfg.learn_alpha
        if profile not in self._lap:
            self._lap[profile] = lap
            self._cell_lap[profile] = cell_lap.copy()
            self._ref[profile] = gray.copy()
            return
        self._lap[profile] = (1 - a) * self._lap[profile] + a * lap
        self._cell_lap[profile] = (1 - a) * self._cell_lap[profile] + a * cell_lap
        ref = self._ref.get(profile)
        if ref is not None and ref.shape == gray.shape:
            self._ref[profile] = (1 - a) * ref + a * gray

    # ------------------------------------------------------------------ persistence (WM_STATE_DIR)
    def save(self, path: Path) -> None:
        arrays: dict[str, np.ndarray] = {}
        for prof, v in self._lap.items():
            arrays[f"lap__{prof}"] = np.array([v], np.float32)
            arrays[f"seen__{prof}"] = np.array([self._seen.get(prof, 0)], np.int64)
        for prof, arr in self._cell_lap.items():
            arrays[f"cell__{prof}"] = arr
        for prof, arr in self._ref.items():
            arrays[f"ref__{prof}"] = arr
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp.npz")
        np.savez_compressed(tmp, **arrays)  # type: ignore[arg-type]
        tmp.replace(path)

    def load(self, path: Path) -> bool:
        if not path.is_file():
            return False
        with contextlib.suppress(Exception), np.load(path) as data:
            for key in data.files:
                kind, _, prof = key.partition("__")
                arr = data[key]
                if kind == "lap":
                    self._lap[prof] = float(arr[0])
                elif kind == "seen":
                    self._seen[prof] = int(arr[0])
                elif kind == "cell":
                    self._cell_lap[prof] = arr.astype(np.float32)
                elif kind == "ref":
                    self._ref[prof] = arr.astype(np.float32)
            return True
        return False


def _clip(v: float) -> float:
    return float(min(max(v, 0.0), 1.0))


def _compare(ref: np.ndarray, cur: np.ndarray) -> tuple[float, float]:
    win = cv2.createHanningWindow((ref.shape[1], ref.shape[0]), cv2.CV_32F)
    (dx, dy), _ = cv2.phaseCorrelate(ref.astype(np.float32), cur.astype(np.float32), win)
    shift = float(np.hypot(dx, dy)) / float(ref.shape[1])
    a = ref - ref.mean()
    b = cur - cur.mean()
    denom = float(np.sqrt((a * a).sum() * (b * b).sum()))
    return shift, (float((a * b).sum() / denom) if denom > 1e-6 else 0.0)
