"""Custom rules by plain-language prompt (BL-11): runtime for the compiled rule spec produced by
ai-brain.

ai-brain compiles "alert me if anyone sits on the gold counter" into a ``CustomRuleSpec`` (classes +
condition + duration + optional attribute filters + optional VLM question). The gateway stores it
as a ``rule_configs`` row whose ``rule_id`` is ``custom.prompt.<key>`` and whose
``thresholds = {"spec": {...}}``; zones, schedule, severity and cooldown use the ordinary
``rule_configs`` columns. Every ``custom.`` rule id resolves to a :class:`CustomRule` subclass.

ai-brain's ``POST /v1/rules/compile`` reply (``rule`` object: ``trigger`` / ``vlm_question{en,ta}``,
contracts/additions/schemas/ai-brain/rules.compile.response.json) is accepted as-is in
``thresholds.spec`` too and converted by :meth:`CustomRuleSpec.from_compiled`.

VLM: when the spec has a ``vlm`` block the candidate always goes to ai-brain ``/v1/verify`` with
``rule_source = "prompt"`` and the question in ``vlm_question`` (detector-gated keyframes only). The
per-tenant daily cost cap and the per-camera rate (<= 1 VLM call per ``min_interval_s``) are
enforced by :class:`VlmBudget` before the call (ai-brain enforces its own prompt-rule cap as well);
when exhausted a high/critical candidate is published ``unverified`` (A01) and a lower one is
dropped (``wm_vw_vlm_budget_denied_total``).

Shadow mode: prompt rules start in shadow for 48 h (``shadow_until``): events carry
``attributes.shadow_mode = true`` and the gateway records them without notifying (flags.shadow_mode),
so precision can be measured from feedback before go-live.
"""

from __future__ import annotations

import re
import threading
from datetime import date, datetime
from functools import lru_cache
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from vision_worker.domain import Candidate, FrameObservation, Severity, Track, iso_ms
from vision_worker.geometry import Zone, ZoneKind, crossing_direction
from vision_worker.rules.base import (
    RULE_FAMILIES,
    CameraContext,
    KeyedSustained,
    Rule,
    Sustained,
    in_zone,
    mean_conf,
)
from vision_worker.schedules import tz

CUSTOM_PREFIX = "custom."
CUSTOM_ID_RE = re.compile(r"^custom\.[a-z0-9_]+\.[a-z0-9_]{1,48}$")

Condition = Literal[
    "present",  # >= min_count matching objects for duration_s
    "absent",  # no matching object for duration_s
    "count_at_most",  # <= max_count matching objects for duration_s
    "dwell",  # one object stays in the zone for duration_s
    "stationary",  # one object stays still (speed <= max_speed) for duration_s
    "enter",  # an object enters the zone
    "cross_line",  # an object crosses a LINE zone (direction any/in/out)
]


class AttrFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")
    gte: float | None = None
    lte: float | None = None

    def ok(self, v: float) -> bool:
        return (self.gte is None or v >= self.gte) and (self.lte is None or v <= self.lte)


class VlmCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")
    question: str = Field(min_length=3, max_length=500)
    confirm_answer: Literal["yes", "no"] = "yes"
    min_interval_s: float = Field(default=10.0, ge=10.0, le=3600.0)
    daily_cost_cap_paise: int | None = Field(default=None, ge=0)


