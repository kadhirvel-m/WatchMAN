"""Rule plug-in framework.

A rule is a small stateful object instantiated per (camera, rule config). It receives one
:class:`FrameObservation` per analysed frame and returns zero or more :class:`Candidate` events.
Suppression (cooldown / rate limit / storm, A05), verification (A01) and publication are applied
downstream by the engine, so rules only express *what* happened.
"""

from __future__ import annotations

import logging
from abc import ABC, abstractmethod
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from vision_worker.domain import Candidate, FrameObservation, Severity, Track
from vision_worker.geometry import Zone, ZoneKind
from vision_worker.schedules import ALWAYS, Profile, Schedule, ScheduleMode

log = logging.getLogger(__name__)


class RuleConfigError(ValueError):
    pass


class RuleConfig(BaseModel):
    """Per-camera rule configuration (``rule_configs`` row)."""

    model_config = ConfigDict(extra="ignore")

    rule_id: str
    enabled: bool = True
    zone_ids: list[str] = Field(default_factory=list)
    schedule_id: str | None = None
    schedule_mode: ScheduleMode | None = None
    severity: Severity | None = None
    cooldown_s: float | None = Field(default=None, ge=0, le=7 * 86400)
    thresholds: dict[str, Any] = Field(default_factory=dict)
    # V06: per-profile overrides, e.g. {"night": {"min_score": 0.7}}
    profile_thresholds: dict[Profile, dict[str, Any]] = Field(default_factory=dict)
    verification: Literal["auto", "always", "never"] = "auto"
    on_verifier_unavailable: Literal["publish", "drop"] | None = None
    version: int = 0


