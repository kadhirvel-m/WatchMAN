"""Premises rules: shutter state + auto-arm signal, shutter left open / opened while armed, closing
checklist (BL-07), two-person rule at the strongroom (BL-18) and customer waiting unattended /
time-to-greet (BL-17).

The shutter rules read ``obs.signals["shutter_state"][zone_id] = {state, closed_fraction,
confidence, raw_state}`` produced per SHUTTER / DOCK_DOOR zone by
:class:`vision_worker.scene.ShutterStateModel` (debounced).
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any

from pydantic import Field

from vision_worker.domain import (
    LEFT_OBJECT_CLASSES,
    PERSON,
    TRAY,
    Candidate,
    FrameObservation,
    Severity,
    Track,
)
from vision_worker.geometry import Zone, ZoneKind, ground_distance
from vision_worker.rules.base import CameraContext, KeyedSustained, Rule, groups, in_zone, register
from vision_worker.scene import zone_bbox
from vision_worker.schedules import ScheduleMode, tz

OPEN_STATES = ("open", "partial")


def shutter_states(obs: FrameObservation) -> dict[str, dict[str, Any]]:
    sig = obs.signals.get("shutter_state") or {}
    return {k: v for k, v in sig.items() if isinstance(v, dict) and "state" in v}


def business_start_today(ctx: CameraContext, ts: datetime) -> datetime | None:
    """Earliest business window start today (tenant local), None on a closed day."""
    sched = ctx.schedule
    local = ts.astimezone(tz(sched.timezone))
    if local.date() in sched.closed_dates:
        return None
    starts = [w.start for w in sched.windows if local.isoweekday() in w.days and w.start != time(0, 0)]
    if not starts:
        return None
    return local.replace(hour=min(starts).hour, minute=min(starts).minute, second=0, microsecond=0)


# ============================================================================== SHUTTER (BL-07)
@register
class ShutterState(Rule):
    """Logs shutter transitions (open / closed / partial) with the local time ("opened at 10:07"),
    and marks a close as ``auto_arm`` when it happens late enough (business start + N hours or
    outside business hours): the gateway then asks the owner to confirm arming on WhatsApp."""

    rule_id = "jewellery.security.shutter_state"
    pack = "jewellery.security"
    default_severity = Severity.INFO
    default_cooldown_s = 0.0
    always_verify = False
    zone_kinds = (ZoneKind.SHUTTER,)
    requires_zones = True
    needs = frozenset({"shutter_state"})

    class Params(Rule.Params):
        auto_arm: bool = True
        auto_arm_after_open_hours: float = Field(6.0, ge=0, le=24)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._prev: dict[str, str] = {}
        self._opened_day: dict[str, date] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        states = shutter_states(obs)
        out: list[Candidate] = []
        local = obs.ts.astimezone(tz(ctx.timezone))
        for zone in self.zones(ctx):
            st = states.get(zone.id)
            if st is None:
                continue
            state = str(st["state"])
            prev = self._prev.get(zone.id)
            self._prev[zone.id] = state
            if prev is None or prev == state:
                continue
            attrs: dict[str, Any] = {
                "state": state,
                "previous": prev,
                "closed_fraction": st.get("closed_fraction"),
                "local_time": local.strftime("%H:%M"),
            }
            if state in OPEN_STATES and prev == "closed" and self._opened_day.get(zone.id) != local.date():
                self._opened_day[zone.id] = local.date()
                attrs["opening_of_day"] = True
            if state == "closed":
                attrs["auto_arm"] = p.auto_arm and not ctx.armed and self._late_enough(obs.ts, ctx, p)
            out.append(
                self.candidate(
                    obs,
                    confidence=float(st.get("confidence", 0.8)),
                    zone_ids=[zone.id],
                    attributes=attrs,
                    dedupe_key=f"{zone.id}:{state}:{round(obs.t)}",
                    bypass_suppression=True,
                )
            )
        return out

    @staticmethod
    def _late_enough(ts: datetime, ctx: CameraContext, p: Any) -> bool:
        if not ctx.schedule.is_open(ts):
            return True
        start = business_start_today(ctx, ts)
        return start is not None and ts >= start + timedelta(hours=p.auto_arm_after_open_hours)


@register
class ShutterLeftOpen(Rule):
    """Shutter still open / partly open ``grace_minutes`` after closing time."""

    rule_id = "jewellery.security.shutter_left_open"
    pack = "jewellery.security"
    default_severity = Severity.HIGH
    default_cooldown_s = 3600.0
    default_schedule_mode = ScheduleMode.OUTSIDE
    always_verify = True
    zone_kinds = (ZoneKind.SHUTTER,)
    requires_zones = True
    needs = frozenset({"shutter_state"})

    class Params(Rule.Params):
        grace_minutes: float = Field(30.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=30.0, ttl_s=86400)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        states = shutter_states(obs)
        out = []
        for zone in self.zones(ctx):
            st = states.get(zone.id)
            if st is None:
                continue
            is_open = st["state"] in OPEN_STATES
            dur = self._s.update(zone.id, obs.t, is_open, p.grace_minutes * 60)
            if dur is not None:
                c = self.candidate(
                    obs,
                    started_at=obs.t - dur,
                    confidence=float(st.get("confidence", 0.8)),
                    zone_ids=[zone.id],
                    attributes={"state": st["state"], "open_s": round(dur)},
                    dedupe_key=zone.id,
                )
                c.verify_question = "Is the shop's rolling shutter open or partly open?"
                out.append(c)
        return out

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._s.reset()


@register
class ShutterOpenedWhileArmed(Rule):
    """Closed -> open / partial while the site is armed (explicit arm, lockdown, or after hours)."""

    rule_id = "jewellery.security.shutter_opened_while_armed"
    pack = "jewellery.security"
    default_severity = Severity.CRITICAL
    default_cooldown_s = 600.0
    always_verify = True
    zone_kinds = (ZoneKind.SHUTTER,)
    requires_zones = True
    needs = frozenset({"shutter_state"})

    class Params(Rule.Params):
        after_hours_counts_as_armed: bool = True

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._prev: dict[str, str] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        states = shutter_states(obs)
        out = []
        for zone in self.zones(ctx):
            st = states.get(zone.id)
            if st is None:
                continue
            state = str(st["state"])
            prev = self._prev.get(zone.id)
            self._prev[zone.id] = state
            if prev != "closed" or state not in OPEN_STATES:
                continue
            if ctx.armed:
                reason = "armed"
            elif ctx.lockdown:
                reason = "lockdown"
            elif p.after_hours_counts_as_armed and not ctx.schedule.is_open(obs.ts):
                reason = "after_hours"
            else:
                continue
            c = self.candidate(
                obs,
                confidence=float(st.get("confidence", 0.8)),
                zone_ids=[zone.id],
                objects=[t for t in obs.of(PERSON) if in_zone(t, zone, "bbox")],
                attributes={"state": state, "previous": prev, "armed_reason": reason},
                dedupe_key=zone.id,
            )
            c.verify_question = "Has the shop's rolling shutter been opened (fully or partly)?"
            out.append(c)
        return out


@register
class ClosingChecklist(Rule):
    """Closing checklist: after the shutter closes on this camera, the site is armed, or business
    hours end (+ ``run_after_close_minutes``), check trays back in the safe zone, counters clear,
    safe door closed, lights off and shutter closed. One record per closing with pass/fail items and
    thumbnails (``snapshot_crops`` of counters / safe door); ``medium`` when anything failed.
    Optional VLM double-check of failures (``vlm_check``)."""

    rule_id = "jewellery.security.closing_checklist"
    pack = "jewellery.security"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 0.0
    always_verify = False

    class Params(Rule.Params):
        settle_s: float = Field(60.0, ge=0)
        run_after_close_minutes: float = Field(15.0, ge=0)
        lights_off_luma: float = Field(45.0, ge=0, le=255)
        require_lights_off: bool = True
        require_safe_closed: bool = True
        require_premises_empty: bool = False
        vlm_check: bool = False
        question: str = (
            "Shop closing check: are any jewellery trays or items left on the counters, is the safe or "
            "strongroom door open, or are the lights on?"
        )

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._pending: tuple[float, str] | None = None
        self._done: date | None = None
        self._prev_shutter: dict[str, str] = {}
        self._prev_armed: bool | None = None
        self._prev_open: bool | None = None

    @staticmethod
    def _closing_day(ts: datetime, ctx: CameraContext) -> date:
        return (ts.astimezone(tz(ctx.timezone)) - timedelta(hours=6)).date()

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        day = self._closing_day(obs.ts, ctx)
        shutters = {
            z.id: s
            for z, s in ((z, shutter_states(obs).get(z.id)) for z in ctx.zones_of(ZoneKind.SHUTTER))
            if s
        }
        for zid, st in shutters.items():
            prev = self._prev_shutter.get(zid)
            self._prev_shutter[zid] = str(st["state"])
            if prev is not None and prev != "closed" and st["state"] == "closed":
                self._trigger(obs.t + p.settle_s, "shutter_closed", day)
        armed = ctx.armed or ctx.lockdown
        if self._prev_armed is False and armed:
            self._trigger(obs.t + p.settle_s, "armed", day)
        self._prev_armed = armed
        is_open = ctx.schedule.is_open(obs.ts)
        if self._prev_open is True and not is_open:
            self._trigger(obs.t + p.run_after_close_minutes * 60, "business_hours_end", day)
        self._prev_open = is_open
        if self._pending is None or obs.t < self._pending[0] or self._done == day:
            return []
        trigger = self._pending[1]
        self._pending = None
        self._done = day
        return [self._evaluate(obs, ctx, p, trigger, shutters)]

    def _trigger(self, at: float, why: str, day: date) -> None:
        if self._done != day and self._pending is None:
            self._pending = (at, why)

    def _evaluate(
        self, obs: FrameObservation, ctx: CameraContext, p: Any, trigger: str, shutters: dict[str, Any]
    ) -> Candidate:
        counters = ctx.zones_of(ZoneKind.COUNTER)
        safes = ctx.zones_of(ZoneKind.SAFE)
        items: list[dict[str, Any]] = []
        trays = obs.of(TRAY)
        loose = [t for t in trays if not any(in_zone(t, z, "centre") for z in safes)]
        items.append(
            {"item": "trays_secured", "passed": not loose, "detail": {"trays_outside_safe": len(loose)}}
        )
        evidence: list[Track] = list(loose)
        if counters:
            on_counter = [
                t
                for t in obs.tracks
                if (t.cls == TRAY or t.cls in LEFT_OBJECT_CLASSES)
                and any(in_zone(t, z, "centre") for z in counters)
            ]
            items.append(
                {"item": "counters_clear", "passed": not on_counter, "detail": {"objects": len(on_counter)}}
            )
            evidence += [t for t in on_counter if t not in evidence]
        doors = obs.signals.get("door_state") or {}
        if doors and p.require_safe_closed:
            open_doors = sorted(k for k, v in doors.items() if v == "open")
            items.append(
                {"item": "safe_closed", "passed": not open_doors, "detail": {"open_doors": open_doors}}
            )
        if p.require_lights_off:
            luma = obs.signals.get("luma")
            if isinstance(luma, int | float):
                off = float(luma) <= p.lights_off_luma or obs.signals.get("profile") == "night"
                items.append({"item": "lights_off", "passed": off, "detail": {"luma": round(float(luma), 1)}})
        if shutters:
            not_closed = sorted(k for k, v in shutters.items() if v["state"] != "closed")
            items.append({"item": "shutter_closed", "passed": not not_closed, "detail": {"open": not_closed}})
        if p.require_premises_empty:
            people = obs.of(PERSON)
            items.append({"item": "premises_empty", "passed": not people, "detail": {"people": len(people)}})
            evidence += people
        failed = [i["item"] for i in items if not i["passed"]]
        c = self.candidate(
            obs,
            confidence=0.85,
            severity=self.severity if failed else Severity.INFO,
            zone_ids=[z.id for z in counters + safes],
            objects=evidence,
            attributes={
                "trigger": trigger,
                "items": items,
                "failed": failed,
                "passed": not failed,
                "local_time": obs.ts.astimezone(tz(ctx.timezone)).strftime("%H:%M"),
            },
            dedupe_key=f"closing:{self._done}",
            bypass_suppression=True,
        )
        for z in counters + ctx.zones_of(ZoneKind.SAFE_DOOR):
            c.snapshot_crops[f"{z.kind.value}-{z.id}"] = zone_bbox(z)
        if failed and p.vlm_check:
            c.require_verification = True
            c.verify_question = p.question
        else:
            c.require_verification = False
        return c

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._pending = None


# ============================================================================== TWO-PERSON RULE (BL-18)
@register
class TwoPersonRule(Rule):
    """While the safe / strongroom door is open, fewer than ``min_people`` people in the safe zone
    for ``min_s``."""

    rule_id = "jewellery.security.two_person_rule"
    pack = "jewellery.security"
    default_severity = Severity.HIGH
    default_cooldown_s = 600.0
    always_verify = False
    zone_kinds = (ZoneKind.SAFE,)
    requires_zones = True
    needs = frozenset({"door_state"})

    class Params(Rule.Params):
        min_people: int = Field(2, ge=2, le=10)
        min_s: float = Field(10.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._s = KeyedSustained(gap_s=3.0, ttl_s=86400)

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        doors = obs.signals.get("door_state") or {}
        open_doors = sorted(k for k, v in doors.items() if v == "open")
        zones = self.zones(ctx)
        people = [t for t in obs.of(PERSON) if any(in_zone(t, z) for z in zones)]
        dur = self._s.update("safe", obs.t, bool(open_doors) and len(people) < p.min_people, p.min_s)
        if dur is None:
            return []
        return [
            self.candidate(
                obs,
                started_at=obs.t - dur,
                confidence=0.85,
                zone_ids=[z.id for z in zones] + [d for d in open_doors if d in ctx.zones],
                objects=people,
                attributes={
                    "people": len(people),
                    "required": p.min_people,
                    "door_zone_ids": open_doors,
                    "staff_ids": sorted(
                        {str(t.attributes["staff_id"]) for t in people if t.attributes.get("staff_id")}
                    ),
                },
                dedupe_key="safe",
            )
        ]


# ============================================================================== CUSTOMER WAITING (BL-17)
@register
class CustomerUnattended(Rule):
    """A customer waits at a counter (or the entrance) for ``max_wait_s`` with no staff behind the
    counter / near them. Every customer also yields a ``jewellery.sales.time_to_greet`` record
    (wait seconds, greeted / abandoned) for the sales dashboard."""

    rule_id = "jewellery.sales.customer_unattended"
    pack = "jewellery.sales"
    default_severity = Severity.MEDIUM
    default_cooldown_s = 300.0
    default_schedule_mode = ScheduleMode.DURING
    always_verify = False
    zone_kinds = (ZoneKind.CUSTOMER, ZoneKind.STAFF, ZoneKind.DOOR)
    requires_zones = True
    companion_rule_ids = ("jewellery.sales.time_to_greet",)

    class Params(Rule.Params):
        max_wait_s: float = Field(60.0, gt=0)
        greet_distance: float = Field(1.0, gt=0)  # person heights (identified staff walking up)
        exit_grace_s: float = Field(8.0, ge=0)
        min_presence_s: float = Field(5.0, ge=0)  # ignore passers-by

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        # (group, track) -> [arrived, last_seen, alerted, greeted]
        self._cust: dict[tuple[str, str], list[Any]] = {}

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        out: list[Candidate] = []
        people = obs.of(PERSON)
        for g, zs in groups(self.zones(ctx)).items():
            cz = [z for z in zs if z.kind in (ZoneKind.CUSTOMER, ZoneKind.DOOR)]
            sz = [z for z in zs if z.kind is ZoneKind.STAFF]
            staff = [t for t in people if t.attributes.get("staff_id") or any(in_zone(t, z) for z in sz)]
            customers = [t for t in people if t not in staff and any(in_zone(t, z) for z in cz)]
            for c in customers:
                rec = self._cust.setdefault((g, c.track_id), [obs.t, obs.t, False, False])
                rec[1] = obs.t
                if rec[3]:
                    continue
                greeted = any(in_zone(s, z) for s in staff for z in sz) or any(
                    s.attributes.get("staff_id") and ground_distance(s.bbox, c.bbox) < p.greet_distance
                    for s in staff
                )
                wait = obs.t - rec[0]
                if greeted:
                    rec[3] = True
                    if wait >= p.min_presence_s or rec[2]:
                        out.append(self._record(obs, cz, c, rec, greeted=True))
                elif wait >= p.max_wait_s and not rec[2]:
                    rec[2] = True
                    out.append(
                        self.candidate(
                            obs,
                            started_at=rec[0],
                            confidence=c.score * 0.85,
                            zone_ids=[z.id for z in cz],
                            objects=[c],
                            attributes={"wait_s": round(wait), "counter": g if g != "_default" else None},
                            dedupe_key=g,
                        )
                    )
        for key in [k for k, r in self._cust.items() if obs.t - r[1] > p.exit_grace_s]:
            rec = self._cust.pop(key)
            if not rec[3] and rec[1] - rec[0] >= p.min_presence_s:
                cz = [
                    z
                    for z in self.zones(ctx)
                    if (z.group or "_default") == key[0] and z.kind is not ZoneKind.STAFF
                ]
                out.append(self._record(obs, cz, None, rec, greeted=False, track_id=key[1]))
        return out

    def _record(
        self,
        obs: FrameObservation,
        zones: list[Zone],
        t: Track | None,
        rec: list[Any],
        greeted: bool,
        track_id: str | None = None,
    ) -> Candidate:
        end = obs.t if greeted else rec[1]
        c = self.candidate(
            obs,
            started_at=rec[0],
            ended_at=end,
            confidence=0.8,
            severity=Severity.INFO,
            zone_ids=[z.id for z in zones],
            objects=[t] if t else [],
            attributes={
                "wait_s": round(end - rec[0], 1),
                "greeted": greeted,
                "abandoned": not greeted,
                "alerted": bool(rec[2]),
            },
            dedupe_key=f"ttg:{t.track_id if t else track_id}",
            bypass_suppression=True,
        )
        return self.companion(c, "jewellery.sales.time_to_greet")

    def on_deactivate(self, obs: FrameObservation, ctx: CameraContext) -> None:
        self._cust.clear()
