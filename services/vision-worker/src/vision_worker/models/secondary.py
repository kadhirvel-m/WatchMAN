"""Secondary (crop-level) models: attribute classifiers, plate OCR, pose.

Each has a Protocol, an ONNX implementation and a deterministic fake. They run on crops of tracks
the active rules care about, throttled per track by the pipeline.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Protocol, runtime_checkable

import cv2
import numpy as np

from vision_worker.domain import BBox, ImageArray
from vision_worker.models.detector import preprocess
from vision_worker.models.onnx_backend import OnnxSession
from vision_worker.models.registry import ModelSpec


def crop(img: ImageArray, b: BBox, pad: float = 0.05) -> ImageArray:
    h, w = img.shape[:2]
    bw, bh = (b[2] - b[0]), (b[3] - b[1])
    x1 = int(max((b[0] - pad * bw) * w, 0))
    y1 = int(max((b[1] - pad * bh) * h, 0))
    x2 = int(min((b[2] + pad * bw) * w, w))
    y2 = int(min((b[3] + pad * bh) * h, h))
    if x2 <= x1 or y2 <= y1:
        return np.zeros((2, 2, 3), dtype=np.uint8)
    return img[y1:y2, x1:x2]


# ------------------------------------------------------------------------------ attributes
@runtime_checkable
class AttributeClassifier(Protocol):
    name: str
    labels: tuple[str, ...]

    def classify(self, crops: Sequence[ImageArray]) -> list[dict[str, float]]: ...


class OnnxAttributeClassifier:
    """Multi-label sigmoid head (helmet/mask/covered_face, hi_vis_vest/hard_hat, phone_in_hand)."""

    def __init__(self, spec: ModelSpec, session: OnnxSession) -> None:
        self.spec = spec
        self.name = spec.name
        self.labels = spec.classes
        self.session = session

    def classify(self, crops: Sequence[ImageArray]) -> list[dict[str, float]]:
        if not crops:
            return []
        if not self.session.dynamic_batch and len(crops) > 1:
            return [self.classify([c])[0] for c in crops]
        x = preprocess(crops, self.spec.input_size, self.spec.input_format)
        (logits,) = self.session.run({self.session.input_name: x})[:1]
        probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -50, 50)))
        return [
            {self.spec.canonical(lbl): float(p[i]) for i, lbl in enumerate(self.labels) if lbl != "none"}
            for p in probs
        ]


class FakeAttributeClassifier:
    def __init__(
        self, name: str, values: dict[str, float] | Callable[[ImageArray], dict[str, float]]
    ) -> None:
        self.name = name
        self._values = values
        self.labels = tuple(values) if isinstance(values, dict) else ()

    def classify(self, crops: Sequence[ImageArray]) -> list[dict[str, float]]:
        if callable(self._values):
            fn = self._values
            return [fn(c) for c in crops]
        return [dict(self._values) for _ in crops]


# ------------------------------------------------------------------------------ plate OCR
@runtime_checkable
class PlateReader(Protocol):
    name: str

    def read(self, crops: Sequence[ImageArray]) -> list[tuple[str, float]]: ...


class OnnxPlateReader:
    """PaddleOCR recognition head (SVTR/CRNN) exported to ONNX; CTC greedy decoding.

    ``spec.classes`` is the character dictionary *without* the CTC blank (index 0 is blank).
    Two-line Indian plates are split horizontally and read as two lines.
    """

    def __init__(self, spec: ModelSpec, session: OnnxSession) -> None:
        self.spec = spec
        self.name = spec.name
        self.session = session
        self.charset = ("", *tuple(spec.classes))

    def _prep(self, img: ImageArray) -> np.ndarray:
        h, w = self.spec.input_size
        ih, iw = img.shape[:2]
        nw = min(w, max(round(h * iw / max(ih, 1)), 1))
        r = cv2.resize(img, (nw, h)).astype(np.float32)
        r = (r / 255.0 - 0.5) / 0.5
        out = np.zeros((3, h, w), dtype=np.float32)
        out[:, :, :nw] = r.transpose(2, 0, 1)
        return out

    def _decode(self, probs: np.ndarray) -> tuple[str, float]:
        idx = probs.argmax(-1)
        conf = probs.max(-1)
        chars, confs, prev = [], [], -1
        for i, c in zip(idx, conf, strict=True):
            if i not in (prev, 0) and i < len(self.charset):
                chars.append(self.charset[i])
                confs.append(float(c))
            prev = i
        return "".join(chars), float(np.mean(confs)) if confs else 0.0

    def read(self, crops: Sequence[ImageArray]) -> list[tuple[str, float]]:
        out = []
        for c in crops:
            ih, iw = c.shape[:2]
            lines = [c] if iw / max(ih, 1) > 2.2 else [c[: ih // 2], c[ih // 2 :]]  # square plates: 2 lines
            x = np.stack([self._prep(ln) for ln in lines])
            (probs,) = self.session.run({self.session.input_name: x})[:1]
            if probs.ndim == 3 and probs.min() < 0:  # logits -> softmax
                e = np.exp(probs - probs.max(-1, keepdims=True))
                probs = e / e.sum(-1, keepdims=True)
            texts = [self._decode(p) for p in probs]
            out.append(("".join(t for t, _ in texts), min(cf for _, cf in texts)))
        return out


class FakePlateReader:
    def __init__(
        self, reads: Sequence[tuple[str, float]] | Callable[[ImageArray], tuple[str, float]]
    ) -> None:
        self.name = "fake-plate"
        self._reads = reads
        self._i = 0

    def read(self, crops: Sequence[ImageArray]) -> list[tuple[str, float]]:
        out = []
        for c in crops:
            if callable(self._reads):
                out.append(self._reads(c))
            else:
                out.append(self._reads[self._i % len(self._reads)])
                self._i += 1
        return out


# ------------------------------------------------------------------------------ pose
Keypoints = list[tuple[float, float, float]]  # (x, y, score) normalised to the full frame


@runtime_checkable
class PoseEstimator(Protocol):
    name: str

    def estimate(self, img: ImageArray, boxes: Sequence[BBox]) -> list[Keypoints]: ...


class OnnxRTMPose:
    """RTMPose (Apache-2.0) top-down SimCC head: outputs simcc_x (B,K,W*r), simcc_y (B,K,H*r)."""

    def __init__(self, spec: ModelSpec, session: OnnxSession, split_ratio: float = 2.0) -> None:
        self.spec = spec
        self.name = spec.name
        self.session = session
        self.ratio = split_ratio

    def estimate(self, img: ImageArray, boxes: Sequence[BBox]) -> list[Keypoints]:
        if not boxes:
            return []
        h, w = img.shape[:2]
        crops = [crop(img, b, pad=0.1) for b in boxes]
        x = preprocess(crops, self.spec.input_size, self.spec.input_format)
        sx, sy = self.session.run({self.session.input_name: x})[:2]
        ih, iw = self.spec.input_size
        out: list[Keypoints] = []
        for i, b in enumerate(boxes):
            bw, bh = b[2] - b[0], b[3] - b[1]
            x1, y1 = max(b[0] - 0.1 * bw, 0), max(b[1] - 0.1 * bh, 0)
            x2, y2 = min(b[2] + 0.1 * bw, 1), min(b[3] + 0.1 * bh, 1)
            kps: Keypoints = []
            for k in range(sx.shape[1]):
                px = sx[i, k].argmax() / self.ratio / iw
                py = sy[i, k].argmax() / self.ratio / ih
                score = float(min(sx[i, k].max(), sy[i, k].max()))
                kps.append((x1 + px * (x2 - x1), y1 + py * (y2 - y1), max(0.0, min(score, 1.0))))
            out.append(kps)
        _ = (h, w)
        return out


class FakePose:
    def __init__(self, fn: Callable[[BBox], Keypoints]) -> None:
        self.name = "fake-pose"
        self._fn = fn

    def estimate(self, img: ImageArray, boxes: Sequence[BBox]) -> list[Keypoints]:
        return [self._fn(b) for b in boxes]
