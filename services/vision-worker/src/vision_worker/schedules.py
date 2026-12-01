"""Business-hours schedules and day/night profiles evaluated in the tenant time zone (P14, V06).

All timestamps inside the worker are UTC; schedules are *defined* in local time (default Asia/Kolkata)
and converted per evaluation so DST-observing zones also behave.
"""

from __future__ import annotations

import re
from datetime import date, datetime, time, timedelta
from enum import StrEnum
from functools import lru_cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator

DEFAULT_TZ = "Asia/Kolkata"


@lru_cache(maxsize=64)
def tz(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as e:
        raise ValueError(f"unknown time zone {name!r}") from e


def _parse_hhmm(v: object) -> time:
    """Accepts ``HH:MM``, ``HH:MM:SS`` (Postgres ``time``) or ``24:00`` (end of day)."""
    if isinstance(v, time):
        return v
    if not isinstance(v, str) or not re.fullmatch(r"\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?", v.strip()):
        raise ValueError("time must be 'HH:MM' or 'HH:MM:SS'")
    parts = v.strip().split(":")
    h, m = int(parts[0]), int(parts[1])
    sec = float(parts[2]) if len(parts) == 3 else 0.0
    if h == 24 and m == 0 and sec == 0:
        return time(23, 59, 59, 999999)
    return time(h, m, int(sec), round((sec % 1) * 1e6) % 1_000_000)


class TimeWindow(BaseModel):
    """Window on given ISO weekdays (1=Mon..7=Sun). ``end < start`` means it wraps past midnight;
    the window then belongs to the weekday on which it *starts*."""

    model_config = ConfigDict(frozen=True)

    days: tuple[int, ...] = (1, 2, 3, 4, 5, 6, 7)
    start: time
    end: time

    @field_validator("start", "end", mode="before")
    @classmethod
    def _t(cls, v: object) -> time:
        return _parse_hhmm(v)

    @field_validator("days")
    @classmethod
    def _days(cls, v: tuple[int, ...]) -> tuple[int, ...]:
        if not v or any(d < 1 or d > 7 for d in v):
            raise ValueError("days must be ISO weekdays 1..7")
        return v

    def contains(self, local: datetime) -> bool:
        t = local.timetz().replace(tzinfo=None)
        wd = local.isoweekday()
        if self.start <= self.end:
            return wd in self.days and self.start <= t < self.end
        # wraps midnight: [start, 24:00) on day d, [00:00, end) on day d+1
        if wd in self.days and t >= self.start:
            return True
        prev_wd = 7 if wd == 1 else wd - 1
        return prev_wd in self.days and t < self.end


class Schedule(BaseModel):
    """A set of windows in a time zone plus date exceptions (holidays => closed all day)."""

    model_config = ConfigDict(frozen=True)

    id: str = "default"
    timezone: str = DEFAULT_TZ
    windows: tuple[TimeWindow, ...] = Field(default_factory=tuple)
    closed_dates: tuple[date, ...] = ()

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v: str) -> str:
        tz(v)
        return v

    def local(self, ts: datetime) -> datetime:
        if ts.tzinfo is None:
            raise ValueError("naive datetime: worker timestamps must be timezone-aware UTC")
        return ts.astimezone(tz(self.timezone))

    def is_open(self, ts: datetime) -> bool:
        """True if ``ts`` falls inside business hours."""
        local = self.local(ts)
        if local.date() in self.closed_dates:
            # A window that started the previous evening still counts.
            prev = [w for w in self.windows if w.start > w.end]
            return any(w.contains(local) and local.timetz().replace(tzinfo=None) < w.end for w in prev)
        return any(w.contains(local) for w in self.windows)


ALWAYS = Schedule(id="always", windows=(TimeWindow(start=time(0, 0), end=time(23, 59, 59, 999999)),))


class ScheduleMode(StrEnum):
    ALWAYS = "always"
    DURING = "during"  # active only inside schedule (business hours)
    OUTSIDE = "outside"  # active only outside schedule (after hours)


class Profile(StrEnum):
    DAY = "day"
    NIGHT = "night"


class DayNightConfig(BaseModel):
    """Per-camera day/night profile selection (V06).

    ``mode=auto`` uses frame statistics: IR night mode produces near-grayscale frames, so mean
    saturation collapses; hysteresis avoids flapping at dusk. ``mode=schedule`` uses fixed local
    times. ``auto`` falls back to the schedule when colour statistics are unavailable.
    """

    model_config = ConfigDict(frozen=True)

    mode: str = Field(default="auto", pattern="^(auto|schedule|day|night)$")
    timezone: str = DEFAULT_TZ
    night_start: time = time(18, 30)
    night_end: time = time(6, 30)
    saturation_night_below: float = 12.0
    saturation_day_above: float = 22.0
    luma_night_below: float = 55.0
    hold_s: float = 60.0  # minimum time between profile switches

    @field_validator("night_start", "night_end", mode="before")
    @classmethod
    def _t(cls, v: object) -> time:
        return _parse_hhmm(v)

    def by_clock(self, ts: datetime) -> Profile:
        local = ts.astimezone(tz(self.timezone)).timetz().replace(tzinfo=None)
        if self.night_start <= self.night_end:
            night = self.night_start <= local < self.night_end
        else:
            night = local >= self.night_start or local < self.night_end
        return Profile.NIGHT if night else Profile.DAY


class DayNightSelector:
    """Stateful selector with hysteresis; one per camera."""

    def __init__(self, cfg: DayNightConfig) -> None:
        self.cfg = cfg
        self.current: Profile | None = None
        self._since: float = float("-inf")

    def update(self, ts: datetime, saturation: float | None = None, luma: float | None = None) -> Profile:
        cfg = self.cfg
        if cfg.mode == "day":
            return Profile.DAY
        if cfg.mode == "night":
            return Profile.NIGHT
        clock = cfg.by_clock(ts)
        if cfg.mode == "schedule" or saturation is None:
            proposal = clock
        elif saturation < cfg.saturation_night_below or (luma is not None and luma < cfg.luma_night_below):
            proposal = Profile.NIGHT
        elif saturation > cfg.saturation_day_above:
            proposal = Profile.DAY
        else:
            proposal = self.current or clock  # dead band: keep
        now = ts.timestamp()
        if self.current is None or (proposal is not self.current and now - self._since >= cfg.hold_s):
            self.current, self._since = proposal, now
        return self.current


def next_local_hour_boundary(ts: datetime, timezone: str = DEFAULT_TZ) -> datetime:
    local = ts.astimezone(tz(timezone))
    nxt = local.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    return nxt
