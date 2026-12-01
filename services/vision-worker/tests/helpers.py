"""Shared builders for synthetic tracked-object sequences."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from vision_worker.domain import FrameObservation, Track
from vision_worker.geometry import Zone, ZoneKind
from vision_worker.rules.base import RULES, CameraContext, Rule, RuleConfig
from vision_worker.schedules import Schedule, TimeWindow

TENANT = "11111111-1111-4111-8111-111111111111"
OTHER_TENANT = "22222222-2222-4222-8222-222222222222"
SITE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
CAM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
SHOP = Schedule(id="shop", windows=(TimeWindow(start="10:00", end="21:00"),))  # type: ignore[arg-type]
FULL = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))


def ist(h: int, m: int = 0, s: int = 0, day: int = 1) -> datetime:
    """UTC instant for a wall-clock time in Asia/Kolkata on 2026-12-<day>."""
    return datetime(2026, 12, day, h, m, s, tzinfo=UTC) - timedelta(hours=5, minutes=30)


def z(zid: str, kind: ZoneKind, poly: Any = FULL, group: str | None = None, **kw: Any) -> Zone:
    return Zone(id=zid, name=zid, kind=kind, polygon=poly, group=group, **kw)


def ctx(*zones: Zone, schedule: Schedule = SHOP, **kw: Any) -> CameraContext:
    return CameraContext(
        tenant_id=TENANT, site_id=SITE, camera_id=CAM, zones={x.id: x for x in zones}, schedule=schedule, **kw
    )


def rule(rule_id: str, c: CameraContext, **cfg: Any) -> Rule:
    return RULES[rule_id](RuleConfig(rule_id=rule_id, **cfg), c)


def tr(
    tid: str, cls: str, bbox: tuple[float, float, float, float], score: float = 0.9, **attrs: Any
) -> Track:
    vel = attrs.pop("velocity", (0.0, 0.0))
    return Track(track_id=tid, cls=cls, bbox=bbox, score=score, velocity=vel, attributes=dict(attrs))


def obs(ts: datetime, *tracks: Track, **signals: Any) -> FrameObservation:
    return FrameObservation(
        tenant_id=TENANT, site_id=SITE, camera_id=CAM, ts=ts, tracks=list(tracks), signals=dict(signals)
    )


def run(r: Rule, c: CameraContext, start: datetime, seconds: float, step: float, frame_fn: Any) -> list[Any]:
    """Drive a rule: ``frame_fn(t_offset) -> list[Track]`` (or (tracks, signals))."""
    out = []
    n = int(seconds / step)
    for i in range(n + 1):
        t = i * step
        res = frame_fn(t)
        tracks, sig = res if isinstance(res, tuple) else (res, {})
        for cand in r.evaluate(obs(start + timedelta(seconds=t), *tracks, **sig), c):
            cand.attributes.setdefault("_t", t)
            out.append(cand)
    return out
