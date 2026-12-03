"""Evidence-escrow keyframe trail hook (BL-01).

While a site is *armed* (outside business hours, emergency lockdown/panic, or an explicit ``arm``
command), vision-worker selects one keyframe per camera per ``interval_s`` (default 10 s) for
off-site copy. The selection prefers the most informative frame of the window (people > vehicles >
motion), so the trail shows the intruder rather than an empty room. Critical events also select
their frame immediately (``reason = "critical_event"``).

vision-worker only *selects*: it publishes ``wm.cmd.escrow.keyframe.<tenant_id>.<camera_id>``
(schema ``cmd.escrow.keyframe.json``) with the gateway frame timestamp and the sha256 of the
(privacy-masked) JPEG it analysed. stream-gateway owns the copy: it takes that frame from its own
buffer, applies the camera's privacy masks, writes it write-once to the ``evidence`` bucket on the
72 h rolling trail and records the sha256 (contracts/additions/vision-worker.md §3.6).
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from vision_worker.domain import PERSON, VEHICLE_CLASSES, Track


class EscrowConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    enabled: bool = True  # still only active while armed; per-camera opt-out (bandwidth budget)
    interval_s: float = Field(default=10.0, ge=2.0, le=600.0)


@dataclass
class _Best:
    ts: float
    score: float
    persons: int
    vehicles: int
    sha256: str


class KeyframeSelector:
    def __init__(self, cfg: EscrowConfig) -> None:
        self.cfg = cfg
        self._win_start: float | None = None
        self._best: _Best | None = None

    @staticmethod
    def score(tracks: list[Track], motion: float = 0.0) -> tuple[float, int, int]:
        persons = sum(1 for t in tracks if t.cls == PERSON)
        vehicles = sum(1 for t in tracks if t.cls in VEHICLE_CLASSES)
        return 1.0 + 3.0 * persons + 1.5 * vehicles + min(max(motion, 0.0), 1.0), persons, vehicles

    def offer(self, ts: float, jpeg: bytes, tracks: list[Track], armed: bool) -> dict[str, Any] | None:
        """Offer an analysed frame; returns the selection of the window that just closed, if any."""
        if not self.cfg.enabled or not armed:
            self._win_start, self._best = None, None
            return None
        out = None
        if self._win_start is None:
            self._win_start = ts
        elif ts - self._win_start >= self.cfg.interval_s:
            out = self._selection("armed_interval", self._win_start, ts)
            self._win_start, self._best = ts, None
        sc, persons, vehicles = self.score(tracks)
        if self._best is None or sc > self._best.score:
            self._best = _Best(ts, sc, persons, vehicles, hashlib.sha256(jpeg).hexdigest())
        return out

    def _selection(self, reason: str, start: float, end: float) -> dict[str, Any] | None:
        b = self._best
        if b is None:
            return None
        return {
            "reason": reason,
            "frame_ts": b.ts,
            "window_start": start,
            "window_end": end,
            "score": round(b.score, 2),
            "persons": b.persons,
            "vehicles": b.vehicles,
            "sha256": b.sha256,
        }

    @staticmethod
    def immediate(ts: float, jpeg: bytes, tracks: list[Track], reason: str) -> dict[str, Any]:
        sc, persons, vehicles = KeyframeSelector.score(tracks)
        return {
            "reason": reason,
            "frame_ts": ts,
            "window_start": ts,
            "window_end": ts,
            "score": round(sc, 2),
            "persons": persons,
            "vehicles": vehicles,
            "sha256": hashlib.sha256(jpeg).hexdigest(),
        }
