"""Privacy-safe footfall heat-map accumulation (BL-19) with entry/exit lines and a conversion proxy.

Per camera, per tenant-local hour, person foot points are binned into a ``grid_w x grid_h`` grid as
*dwell seconds* (fps independent: each track contributes the time since it was last seen, capped)
and *visits* (distinct tracks per cell). Only aggregate counts leave the worker: no track ids, no
coordinates finer than a cell, and cells seen by fewer than ``min_visits_per_cell`` distinct tracks
are dropped (k-anonymity style). Staff (consented staff id, or standing in a staff zone) are
excluded by default.

The same bucket carries ``entries`` / ``exits`` (LINE zones, same semantics as
``jewellery.sales.footfall``) and ``counter_visits`` (distinct non-staff tracks that dwelt at least
``counter_min_dwell_s`` in a CUSTOMER zone). The gateway sums door cameras' entries and counter
cameras' counter visits per site to show the conversion proxy (counter visits / entries) and joins
ERP bills for real conversion.

Published on ``wm.event.heatmap.<tenant_id>`` (schema ``analytics.heatmap.json``), idempotent on
``(camera_id, hour_start)``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from vision_worker.domain import PERSON, Track, iso_ms
from vision_worker.geometry import Zone, ZoneKind, crossing_direction
from vision_worker.schedules import tz


class HeatmapConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    enabled: bool = False
    grid_w: int = Field(default=32, ge=4, le=128)
    grid_h: int = Field(default=18, ge=4, le=128)
    min_visits_per_cell: int = Field(default=2, ge=1, le=100)
    exclude_staff: bool = True
    max_dt_s: float = Field(default=2.0, gt=0, le=30)
    counter_min_dwell_s: float = Field(default=20.0, ge=0)


@dataclass
class _Bucket:
    hour_local: datetime
    dwell: dict[int, float] = field(default_factory=dict)
    visitors: dict[int, set[str]] = field(default_factory=dict)
    people: set[str] = field(default_factory=set)
    entries: int = 0
    exits: int = 0
    counter_dwell: dict[str, float] = field(default_factory=dict)


class HeatmapAccumulator:
    def __init__(self, cfg: HeatmapConfig, timezone: str = "Asia/Kolkata") -> None:
        self.cfg = cfg
        self.timezone = timezone
        self._bucket: _Bucket | None = None
        self._last_seen: dict[str, float] = {}
        self._prev_foot: dict[str, tuple[float, float]] = {}

    def _hour(self, ts: datetime) -> datetime:
        return ts.astimezone(tz(self.timezone)).replace(minute=0, second=0, microsecond=0)

    def observe(self, tracks: list[Track], ts: datetime, zones: list[Zone]) -> list[dict[str, Any]]:
        """Feed one analysed frame; returns closed hourly buckets (usually empty)."""
        out: list[dict[str, Any]] = []
        hour = self._hour(ts)
        if self._bucket is None:
            self._bucket = _Bucket(hour)
        elif hour != self._bucket.hour_local:
            closed = self._close()
            if closed is not None:
                out.append(closed)
            self._bucket = _Bucket(hour)
        b = self._bucket
        t = ts.timestamp()
        staff_z = [z for z in zones if z.kind is ZoneKind.STAFF]
        lines = [z for z in zones if z.kind is ZoneKind.LINE]
        customer = [z for z in zones if z.kind is ZoneKind.CUSTOMER]
        cfg = self.cfg
        live: set[str] = set()
        for tr in tracks:
            if tr.cls != PERSON:
                continue
            live.add(tr.track_id)
            prev = self._prev_foot.get(tr.track_id)
            self._prev_foot[tr.track_id] = tr.foot
            if prev is not None:
                for ln in lines:
                    d = crossing_direction(prev, tr.foot, ln)
                    if d > 0:
                        b.entries += 1
                    elif d < 0:
                        b.exits += 1
            if cfg.exclude_staff and (
                tr.attributes.get("staff_id") or any(z.contains(tr.foot) for z in staff_z)
            ):
                continue
            last = self._last_seen.get(tr.track_id)
            dt = 0.0 if last is None else min(max(t - last, 0.0), cfg.max_dt_s)
            self._last_seen[tr.track_id] = t
            x, y = tr.foot
            cx = min(max(int(x * cfg.grid_w), 0), cfg.grid_w - 1)
            cy = min(max(int(y * cfg.grid_h), 0), cfg.grid_h - 1)
            idx = cy * cfg.grid_w + cx
            b.dwell[idx] = b.dwell.get(idx, 0.0) + dt
            b.visitors.setdefault(idx, set()).add(tr.track_id)
            b.people.add(tr.track_id)
            if any(z.contains(tr.foot) for z in customer):
                b.counter_dwell[tr.track_id] = b.counter_dwell.get(tr.track_id, 0.0) + dt
        if len(self._last_seen) > 2000:
            self._last_seen = {k: v for k, v in self._last_seen.items() if k in live}
            self._prev_foot = {k: v for k, v in self._prev_foot.items() if k in live}
        return out

    def flush(self) -> dict[str, Any] | None:
        """Close the current (partial) bucket, e.g. on shutdown or camera release."""
        closed = self._close(partial=True)
        self._bucket = None
        return closed

    def _close(self, partial: bool = False) -> dict[str, Any] | None:
        b = self._bucket
        if b is None:
            return None
        k = self.cfg.min_visits_per_cell
        cells = []
        suppressed = 0
        for idx in sorted(b.dwell):
            visits = len(b.visitors.get(idx, ()))
            if visits < k:
                suppressed += 1
                continue
            cells.append([idx, round(b.dwell[idx], 1), visits])
        counter_visits = sum(1 for v in b.counter_dwell.values() if v >= self.cfg.counter_min_dwell_s)
        if not cells and not b.entries and not b.exits and not counter_visits and not b.people:
            return None
        start = b.hour_local.astimezone(UTC)
        return {
            "hour_start": iso_ms(start),
            "hour_end": iso_ms(start + timedelta(hours=1)),
            "hour_start_local": b.hour_local.isoformat(),
            "grid_w": self.cfg.grid_w,
            "grid_h": self.cfg.grid_h,
            "cells": cells,
            "suppressed_cells": suppressed,
            "total_dwell_s": round(sum(c[1] for c in cells), 1),
            "people": len(b.people),
            "entries": b.entries,
            "exits": b.exits,
            "counter_visits": counter_visits,
            "partial": partial,
        }
