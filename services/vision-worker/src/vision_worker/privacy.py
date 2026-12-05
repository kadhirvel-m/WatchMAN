"""DPDP privacy masks (BL-09): polygons blacked out *before* any analysis.

Zones of kind ``privacy_mask`` (a neighbour's window, a washroom door, a changing area) are filled
with black on the decoded frame before tamper / quality / detection / appearance run, and the JPEG
kept in the evidence ring (snapshots, VLM verification frames) is re-encoded from the masked frame,
so no masked pixel ever leaves vision-worker. stream-gateway applies the same polygons to clips and
live view (contracts/additions/vision-worker.md §5.3).

Also hosts :func:`blur_head_region`, used by appearance search thumbnails (BL-15: no face identity).
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence

import cv2
import numpy as np

from vision_worker.domain import BBox, ImageArray

Polygon = Sequence[tuple[float, float]]


class PrivacyMasker:
    """Pre-rasterised mask per frame size (cameras rarely change resolution)."""

    def __init__(self, polygons: Iterable[Polygon]) -> None:
        self.polygons = [tuple((float(x), float(y)) for x, y in p) for p in polygons if len(p) >= 3]
        self._cache: dict[tuple[int, int], np.ndarray] = {}

    @property
    def active(self) -> bool:
        return bool(self.polygons)

    def mask_for(self, h: int, w: int) -> np.ndarray:
        """uint8 HxW, 255 where pixels must be hidden."""
        key = (h, w)
        m = self._cache.get(key)
        if m is None:
            m = np.zeros((h, w), np.uint8)
            for poly in self.polygons:
                pts = np.array([[round(x * (w - 1)), round(y * (h - 1))] for x, y in poly], np.int32)
                cv2.fillPoly(m, [pts], 255)
            if len(self._cache) > 8:
                self._cache.clear()
            self._cache[key] = m
        return m

    def apply(self, img: ImageArray) -> ImageArray:
        """Returns a masked copy (the input is never modified in place)."""
        if not self.polygons:
            return img
        m = self.mask_for(img.shape[0], img.shape[1])
        out = img.copy()
        out[m > 0] = 0
        return out

    def covered_fraction(self, b: BBox) -> float:
        """Fraction of a normalised bbox hidden by masks (detections fully inside a mask are noise)."""
        if not self.polygons:
            return 0.0
        m = self.mask_for(100, 100)
        x1, y1, x2, y2 = (round(v * 99) for v in b)
        sub = m[y1 : max(y2, y1 + 1), x1 : max(x2, x1 + 1)]
        return float((sub > 0).mean()) if sub.size else 0.0


def encode_jpeg(img: ImageArray, quality: int = 85) -> bytes:
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise ValueError("jpeg encode failed")
    return bytes(buf.tobytes())


def blur_head_region(crop_img: ImageArray, head_fraction: float = 0.22) -> ImageArray:
    """Pixelate the top ``head_fraction`` of a person crop so thumbnails carry no usable face."""
    out = crop_img.copy()
    h = out.shape[0]
    hh = max(int(h * head_fraction), 1)
    head = out[:hh]
    if head.size == 0:
        return out
    small = cv2.resize(head, (max(head.shape[1] // 12, 1), max(hh // 12, 1)), interpolation=cv2.INTER_AREA)
    out[:hh] = cv2.resize(small, (head.shape[1], hh), interpolation=cv2.INTER_NEAREST)
    return out
