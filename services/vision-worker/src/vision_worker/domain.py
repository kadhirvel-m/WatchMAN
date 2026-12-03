"""Core value types shared across the pipeline.

Geometry convention: every bbox inside the worker is **normalised xyxy** (0..1, relative to the frame).
The wire format (contracts §1) uses normalised ``[x, y, w, h]``; conversion happens only at the edge
(:func:`xyxy_to_xywh`).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

import numpy as np
import numpy.typing as npt

BBox = tuple[float, float, float, float]  # normalised x1, y1, x2, y2
FloatArray = npt.NDArray[np.float32]
ImageArray = npt.NDArray[np.uint8]


class Severity(StrEnum):
    INFO = "info"
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    CRITICAL = "critical"

    @property
    def rank(self) -> int:
        return _SEVERITY_RANK[self]

    def __ge__(self, other: object) -> bool:
        if not isinstance(other, Severity):
            return NotImplemented
        return self.rank >= other.rank

    def __gt__(self, other: object) -> bool:
        if not isinstance(other, Severity):
            return NotImplemented
        return self.rank > other.rank

    def __le__(self, other: object) -> bool:
        if not isinstance(other, Severity):
            return NotImplemented
        return self.rank <= other.rank

    def __lt__(self, other: object) -> bool:
        if not isinstance(other, Severity):
            return NotImplemented
        return self.rank < other.rank


_SEVERITY_RANK = {
    Severity.INFO: 0,
    Severity.LOW: 1,
    Severity.MEDIUM: 2,
    Severity.HIGH: 3,
    Severity.CRITICAL: 4,
}


class VerificationStatus(StrEnum):
    VERIFIED = "verified"
    REJECTED = "rejected"
    SKIPPED = "skipped"
    PENDING = "pending"
    UNVERIFIED = "unverified"  # R3: every verifier failed


# Canonical detector vocabulary. Model class names are mapped onto these in ml/models.yaml.
PERSON = "person"
VEHICLE_CLASSES = frozenset({"car", "truck", "bus", "motorcycle", "van", "tempo", "auto_rickshaw"})
TRUCK_CLASSES = frozenset({"truck", "tempo", "van", "bus"})
FORKLIFT = "forklift"
TRAY = "tray"
PHONE = "phone"
FIRE = "fire"
SMOKE = "smoke"
PLATE = "license_plate"
CARTON_CLASSES = frozenset({"carton", "bag", "sack", "parcel"})
CIGARETTE = "cigarette"
# Items that can be "left behind" (BL-44): bags, luggage, parcels.
LEFT_OBJECT_CLASSES = frozenset({"bag", "backpack", "handbag", "suitcase", "parcel", "carton", "sack"})
# Two-wheelers and cars that circle / park in front of a shop during a recce (BL-12).
RECCE_VEHICLE_CLASSES = frozenset({"motorcycle", "scooter", "bicycle", "car", "auto_rickshaw"})
# Rules whose candidates are never removed by learned suppression (BL-05 hard rule). Safety first:
# a false-alarm mark on a fire/smoke, panic or man-down event can never silence the next one.
NEVER_SUPPRESS_RULES = frozenset(
    {
        "logistics.safety.fire_smoke",
        "platform.emergency.panic",
        "platform.emergency.lockdown",
        "platform.safety.man_down",
    }
)
NEVER_SUPPRESS_PREFIXES = ("platform.emergency.",)


def never_suppress(rule_id: str) -> bool:
    return rule_id in NEVER_SUPPRESS_RULES or rule_id.startswith(NEVER_SUPPRESS_PREFIXES)


@dataclass(frozen=True, slots=True)
class Detection:
    cls: str
    bbox: BBox
    score: float

    def __post_init__(self) -> None:
        x1, y1, x2, y2 = self.bbox
        if not (x2 >= x1 and y2 >= y1):
            raise ValueError(f"invalid bbox {self.bbox}")
        if not 0.0 <= self.score <= 1.0:
            raise ValueError(f"invalid score {self.score}")


@dataclass(slots=True)
class Track:
    """A tracked object as seen by rules on one frame."""

    track_id: str
    cls: str
    bbox: BBox
    score: float
    age_s: float = 0.0  # seconds since the track was first confirmed
    velocity: tuple[float, float] = (0.0, 0.0)  # normalised units / second (centre)
    attributes: dict[str, Any] = field(default_factory=dict)

    @property
    def centre(self) -> tuple[float, float]:
        x1, y1, x2, y2 = self.bbox
        return ((x1 + x2) / 2.0, (y1 + y2) / 2.0)

    @property
    def foot(self) -> tuple[float, float]:
        """Bottom-centre point: where a person/vehicle touches the ground (used for zone membership)."""
        x1, _, x2, y2 = self.bbox
        return ((x1 + x2) / 2.0, y2)

    @property
    def speed(self) -> float:
        vx, vy = self.velocity
        return float((vx * vx + vy * vy) ** 0.5)

    def attr(self, name: str, default: float = 0.0) -> float:
        v = self.attributes.get(name, default)
        return float(v) if isinstance(v, int | float) else default


@dataclass(slots=True)
class FrameObservation:
    """Everything the rule engine sees for one analysed frame of one camera."""

    tenant_id: str
    site_id: str
    camera_id: str
    ts: datetime  # UTC, receive time at stream-gateway (V07: gateway time is truth)
    tracks: list[Track]
    frame_size: tuple[int, int] = (0, 0)  # (width, height) in pixels
    signals: dict[str, Any] = field(default_factory=dict)  # tamper, day/night, door state, ...
    frame_ref: int | None = None  # index into the camera frame ring (for snapshots / verification)

    @property
    def t(self) -> float:
        return self.ts.timestamp()

    def of(self, *classes: str) -> list[Track]:
        wanted = set(classes)
        return [t for t in self.tracks if t.cls in wanted]

    def of_set(self, classes: frozenset[str]) -> list[Track]:
        return [t for t in self.tracks if t.cls in classes]


@dataclass(slots=True)
class Candidate:
    """A rule firing, before suppression / verification / publication."""

    rule_id: str
    pack: str
    severity: Severity
    started_at: datetime
    detected_at: datetime
    confidence: float
    ended_at: datetime | None = None
    zone_ids: list[str] = field(default_factory=list)
    objects: list[Track] = field(default_factory=list)
    attributes: dict[str, Any] = field(default_factory=dict)
    dedupe_key: str = ""  # sub-key for cooldown (e.g. zone or plate)
    require_verification: bool | None = None  # None -> policy decides by severity
    bypass_suppression: bool = False  # summaries / state-change logs that must never be collapsed
    # Extra evidence (BL-23 gate photo set / seal crop): number of best frames to upload in addition
    # to the main snapshot, and named ROI crops (normalised xyxy) uploaded as separate images.
    extra_snapshots: int = 0
    snapshot_crops: dict[str, BBox] = field(default_factory=dict)
    # Free-form question for the VLM (custom prompt rules / checklist), forwarded in the verify policy.
    verify_question: str | None = None


def utcnow() -> datetime:
    return datetime.now(UTC)


def iso_ms(ts: datetime) -> str:
    """RFC3339 UTC with milliseconds, as mandated by contracts §0."""
    ts = ts.astimezone(UTC)
    return ts.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ts.microsecond // 1000:03d}Z"


def xyxy_to_xywh(b: BBox) -> list[float]:
    x1, y1, x2, y2 = (min(max(v, 0.0), 1.0) for v in b)
    return [round(x1, 5), round(y1, 5), round(max(x2 - x1, 0.0), 5), round(max(y2 - y1, 0.0), 5)]


def clamp_bbox(b: BBox) -> BBox:
    x1, y1, x2, y2 = (min(max(float(v), 0.0), 1.0) for v in b)
    return (min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2))
