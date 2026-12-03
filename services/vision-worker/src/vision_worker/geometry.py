"""Zone geometry on normalised coordinates (0..1)."""

from __future__ import annotations

import math
from collections.abc import Sequence
from enum import StrEnum

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from vision_worker.domain import BBox

Point = tuple[float, float]


class ZoneKind(StrEnum):
    GENERIC = "generic"
    DOOR = "door"  # entrance area (covered-face / footfall)
    COUNTER = "counter"  # counter top (trays live here)
    STAFF = "staff"  # behind the counter
    CUSTOMER = "customer"  # in front of the counter
    SAFE = "safe"  # safe / locker room
    SAFE_DOOR = "safe_door"  # ROI whose appearance encodes door open/closed
    RESTRICTED = "restricted"
    WORKSHOP = "workshop"
    DOCK = "dock"
    DOCK_ACTIVITY = "dock_activity"
    GATE = "gate"
    PPE = "ppe"
    LINE = "line"  # tripwire: 2 points + direction
    # --- backlog additions (contracts/additions/vision-worker.md §5) ---
    SHUTTER = "shutter"  # ROI covering a rolling shutter (open / closed / partial), BL-07
    DOCK_DOOR = "dock_door"  # ROI covering a dock shutter / door, BL-30
    QUEUE = "queue"  # queue area (trucks at the gate, billing queue), BL-26
    GUARD = "guard"  # watchman post, BL-22
    CHECKPOINT = "checkpoint"  # patrol checkpoint, BL-22
    SEAL = "seal"  # close-up ROI of the container / truck seal, BL-23
    DISPLAY = "display"  # display / showcase area watched for removed items, BL-44
    OUTSIDE = "outside"  # pavement outside the shop / shutter front (loitering, recce), BL-12
    PRIVACY_MASK = "privacy_mask"  # blacked out before any analysis (DPDP, BL-09)


# DB ``zones.kind`` spellings (supabase/migrations video_config) -> worker kinds.
DB_ZONE_KIND_ALIASES: dict[str, str] = {
    "entrance": "door",
    "door_line": "line",
    "gate_line": "line",
    "dock_door_line": "line",
    "counter_staff": "staff",
    "staff_area": "staff",
    "counter_customer": "customer",
    "counter_surface": "counter",
    "gate_lane": "gate",
    "yard": "generic",
    "parking": "generic",
    "walkway": "generic",
    "perimeter": "outside",
    "custom": "generic",
}