class CustomRuleSpec(BaseModel):
    """Compiled custom rule (schema ``custom.rule.spec.json``)."""

    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    name: str = Field(min_length=1, max_length=120)
    prompt: str | None = Field(default=None, max_length=1000)
    language: str | None = Field(default=None, max_length=8)
    classes: list[str] = Field(min_length=1, max_length=8)
    condition: Condition = "present"
    min_count: int = Field(default=1, ge=1, le=100)
    max_count: int | None = Field(default=None, ge=0, le=100)
    duration_s: float = Field(default=0.0, ge=0, le=86400)
    anchor: Literal["foot", "centre", "bbox"] = "foot"
    direction: Literal["any", "in", "out"] = "any"
    max_speed: float = Field(default=0.005, ge=0)
    min_score: float = Field(default=0.4, ge=0, le=1)
    attribute_filters: dict[str, AttrFilter] = Field(default_factory=dict)
    severity: Severity = Severity.MEDIUM
    vlm: VlmCheck | None = None
    shadow_until: datetime | None = None
    compiled_by: str | None = None  # e.g. "ai-brain/gemini-2.5-flash"

    zone_kind: ZoneKind | None = None  # used when the rule config names no zone_ids

    @model_validator(mode="before")
    @classmethod
    def _compiled(cls, data: Any) -> Any:
        if isinstance(data, dict) and "trigger" in data:
            return cls.compiled_to_spec(data)
        return data

    @staticmethod
    def compiled_to_spec(rule: dict[str, Any]) -> dict[str, Any]:
        """ai-brain ``rules.compile`` ``rule`` object -> spec fields (see module docstring)."""
        trig = rule["trigger"]
        classes: list[str] = []
        filters: dict[str, dict[str, float]] = {}
        for c in trig.get("classes") or []:
            mapped = _COMPILED_CLASSES.get(c)
            if mapped is None:
                raise ValueError(f"unsupported compiled class {c!r}")
            if c == "helmet":
                filters["helmet"] = {"gte": 0.5}
            classes.extend(x for x in mapped if x not in classes)
        cond = {"presence": "present", "count_gte": "present", "dwell": "dwell", "absence": "absent"}
        condition = cond.get(trig.get("condition") or trig.get("detector") or "presence")
        if condition is None:
            raise ValueError(f"unsupported compiled condition {trig.get('condition')!r}")
        name = rule.get("name")
        q = rule.get("vlm_question")
        out: dict[str, Any] = {
            "name": (name.get("en") if isinstance(name, dict) else name) or "custom rule",
            "prompt": rule.get("prompt"),
            "language": rule.get("language"),
            "classes": classes[:8],
            "condition": condition,
            "min_count": int(trig.get("min_count") or 1),
            "duration_s": float(trig.get("min_duration_s") or 0),
            "attribute_filters": filters,
            "severity": rule.get("severity", "medium"),
            "compiled_by": "ai-brain",
        }
        zk = trig.get("zone_kind")
        if zk:
            out["zone_kind"] = _COMPILED_ZONE_KINDS.get(zk, zk)
        if isinstance(q, dict) and q.get("en"):
            out["vlm"] = {"question": q["en"]}
        elif isinstance(q, str) and q:
            out["vlm"] = {"question": q}
        if rule.get("shadow_until"):
            out["shadow_until"] = rule["shadow_until"]
        return out

    @model_validator(mode="after")
    def _check(self) -> CustomRuleSpec:
        if self.condition == "count_at_most" and self.max_count is None:
            raise ValueError("count_at_most needs max_count")
        return self


# ai-brain compiled vocabulary -> detector classes
_COMPILED_CLASSES: dict[str, tuple[str, ...]] = {
    "person": ("person",),
    "helmet": ("person",),  # person wearing a helmet: attribute filter
    "cell_phone": ("phone",),
    "vehicle": ("car", "truck", "motorcycle", "van", "tempo", "auto_rickshaw", "bus"),
    "bag": ("bag", "backpack", "handbag", "suitcase"),
    "fire": ("fire",),
    "smoke": ("smoke",),
    "tray": ("tray",),
    "animal": ("dog", "cat", "cow"),
}
_COMPILED_ZONE_KINDS = {
    "cash_counter": "counter",
    "entrance": "door",
    "backroom": "restricted",
    "parking": "generic",
    "loading_dock": "dock",
    "terrace": "outside",
}

# capability needed on matching tracks for an attribute filter
_ATTR_CAPS = {
    "helmet": "face_cover",
    "mask": "face_cover",
    "covered_face": "face_cover",
    "hi_vis_vest": "ppe",
    "hard_hat": "ppe",
    "phone_in_hand": "phone",
    "smoking": "smoking",
}


