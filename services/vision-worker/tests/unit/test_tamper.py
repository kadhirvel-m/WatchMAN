"""V05 tamper detection on synthetic images: black, covered, blur, shifted; healthy noise stays OK."""

from __future__ import annotations

import cv2
import numpy as np

from vision_worker.tamper import TamperAnalyzer, TamperStatus


def scene(seed: int = 0, shift: tuple[int, int] = (0, 0), brightness: float = 1.0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = np.full((360, 640, 3), 90, np.uint8)
    for _ in range(40):  # textured scene: shelves, counters
        x, y = rng.integers(0, 600), rng.integers(0, 320)
        w, h = rng.integers(20, 120), rng.integers(10, 80)
        c = tuple(int(v) for v in rng.integers(0, 255, 3))
        cv2.rectangle(img, (int(x), int(y)), (int(x + w), int(y + h)), c, -1)
    if shift != (0, 0):
        m = np.float32([[1, 0, shift[0]], [0, 1, shift[1]]])
        img = cv2.warpAffine(img, m, (640, 360), borderMode=cv2.BORDER_REFLECT)
    return np.clip(img.astype(np.float32) * brightness, 0, 255).astype(np.uint8)


def noisy(img: np.ndarray, seed: int) -> np.ndarray:
    n = np.random.default_rng(seed).normal(0, 4, img.shape)
    return np.clip(img + n, 0, 255).astype(np.uint8)


def warm(a: TamperAnalyzer, n: int = 8) -> None:
    for i in range(n):
        assert a.analyze(noisy(scene(), i)).status is TamperStatus.OK


def test_V05_healthy_scene_with_noise_and_lighting_drift_is_ok():
    a = TamperAnalyzer()
    warm(a)
    for i, b in enumerate((0.9, 0.85, 1.1)):
        assert a.analyze(noisy(scene(brightness=b), 100 + i)).status is TamperStatus.OK


def test_V05_black_frame():
    a = TamperAnalyzer()
    warm(a)
    assert a.analyze(np.zeros((360, 640, 3), np.uint8)).status is TamperStatus.BLACK


def test_V05_covered_uniform_frame():
    a = TamperAnalyzer()
    warm(a)
    cloth = np.full((360, 640, 3), (120, 130, 125), np.uint8)
    assert a.analyze(noisy(cloth, 1)).status is TamperStatus.COVERED


def test_V05_blurred_defocused_or_sprayed():
    a = TamperAnalyzer()
    warm(a)
    blurred = cv2.GaussianBlur(scene(), (0, 0), 9)
    assert a.analyze(blurred).status is TamperStatus.BLURRED


def test_V05_camera_moved_shifted_view():
    a = TamperAnalyzer()
    warm(a)
    assert a.analyze(noisy(scene(shift=(110, 40)), 5)).status is TamperStatus.MOVED
    assert a.analyze(noisy(scene(seed=99), 6)).status is TamperStatus.MOVED  # pointed at another scene


def test_V05_tamper_frames_do_not_poison_reference_and_reset_works():
    a = TamperAnalyzer()
    warm(a)
    for _ in range(20):
        a.analyze(np.zeros((360, 640, 3), np.uint8))
    assert a.analyze(noisy(scene(), 50)).status is TamperStatus.OK
    a.reset_reference()
    assert a.analyze(noisy(scene(seed=99), 51)).status is TamperStatus.OK  # new reference after reset


def test_V06_night_profile_keeps_separate_reference():
    a = TamperAnalyzer()
    warm(a)
    night = cv2.cvtColor(cv2.cvtColor(scene(seed=7), cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)
    assert (
        a.analyze(night, profile="night").status is TamperStatus.OK
    )  # first night frame seeds its reference
    assert a.analyze(noisy(scene(), 77), profile="day").status is TamperStatus.OK