class Zone(BaseModel):
    """Zone as stored in the ``zones`` table (polygon jsonb, normalised)."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    id: str
    name: str = ""
    kind: ZoneKind = ZoneKind.GENERIC
    # Zones that describe the same physical counter / dock share a group (e.g. "counter-3").
    group: str | None = None
    polygon: tuple[tuple[float, float], ...] = Field(min_length=2)
    # For LINE zones: which side counts as "in". +1 => crossing from the left of (p0->p1) to the right
    # is "in"; -1 => the reverse.
    in_direction: int = 1

    @field_validator("kind", mode="before")
    @classmethod
    def _kind_alias(cls, v: object) -> object:
        if isinstance(v, str):
            return DB_ZONE_KIND_ALIASES.get(v, v)
        return v

    @field_validator("polygon", mode="before")
    @classmethod
    def _coerce(cls, v: object) -> object:
        if isinstance(v, dict) and "points" in v:  # tolerate {"points": [...]} jsonb shape
            v = v["points"]
        if isinstance(v, list | tuple):
            out = []
            for p in v:
                if isinstance(p, dict):
                    out.append((float(p["x"]), float(p["y"])))
                else:
                    out.append((float(p[0]), float(p[1])))
            return tuple(out)
        return v

    @model_validator(mode="after")
    def _check(self) -> Zone:
        for x, y in self.polygon:
            if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0) or math.isnan(x) or math.isnan(y):
                raise ValueError(f"zone {self.id}: point ({x},{y}) outside normalised range")
        if self.kind is ZoneKind.LINE:
            if len(self.polygon) != 2:
                raise ValueError(f"zone {self.id}: line zones need exactly 2 points")
        elif len(self.polygon) < 3:
            raise ValueError(f"zone {self.id}: polygon needs >= 3 points")
        elif polygon_area(self.polygon) < 1e-6:
            raise ValueError(f"zone {self.id}: degenerate polygon")
        if self.in_direction not in (1, -1):
            raise ValueError("in_direction must be +1 or -1")
        return self

    def contains(self, p: Point) -> bool:
        return point_in_polygon(p, self.polygon)

    def contains_bbox(self, b: BBox, min_fraction: float = 0.3) -> bool:
        return bbox_fraction_in_polygon(b, self.polygon) >= min_fraction


def polygon_area(poly: Sequence[Point]) -> float:
    s = 0.0
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return abs(s) / 2.0


def point_in_polygon(p: Point, poly: Sequence[Point]) -> bool:
    """Ray casting; points exactly on an edge count as inside."""
    x, y = p
    n = len(poly)
    inside = False
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if _on_segment(p, (xi, yi), (xj, yj)):
            return True
        if (yi > y) != (yj > y):
            x_cross = (xj - xi) * (y - yi) / (yj - yi) + xi
            if x < x_cross:
                inside = not inside
        j = i
    return inside


def _on_segment(p: Point, a: Point, b: Point, eps: float = 1e-9) -> bool:
    cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    if abs(cross) > eps:
        return False
    return min(a[0], b[0]) - eps <= p[0] <= max(a[0], b[0]) + eps and (
        min(a[1], b[1]) - eps <= p[1] <= max(a[1], b[1]) + eps
    )


_GRID = 6


def bbox_fraction_in_polygon(b: BBox, poly: Sequence[Point]) -> float:
    """Approximate fraction of the bbox area inside the polygon via a 6x6 sample grid."""
    x1, y1, x2, y2 = b
    if x2 <= x1 or y2 <= y1:
        return 1.0 if point_in_polygon((x1, y1), poly) else 0.0
    hits = 0
    for i in range(_GRID):
        for j in range(_GRID):
            px = x1 + (i + 0.5) * (x2 - x1) / _GRID
            py = y1 + (j + 0.5) * (y2 - y1) / _GRID
            if point_in_polygon((px, py), poly):
                hits += 1
    return hits / (_GRID * _GRID)


def side_of_line(p: Point, a: Point, b: Point) -> float:
    """>0 left of a->b (in image coords, y down), <0 right, 0 on the line."""
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])


def segments_intersect(p1: Point, p2: Point, a: Point, b: Point) -> bool:
    """Movement p1->p2 crosses segment a-b. p1 must be strictly on one side; p2 may land exactly on
    the line (so a track stepping *onto* the line is counted once, and the next step off it is not)."""
    d1 = side_of_line(p1, a, b)
    d2 = side_of_line(p2, a, b)
    if d1 == 0 or d1 * d2 > 0:
        return False
    d3 = side_of_line(a, p1, p2)
    d4 = side_of_line(b, p1, p2)
    return d3 * d4 <= 0


def crossing_direction(prev: Point, cur: Point, line: Zone) -> int:
    """+1 if the movement prev->cur crosses the line in its "in" direction, -1 for "out", 0 otherwise."""
    a, b = line.polygon[0], line.polygon[1]
    if not segments_intersect(prev, cur, a, b):
        return 0
    before = side_of_line(prev, a, b)
    # Left -> right (before > 0) is the canonical positive direction.
    raw = 1 if before > 0 else -1
    return raw * line.in_direction


def iou(a: BBox, b: BBox) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    iw, ih = max(ix2 - ix1, 0.0), max(iy2 - iy1, 0.0)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def iou_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Vectorised IoU between (N,4) and (M,4) xyxy arrays."""
    if a.size == 0 or b.size == 0:
        return np.zeros((a.shape[0], b.shape[0]), dtype=np.float32)
    ix1 = np.maximum(a[:, None, 0], b[None, :, 0])
    iy1 = np.maximum(a[:, None, 1], b[None, :, 1])
    ix2 = np.minimum(a[:, None, 2], b[None, :, 2])
    iy2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(ix2 - ix1, 0, None) * np.clip(iy2 - iy1, 0, None)
    area_a = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1])
    area_b = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    union = area_a[:, None] + area_b[None, :] - inter
    out = np.where(union > 0, inter / np.maximum(union, 1e-12), 0.0)
    return out.astype(np.float32)


def contains_point(b: BBox, p: Point, margin: float = 0.0) -> bool:
    return b[0] - margin <= p[0] <= b[2] + margin and b[1] - margin <= p[1] <= b[3] + margin


def ground_distance(a: BBox, b: BBox) -> float:
    """Distance between foot points expressed in 'person heights' of the smaller object.

    A crude monocular metric that is scale-invariant along the depth axis: 1.0 ~ 1.7 m for people.
    """
    fa = ((a[0] + a[2]) / 2.0, a[3])
    fb = ((b[0] + b[2]) / 2.0, b[3])
    d = math.dist(fa, fb)
    ref = max(min(a[3] - a[1], b[3] - b[1]), 1e-3)
    return d / ref