class CustomRule(Rule):
    pack = "custom.prompt"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 600.0

    class Params(Rule.Params):
        spec: CustomRuleSpec

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        spec: CustomRuleSpec = self.params.spec
        self.spec = spec
        if cfg.severity is None:
            self.severity = spec.severity
        self._s: dict[str, Sustained] = {}
        self._ks = KeyedSustained(gap_s=2.0, ttl_s=3600)
        self._inside: dict[str, set[str]] = {}
        self._prev: dict[str, tuple[float, float]] = {}

    def capabilities(self) -> frozenset[str]:
        return frozenset(_ATTR_CAPS[k] for k in self.spec.attribute_filters if k in _ATTR_CAPS)

    def _match(self, t: Track) -> bool:
        s = self.spec
        if t.cls not in s.classes or t.score < s.min_score:
            return False
        return all(k in t.attributes and f.ok(t.attr(k)) for k, f in s.attribute_filters.items())

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        s = self.spec
        objs = [t for t in obs.tracks if self._match(t)]
        zones = self.zones(ctx)
        if not zones and not self.cfg.zone_ids and s.zone_kind is not None:
            zones = ctx.zones_of(s.zone_kind)
            if not zones:
                return []  # "in the safe" on a camera without a safe zone never means "anywhere"
        area: list[Zone | None] = [z for z in zones if z.kind is not ZoneKind.LINE] or [None]
        out: list[Candidate] = []
        if s.condition == "cross_line":
            return self._cross(obs, objs, [z for z in zones if z.kind is ZoneKind.LINE])
        for zone in area:
            key = zone.id if zone else "_frame"
            inz = [t for t in objs if zone is None or in_zone(t, zone, s.anchor)]
            if s.condition in ("present", "absent", "count_at_most"):
                cond = {
                    "present": len(inz) >= s.min_count,
                    "absent": not inz,
                    "count_at_most": len(inz) <= (s.max_count or 0),
                }[s.condition]
                st = self._s.setdefault(key, Sustained(gap_s=2.0))
                dur = st.update(obs.t, cond, s.duration_s)
                if dur is not None:
                    out.append(self._cand(obs, zone, inz, dur, {"count": len(inz)}))
            elif s.condition in ("dwell", "stationary"):
                for t in inz:
                    cond = s.condition == "dwell" or t.speed <= s.max_speed
                    dur = self._ks.update(f"{key}:{t.track_id}", obs.t, cond, s.duration_s)
                    if dur is not None:
                        out.append(self._cand(obs, zone, [t], dur, {"track_dwell_s": round(dur)}, t.track_id))
            elif s.condition == "enter":
                now = {t.track_id for t in inz}
                prev = self._inside.get(key)
                self._inside[key] = now
                if prev is not None:
                    new = [t for t in inz if t.track_id not in prev]
                    for t in new:
                        out.append(self._cand(obs, zone, [t], 0.0, {}, t.track_id))
        if s.condition in ("dwell", "stationary"):
            live = {f"{(z.id if z else '_frame')}:{t.track_id}" for z in area for t in objs}
            self._ks.tick(obs.t, live)
        return out

    def _cross(self, obs: FrameObservation, objs: list[Track], lines: list[Zone]) -> list[Candidate]:
        out = []
        want = {"any": 0, "in": 1, "out": -1}[self.spec.direction]
        for t in objs:
            prev = self._prev.get(t.track_id)
            self._prev[t.track_id] = t.foot
            if prev is None:
                continue
            for ln in lines:
                d = crossing_direction(prev, t.foot, ln)
                if d and want in (0, d):
                    out.append(
                        self._cand(obs, ln, [t], 0.0, {"direction": "in" if d > 0 else "out"}, t.track_id)
                    )
        if len(self._prev) > 1000:
            live = {t.track_id for t in objs}
            self._prev = {k: v for k, v in self._prev.items() if k in live}
        return out

    def _cand(
        self,
        obs: FrameObservation,
        zone: Zone | None,
        objs: list[Track],
        dur: float,
        extra: dict[str, Any],
        key: str = "",
    ) -> Candidate:
        s = self.spec
        attrs: dict[str, Any] = {"custom_rule": s.name, "condition": s.condition, **extra}
        if s.prompt:
            attrs["prompt"] = s.prompt
        if s.shadow_until is not None and obs.ts < s.shadow_until:
            attrs["shadow_mode"] = True
            attrs["shadow_until"] = iso_ms(s.shadow_until)
        c = self.candidate(
            obs,
            started_at=obs.t - dur,
            confidence=mean_conf(objs) if objs else 0.7,
            zone_ids=[zone.id] if zone else [],
            objects=objs,
            attributes=attrs,
            dedupe_key=f"{zone.id if zone else '_frame'}:{key}",
        )
        if s.vlm is not None:
            c.require_verification = True
            c.verify_question = s.vlm.question
            attrs["vlm_confirm_answer"] = s.vlm.confirm_answer
        return c