class GateSightings:
    """Recent ANPR entry sightings on one gate camera (for ``unknown_vehicle``).

    Contract v1.1 R9: the entry/exit visit ledger (pairing, time on site, detention) lives in the
    gateway (``vehicles_seen``); vision-worker only emits raw ``logistics.gate.plate_seen`` sightings
    and keeps this bounded, in-memory list so no state is lost on resharding.
    """

    MAX = 1000

    def __init__(self) -> None:
        self.entries: list[tuple[float, str, str]] = []  # (ts, plate, camera_id)

    def record_entry(self, plate: str, ts: float, camera_id: str) -> None:
        self.entries.append((ts, plate, camera_id))
        if len(self.entries) > self.MAX:
            del self.entries[: self.MAX // 2]


@dataclass
class CameraContext:
    tenant_id: str
    site_id: str
    camera_id: str
    name: str = ""
    zones: dict[str, Zone] = field(default_factory=dict)
    schedule: Schedule = ALWAYS  # site business hours
    schedules: dict[str, Schedule] = field(default_factory=dict)
    timezone: str = "Asia/Kolkata"
    lockdown: bool = False  # emergency lockdown: after-hours rules active now
    flags: dict[str, bool] = field(default_factory=dict)
    expected_plates: frozenset[str] | None = None
    gate_sightings: GateSightings = field(default_factory=GateSightings)
    # Explicit site arm state (``wm.cmd.emergency`` action ``arm`` / ``disarm``, BL-04/BL-07).
    armed: bool = False
    # Dock zone id (or zone group) -> active shipment {shipment_ref, lr_number, ...} (BL-24).
    dock_refs: dict[str, dict[str, str]] = field(default_factory=dict)
    # Normalised plate -> expected seal number from the ERP / TMS import (BL-23).
    expected_seals: dict[str, str] = field(default_factory=dict)

    def zones_of(self, *kinds: ZoneKind) -> list[Zone]:
        return [z for z in self.zones.values() if z.kind in kinds]

    def is_armed(self, ts: datetime) -> bool:
        """Armed = explicit arm command, emergency lockdown/panic, or outside business hours."""
        return self.armed or self.lockdown or not self.schedule.is_open(ts)


class Rule(ABC):
    rule_id: ClassVar[str]
    pack: ClassVar[str]
    phase: ClassVar[str] = "v1"
    default_severity: ClassVar[Severity] = Severity.MEDIUM
    default_cooldown_s: ClassVar[float] = 300.0
    default_schedule_mode: ClassVar[ScheduleMode] = ScheduleMode.ALWAYS
    zone_kinds: ClassVar[tuple[ZoneKind, ...]] = ()
    requires_zones: ClassVar[bool] = False
    feature_flag: ClassVar[str | None] = None  # rule only runs when this tenant flag is on
    always_verify: ClassVar[bool | None] = None  # None => severity-based policy
    # Secondary models the pipeline must run on relevant tracks for this rule.
    needs: ClassVar[frozenset[str]] = frozenset()
    # Additional rule ids this rule may emit (e.g. an info "record" next to an alerting id); they
    # must exist in the gateway ``rule_definitions`` catalog too.
    companion_rule_ids: ClassVar[tuple[str, ...]] = ()

    class Params(BaseModel):
        model_config = ConfigDict(extra="forbid")

    def __init__(self, cfg: RuleConfig, ctx: CameraContext) -> None:
        self.cfg = cfg
        try:
            self.params: Any = self.Params(**cfg.thresholds)
            self._profile_params: dict[Profile, Any] = {
                prof: self.Params(**{**cfg.thresholds, **over})
                for prof, over in cfg.profile_thresholds.items()
            }
        except ValidationError as e:
            raise RuleConfigError(f"{self.rule_id}: invalid thresholds: {e}") from e
        missing = [z for z in cfg.zone_ids if z not in ctx.zones]
        if missing:
            raise RuleConfigError(f"{self.rule_id}: unknown zone ids {missing}")
        self.severity = cfg.severity or self.default_severity
        self.cooldown_s = cfg.cooldown_s if cfg.cooldown_s is not None else self.default_cooldown_s
        self.schedule_mode = cfg.schedule_mode or self.default_schedule_mode
        self._was_active = False

    # ------------------------------------------------------------------ helpers for subclasses
    def p(self, obs: FrameObservation) -> Any:
        prof = obs.signals.get("profile")
        if prof is not None:
            try:
                return self._profile_params.get(Profile(prof), self.params)
            except ValueError:
                return self.params
        return self.params

    def zones(self, ctx: CameraContext, *kinds: ZoneKind) -> list[Zone]:
        if self.cfg.zone_ids:
            zs = [ctx.zones[z] for z in self.cfg.zone_ids]
            return [z for z in zs if not kinds or z.kind in kinds]
        return ctx.zones_of(*(kinds or self.zone_kinds)) if (kinds or self.zone_kinds) else []

    def schedule(self, ctx: CameraContext) -> Schedule:
        if self.cfg.schedule_id and self.cfg.schedule_id in ctx.schedules:
            return ctx.schedules[self.cfg.schedule_id]
        return ctx.schedule

    def is_active_flagged(self, ctx: CameraContext) -> bool:
        return not self.feature_flag or ctx.flags.get(self.feature_flag, False)

    def is_active(self, ts: datetime, ctx: CameraContext) -> bool:
        if not self.is_active_flagged(ctx):
            return False
        mode = self.schedule_mode
        if mode is ScheduleMode.ALWAYS:
            return True
        if mode is ScheduleMode.OUTSIDE and ctx.lockdown:
            return True  # emergency lockdown: after-hours rules active now
        is_open = self.schedule(ctx).is_open(ts)
        return is_open if mode is ScheduleMode.DURING else not is_open

    def candidate(
        self,
        obs: FrameObservation,
        *,
        started_at: datetime | float | None = None,
        confidence: float,
        severity: Severity | None = None,
        zone_ids: Iterable[str] = (),
        objects: Iterable[Track] = (),
        attributes: dict[str, Any] | None = None,
        dedupe_key: str = "",
        ended_at: datetime | float | None = None,
        bypass_suppression: bool = False,
    ) -> Candidate:
        def _dt(v: datetime | float | None) -> datetime | None:
            if v is None or isinstance(v, datetime):
                return v
            return datetime.fromtimestamp(v, tz=UTC)

        return Candidate(
            rule_id=self.rule_id,
            pack=self.pack,
            severity=severity or self.severity,
            started_at=_dt(started_at) or obs.ts,
            detected_at=obs.ts,
            ended_at=_dt(ended_at),
            confidence=max(0.0, min(1.0, float(confidence))),
            zone_ids=list(zone_ids),
            objects=list(objects),
            attributes=attributes or {},
            dedupe_key=dedupe_key,
            require_verification=self._verification_override(),
            bypass_suppression=bypass_suppression,
        )

    def capabilities(self) -> frozenset[str]:
        """Camera-level analyzers / secondary models this rule instance needs (default: ``needs``)."""
        return self.needs

    def companion(self, cand: Candidate, rule_id: str) -> Candidate:
        if rule_id not in self.companion_rule_ids:
            raise ValueError(f"{self.rule_id}: undeclared companion rule id {rule_id}")
        cand.rule_id = rule_id
        return cand

    def _verification_override(self) -> bool | None:
        if self.cfg.verification == "always":
            return True
        if self.cfg.verification == "never":
            return False
        return self.always_verify

    # ------------------------------------------------------------------ lifecycle
    def evaluate(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        active = self.is_active(obs.ts, ctx)
        if not active:
            if self._was_active:
                self.on_deactivate(obs, ctx)
            self._was_active = False
            return []
        self._was_active = True
        return self.step(obs, ctx)

    @abstractmethod
    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]: ...

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:  # noqa: B027
        """Reset episode state when the rule's schedule closes (override if needed)."""


# ---------------------------------------------------------------------- registry
RULES: dict[str, type[Rule]] = {}
# Renamed rule ids still accepted in ``rule_configs`` (old id -> current id).
RULE_ALIASES: dict[str, str] = {"logistics.gate.vehicle_movement": "logistics.gate.plate_seen"}


def register(cls: type[Rule]) -> type[Rule]:
    if cls.rule_id in RULES:
        raise RuntimeError(f"duplicate rule id {cls.rule_id}")
    RULES[cls.rule_id] = cls
    return cls


# Dynamic rule families: rule ids starting with a prefix resolve to a factory (custom prompt rules).
RULE_FAMILIES: dict[str, Any] = {}


def resolve_rule(rule_id: str) -> type[Rule] | None:
    cls = RULES.get(rule_id)
    if cls is not None:
        return cls
    for prefix, factory in RULE_FAMILIES.items():
        if rule_id.startswith(prefix):
            return factory(rule_id)  # type: ignore[no-any-return]
    return None


# ---------------------------------------------------------------------- reusable state machines
class Sustained:
    """Condition that must hold for ``min_s`` (tolerating gaps up to ``gap_s``) before firing once.

    ``update`` returns the episode duration when the condition first qualifies, else ``None``.
    The episode re-arms after the condition has been false for more than ``gap_s``.
    """

    __slots__ = ("fired", "gap_s", "last_true", "start")

    def __init__(self, gap_s: float = 0.0) -> None:
        self.gap_s = gap_s
        self.start: float | None = None
        self.last_true: float | None = None
        self.fired = False

    def update(self, t: float, cond: bool, min_s: float) -> float | None:
        if cond:
            if self.start is None or (self.last_true is not None and t - self.last_true > self.gap_s):
                self.start, self.fired = t, False
            self.last_true = t
            dur = t - self.start
            if not self.fired and dur >= min_s:
                self.fired = True
                return dur
            return None
        if self.last_true is not None and t - self.last_true > self.gap_s:
            self.start, self.last_true, self.fired = None, None, False
        return None

    @property
    def active(self) -> bool:
        return self.start is not None

    def duration(self, t: float) -> float:
        return 0.0 if self.start is None else t - self.start

    def reset(self) -> None:
        self.start, self.last_true, self.fired = None, None, False


class KeyedSustained:
    """A :class:`Sustained` per key (e.g. track id); stale keys are garbage-collected."""

    def __init__(self, gap_s: float = 0.0, ttl_s: float = 120.0) -> None:
        self.gap_s = gap_s
        self.ttl_s = ttl_s
        self._m: dict[str, Sustained] = {}

    def update(self, key: str, t: float, cond: bool, min_s: float) -> float | None:
        s = self._m.get(key)
        if s is None:
            if not cond:
                return None
            s = self._m[key] = Sustained(self.gap_s)
        return s.update(t, cond, min_s)

    def get(self, key: str) -> Sustained | None:
        return self._m.get(key)

    def tick(self, t: float, seen: set[str]) -> None:
        for k in list(self._m):
            s = self._m[k]
            if k not in seen:
                s.update(t, False, 0.0)
            if s.last_true is None or t - s.last_true > self.ttl_s:
                del self._m[k]

    def reset(self) -> None:
        self._m.clear()


def anchor_point(track: Track, anchor: str) -> tuple[float, float]:
    return track.foot if anchor == "foot" else track.centre


def in_zone(track: Track, zone: Zone, anchor: str = "foot") -> bool:
    if anchor == "bbox":
        return zone.contains_bbox(track.bbox, 0.3)
    return zone.contains(anchor_point(track, anchor))


def groups(zones: Iterable[Zone]) -> dict[str, list[Zone]]:
    out: dict[str, list[Zone]] = {}
    for z in zones:
        out.setdefault(_group_of(z), []).append(z)
    return out


def _group_of(z: Zone) -> str:
    return z.group or "_default"


def mean_conf(tracks: Iterable[Track]) -> float:
    ts = list(tracks)
    return sum(t.score for t in ts) / len(ts) if ts else 0.0
