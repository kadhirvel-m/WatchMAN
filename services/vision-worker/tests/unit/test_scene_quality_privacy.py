"""Image-quality health (BL-20), shutter / ROI scene models (BL-07, BL-30, BL-44) and privacy masks
(BL-09)."""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from tests.helpers import ctx, ist, obs, rule, run, z
from vision_worker.domain import Severity
from vision_worker.geometry import ZoneKind
from vision_worker.privacy import PrivacyMasker, blur_head_region, encode_jpeg
from vision_worker.quality import ImageQualityAnalyzer
from vision_worker.scene import RoiChangeModel, ShutterStateModel, zone_bbox

W, H = 640, 360


def scene(seed: int = 1, noise_seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = np.full((H, W, 3), 120, np.uint8)
    for _ in range(40):
        x, y = int(rng.integers(0, W - 60)), int(rng.integers(0, H - 60))
        w, h = int(rng.integers(20, 120)), int(rng.integers(20, 120))
        cv2.rectangle(img, (x, y), (x + w, y + h), [int(c) for c in rng.integers(30, 230, 3)], -1)
    for i in range(0, W, 9):
        cv2.line(img, (i, 0), (i + 40, H), (60, 60, 60), 1)
    noise = np.random.default_rng(1000 + noise_seed).normal(0, 3, img.shape)
    return np.clip(img + noise, 0, 255).astype(np.uint8)


def warmed(n: int = 6) -> ImageQualityAnalyzer:
    qa = ImageQualityAnalyzer()
    for i in range(n):
        rep = qa.analyze(scene(1, i), "day")
        assert rep.issues == [], rep.issues
    return qa


# ------------------------------------------------------------------ quality (BL-20)
def test_quality_healthy_scene_scores_high():
    qa = warmed()
    rep = qa.analyze(scene(1), "day")
    assert rep.issues == [] and rep.overall > 0.5
    d = rep.to_dict()
    assert set(d["scores"]) >= {"sharpness", "haze", "obstruction", "view", "noise"}


@pytest.mark.parametrize(
    ("degrade", "issue", "night"),
    [
        (lambda im: cv2.GaussianBlur(im, (0, 0), 6), "blur", False),
        (lambda im: (im * 0.04).astype(np.uint8), "ir_failure", True),
        (lambda im: np.roll(im, 160, axis=1), "view_shift", False),
        (
            lambda im: np.clip(im.astype(int) + np.array([0, 0, 90]), 0, 255).astype(np.uint8),
            "colour_cast",
            False,
        ),
        (
            lambda im: np.clip(
                im.astype(float) + np.random.default_rng(3).normal(0, 40, im.shape), 0, 255
            ).astype(np.uint8),
            "noisy",
            False,
        ),
    ],
)
def test_quality_degradations_detected(degrade, issue, night):
    qa = warmed()
    if night:  # night baselines are learned separately (V06)
        for i in range(6):
            gray = cv2.cvtColor(scene(1, i), cv2.COLOR_BGR2GRAY)
            qa.analyze(cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR), "night", True)
    rep = qa.analyze(degrade(scene(1)), "night" if night else "day", night)
    assert issue in rep.issues, (issue, rep.issues, rep.scores)


def test_quality_obstruction_persists_and_reports_cells():
    qa = warmed()
    rep = None
    for i in range(10):
        im = scene(1, i)
        cv2.circle(im, (150, 130), 125, (25, 25, 25), -1)  # cobweb / dirt blob near the lens
        rep = qa.analyze(im, "day")
    assert rep is not None and "obstruction" in rep.issues and rep.obstructed_cells


def test_quality_state_save_and_load(tmp_path):
    qa = warmed()
    p = tmp_path / "q" / "cam.npz"
    qa.save(p)
    qb = ImageQualityAnalyzer()
    assert qb.load(p) is True
    assert "view_shift" in qb.analyze(np.roll(scene(1), 160, axis=1), "day").issues
    assert ImageQualityAnalyzer().load(tmp_path / "missing.npz") is False