@lru_cache(maxsize=4096)
def custom_rule_class(rule_id: str) -> type[Rule]:
    if not CUSTOM_ID_RE.match(rule_id):
        raise ValueError(f"invalid custom rule id {rule_id!r} (expected custom.<family>.<key>)")
    return type(f"CustomRule_{rule_id.rsplit('.', maxsplit=1)[-1]}", (CustomRule,), {"rule_id": rule_id})


def _factory(rule_id: str) -> type[Rule] | None:
    try:
        return custom_rule_class(rule_id)
    except ValueError:
        return None


RULE_FAMILIES[CUSTOM_PREFIX] = _factory


# ------------------------------------------------------------------------------ VLM budget
class VlmBudget:
    """Per-tenant daily VLM cost cap (tenant-local day) and per-camera minimum interval.

    ``allow`` reserves an estimated cost; ``settle`` replaces it with the cost ai-brain reported
    (``cost_paise`` in the /v1/verify reply). ai-brain still enforces its own A02 budget; this cap is
    the custom-rule specific one the tenant chose.
    """

    def __init__(self, default_cap_paise: int = 5000, est_cost_paise: int = 10) -> None:
        self.default_cap = default_cap_paise
        self.est = est_cost_paise
        self._spent: dict[tuple[str, date], int] = {}
        self._last_call: dict[str, float] = {}
        self._lock = threading.Lock()

    def allow(
        self,
        tenant_id: str,
        camera_id: str,
        now: datetime,
        timezone: str = "Asia/Kolkata",
        cap_paise: int | None = None,
        min_interval_s: float = 10.0,
    ) -> tuple[bool, str | None]:
        day = now.astimezone(tz(timezone)).date()
        cap = self.default_cap if cap_paise is None else cap_paise
        t = now.timestamp()
        with self._lock:
            last = self._last_call.get(camera_id)
            if last is not None and t - last < min_interval_s:
                return False, "vlm_rate_limited"
            spent = self._spent.get((tenant_id, day), 0)
            if spent + self.est > cap:
                return False, "vlm_budget_exhausted"
            self._spent[(tenant_id, day)] = spent + self.est
            self._last_call[camera_id] = t
            if len(self._spent) > 10000:
                self._spent = {k: v for k, v in self._spent.items() if k[1] >= day}
        return True, None

    def settle(
        self, tenant_id: str, now: datetime, actual_paise: int | None, timezone: str = "Asia/Kolkata"
    ) -> None:
        if actual_paise is None:
            return
        day = now.astimezone(tz(timezone)).date()
        with self._lock:
            key = (tenant_id, day)
            self._spent[key] = max(self._spent.get(key, 0) - self.est + int(actual_paise), 0)

    def spent(self, tenant_id: str, now: datetime, timezone: str = "Asia/Kolkata") -> int:
        return self._spent.get((tenant_id, now.astimezone(tz(timezone)).date()), 0)
