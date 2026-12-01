"""Object detector abstraction, ONNX implementation (RF-DETR / D-FINE / RT-DETR exports) and a
deterministic fake for CPU-only tests."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Protocol, runtime_checkable

import cv2
import numpy as np

from vision_worker.domain import Detection, ImageArray, clamp_bbox
from vision_worker.models.onnx_backend import OnnxSession
from vision_worker.models.registry import ModelSpec

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


@runtime_checkable
class Detector(Protocol):
    name: str
    version: str

    def detect_batch(self, images: Sequence[ImageArray]) -> list[list[Detection]]:
        """Images are BGR uint8 HxWx3. Returns normalised-xyxy detections per image."""
        ...


def preprocess(images: Sequence[ImageArray], size_hw: tuple[int, int], fmt: str) -> np.ndarray:
    """Resize (no letterbox: DETR heads predict normalised boxes) and normalise to NCHW float32."""
    h, w = size_hw
    batch = np.empty((len(images), 3, h, w), dtype=np.float32)
    for i, src in enumerate(images):
        img = cv2.cvtColor(src, cv2.COLOR_GRAY2BGR) if src.ndim == 2 else src
        r = cv2.resize(img, (w, h), interpolation=cv2.INTER_LINEAR)
        if fmt != "bgr_raw":
            r = cv2.cvtColor(r, cv2.COLOR_BGR2RGB)
        x = r.astype(np.float32)
        if fmt == "rgb_imagenet":
            x = (x / 255.0 - IMAGENET_MEAN) / IMAGENET_STD
        elif fmt == "rgb_unit":
            x = x / 255.0
        batch[i] = x.transpose(2, 0, 1)
    return batch


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return np.asarray(1.0 / (1.0 + np.exp(-np.clip(x, -50, 50))))


class OnnxDetector:
    """Supports two export layouts:

    - ``detr``: outputs ``boxes`` (B,Q,4 normalised cxcywh) and ``logits`` (B,Q,C) — RF-DETR / D-FINE
      raw heads (sigmoid scores).
    - ``rtdetr_post``: deploy exports with an ``orig_target_sizes`` input and outputs
      ``labels`` (B,Q), ``boxes`` (B,Q,4 xyxy pixels), ``scores`` (B,Q).
    """

    def __init__(self, spec: ModelSpec, session: OnnxSession, max_detections: int = 300) -> None:
        if spec.task != "detection":
            raise ValueError(f"{spec.key} is not a detection model")
        self.spec = spec
        self.name = spec.name
        self.version = spec.version
        self.session = session
        self.max_detections = max_detections

    def detect_batch(self, images: Sequence[ImageArray]) -> list[list[Detection]]:
        if not images:
            return []
        if not self.session.dynamic_batch and len(images) > 1:
            return [self.detect_batch([im])[0] for im in images]
        x = preprocess(images, self.spec.input_size, self.spec.input_format)
        if self.spec.output_format == "rtdetr_post":
            h, w = self.spec.input_size
            sizes = np.tile(np.array([[w, h]], dtype=np.int64), (len(images), 1))
            names = [i.name for i in self.session.inputs]
            feeds = {names[0]: x, names[1]: sizes}
            labels, boxes, scores = self.session.run(feeds)
            return [self._post_rtdetr(labels[i], boxes[i], scores[i], (w, h)) for i in range(len(images))]
        outs = self.session.run({self.session.input_name: x})
        boxes, logits = (outs[0], outs[1]) if outs[0].shape[-1] == 4 else (outs[1], outs[0])
        return [self._post_detr(boxes[i], logits[i]) for i in range(len(images))]

    def _cls(self, idx: int) -> str | None:
        if 0 <= idx < len(self.spec.classes):
            name = self.spec.classes[idx]
            return None if name in ("", "__background__", "ignore") else self.spec.canonical(name)
        return None

    def _post_detr(self, boxes: np.ndarray, logits: np.ndarray) -> list[Detection]:
        probs = _sigmoid(logits)
        cls_idx = probs.argmax(-1)
        scores = probs.max(-1)
        keep = np.argsort(-scores)[: self.max_detections]
        out = []
        for q in keep:
            s = float(scores[q])
            if s < self.spec.min_score:
                break
            name = self._cls(int(cls_idx[q]))
            if name is None:
                continue
            cx, cy, bw, bh = (float(v) for v in boxes[q])
            out.append(
                Detection(name, clamp_bbox((cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2)), min(s, 1.0))
            )
        return out

    def _post_rtdetr(
        self, labels: np.ndarray, boxes: np.ndarray, scores: np.ndarray, wh: tuple[int, int]
    ) -> list[Detection]:
        w, h = wh
        out = []
        for q in np.argsort(-scores)[: self.max_detections]:
            s = float(scores[q])
            if s < self.spec.min_score:
                break
            name = self._cls(int(labels[q]))
            if name is None:
                continue
            x1, y1, x2, y2 = (float(v) for v in boxes[q])
            out.append(Detection(name, clamp_bbox((x1 / w, y1 / h, x2 / w, y2 / h)), min(max(s, 0.0), 1.0)))
        return out


# Colour key for the fake detector (BGR centres; hue-robust to JPEG artefacts).
FAKE_COLOURS: dict[str, tuple[tuple[int, int, int], tuple[int, int, int]]] = {
    "person": ((0, 0, 150), (80, 80, 255)),  # red
    "tray": ((0, 150, 0), (80, 255, 80)),  # green
    "truck": ((150, 0, 0), (255, 80, 80)),  # blue
    "fire": ((0, 150, 150), (80, 255, 255)),  # yellow
    "forklift": ((150, 0, 150), (255, 80, 255)),  # magenta
    "carton": ((150, 150, 0), (255, 255, 80)),  # cyan
}


class FakeDetector:
    """Deterministic detector for tests and CPU smoke runs (no weights).

    Mode 1 (default): finds solid colour blobs (see :data:`FAKE_COLOURS`) — lets integration tests
    drive the full pipeline with synthetic JPEG frames.
    Mode 2: ``script`` callable mapping the call index to detections.
    """

    def __init__(
        self,
        script: Callable[[int, ImageArray], list[Detection]] | None = None,
        min_area: float = 0.0004,
        name: str = "fake-detector",
        version: str = "0.0.0",
        fail_with: BaseException | None = None,
    ) -> None:
        self.name = name
        self.version = version
        self._script = script
        self._min_area = min_area
        self.calls = 0
        self.batch_sizes: list[int] = []
        self.fail_with = fail_with

    def detect_batch(self, images: Sequence[ImageArray]) -> list[list[Detection]]:
        self.batch_sizes.append(len(images))
        if self.fail_with is not None:
            raise self.fail_with
        out = []
        for img in images:
            if self._script is not None:
                out.append(self._script(self.calls, img))
            else:
                out.append(self._blobs(img))
            self.calls += 1
        return out

    def _blobs(self, img: ImageArray) -> list[Detection]:
        h, w = img.shape[:2]
        dets = []
        for cls, (lo, hi) in FAKE_COLOURS.items():
            mask = cv2.inRange(img, np.array(lo, np.uint8), np.array(hi, np.uint8))
            n, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
            for i in range(1, n):
                x, y, bw, bh, area = (int(v) for v in stats[i])
                if area / float(w * h) < self._min_area:
                    continue
                fill = area / float(max(bw * bh, 1))
                dets.append(
                    Detection(
                        cls,
                        clamp_bbox((x / w, y / h, (x + bw) / w, (y + bh) / h)),
                        round(min(0.99, 0.5 + fill / 2), 3),
                    )
                )
        return dets