def test_image_quality_rule_persists_then_alerts_and_clears():
    c = ctx()
    r = rule("platform.health.image_quality", c, thresholds={"persist_s": 60, "clear_s": 60})
    bad = {"quality": {"overall": 0.2, "issues": ["blur"], "scores": {"sharpness": 0.2}}}
    ok = {"quality": {"overall": 0.9, "issues": [], "scores": {"sharpness": 0.9}}}
    out = run(r, c, ist(12), 300, 10.0, lambda t: ([], bad if t < 120 or t > 240 else ok))
    assert len(out) >= 1 and out[0].attributes["issues"] == ["blur"] and out[0].severity is Severity.LOW
    r2 = rule("platform.health.image_quality", c, thresholds={"persist_s": 60})
    ir = {"quality": {"overall": 0.1, "issues": ["ir_failure"], "scores": {"ir": 0.1}}}
    out2 = run(r2, c, ist(2), 120, 10.0, lambda t: ([], ir))
    assert out2 and out2[0].severity is Severity.MEDIUM
    r3 = rule("platform.health.image_quality", c, thresholds={"persist_s": 60})
    assert run(r3, c, ist(12), 50, 10.0, lambda t: ([], bad)) == []  # not persistent yet


# ------------------------------------------------------------------ shutter / ROI change
SH = z("sh", ZoneKind.SHUTTER, ((0.25, 0.1), (0.75, 0.1), (0.75, 0.9), (0.25, 0.9)))


def shutter_img(closed_frac: float, seed: int = 1) -> np.ndarray:
    img = scene(seed)
    x1, y1, x2, y2 = (int(v * s) for v, s in zip(zone_bbox(SH), (W, H, W, H), strict=True))
    cut = y1 + int((y2 - y1) * closed_frac)
    for y in range(y1, cut):
        img[y, x1:x2] = 170 if (y // 4) % 2 == 0 else 95  # horizontal slats
    return img


@pytest.mark.parametrize(("frac", "state"), [(0.0, "open"), (0.5, "partial"), (1.0, "closed")])
def test_shutter_state_heuristic(frac, state):
    m = ShutterStateModel(SH)
    reading = m.classify(shutter_img(frac))
    assert reading.raw_state == state and reading.state == state


def test_shutter_debounce_and_learned_override():
    m = ShutterStateModel(SH, confirm_n=3)
    assert m.classify(shutter_img(1.0)).state == "closed"
    states = [m.classify(shutter_img(0.0)).state for _ in range(3)]
    assert states == ["closed", "closed", "open"]  # flicker-proof
    m2 = ShutterStateModel(SH)
    r = m2.classify(shutter_img(0.0), {"open": 0.1, "closed": 0.85, "partial": 0.05})
    assert r.raw_state == "closed" and r.confidence == pytest.approx(0.85)
    sig = r.as_signal()
    assert set(sig) == {"state", "closed_fraction", "confidence", "raw_state"}


def test_roi_change_learns_reference_and_freezes_when_not_allowed():
    disp = z("d", ZoneKind.DISPLAY, ((0.1, 0.1), (0.4, 0.1), (0.4, 0.5), (0.1, 0.5)))
    m = RoiChangeModel(disp)
    base = scene(1)
    assert all(m.update(base, False) is None for _ in range(3))  # reference after 3 clear frames
    d0 = m.update(base, False)
    assert d0 is not None and d0 < 3
    taken = base.copy()
    cv2.rectangle(taken, (80, 50), (230, 170), (10, 10, 10), -1)  # items gone
    for _ in range(20):
        d = m.update(taken, False, allow_learning=False)
    assert d is not None and d > 18  # frozen reference: the change persists
    assert m.update(taken, True) is not None  # occluded frames never learn either


# ------------------------------------------------------------------ privacy masks (BL-09)
def test_privacy_mask_blacks_out_region_without_touching_input():
    mk = PrivacyMasker([((0.0, 0.0), (0.5, 0.0), (0.5, 1.0), (0.0, 1.0))])
    assert mk.active
    img = scene(1)
    out = mk.apply(img)
    assert out is not img and img[:, :10].any()
    assert not out[:, : W // 2 - 2].any() and out[:, W // 2 + 2 :].any()
    assert mk.covered_fraction((0.0, 0.0, 0.25, 1.0)) == pytest.approx(1.0, abs=0.05)
    assert mk.covered_fraction((0.6, 0.0, 0.9, 1.0)) == pytest.approx(0.0, abs=0.05)
    assert not PrivacyMasker([]).active and PrivacyMasker([]).apply(img) is img


def test_jpeg_encode_and_head_blur():
    crop = scene(2)[:200, :100]
    blurred = blur_head_region(crop, 0.25)
    assert blurred.shape == crop.shape
    head, body = slice(0, 45), slice(60, 200)
    assert np.abs(blurred[head].astype(int) - crop[head].astype(int)).mean() > 2
    assert np.array_equal(blurred[body], crop[body])
    data = encode_jpeg(crop)
    assert data[:2] == b"\xff\xd8"


def test_obs_helper_signals_roundtrip():
    o = obs(ist(12), luma=12.0)
    assert o.signals["luma"] == 12.0
