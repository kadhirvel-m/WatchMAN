"""P14: schedules evaluated in tenant TZ (Asia/Kolkata) while all timestamps are UTC; V06 profiles."""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta

import pytest
from pydantic import ValidationError

from tests.helpers import ist
from vision_worker.schedules import DayNightConfig, DayNightSelector, Profile, Schedule, TimeWindow


def test_P14_business_hours_boundaries_in_ist():
    s = Schedule(windows=(TimeWindow(start="10:00", end="21:00"),))
    assert not s.is_open(ist(9, 59, 59))
    assert s.is_open(ist(10, 0))
    assert s.is_open(ist(20, 59, 59))
    assert not s.is_open(ist(21, 0))
    # 04:30 UTC == 10:00 IST
    assert s.is_open(datetime(2026, 12, 1, 4, 30, tzinfo=UTC))
    assert not s.is_open(datetime(2026, 12, 1, 4, 29, tzinfo=UTC))


def test_P14_window_wrapping_midnight_belongs_to_start_day():
    s = Schedule(windows=(TimeWindow(days=(5,), start="22:00", end="02:00"),))  # Fridays night shift
    fri = ist(23, day=4)  # 2026-12-04 is a Friday
    assert fri.astimezone(UTC).isoweekday() == 5
    assert s.is_open(fri)
    assert s.is_open(ist(1, 30, day=5))  # Saturday 01:30 is still Friday's window
    assert not s.is_open(ist(1, 30, day=6))  # Sunday 01:30 is not
    assert not s.is_open(ist(23, day=5))


def test_P14_weekday_and_closed_dates():
    s = Schedule(
        windows=(TimeWindow(days=(1, 2, 3, 4, 5, 6), start="10:00", end="20:00"),),
        closed_dates=(date(2026, 12, 2),),
    )
    assert s.is_open(ist(12, day=1))  # Tuesday
    assert not s.is_open(ist(12, day=2))  # holiday
    assert not s.is_open(ist(12, day=6))  # Sunday


def test_P14_naive_datetime_rejected_and_bad_tz_rejected():
    s = Schedule(windows=(TimeWindow(start="10:00", end="21:00"),))
    with pytest.raises(ValueError):
        s.is_open(datetime(2026, 12, 1, 12, 0))
    with pytest.raises(ValidationError):
        Schedule(timezone="Mars/Olympus")


def test_P14_other_timezone_supported():
    s = Schedule(timezone="Asia/Dubai", windows=(TimeWindow(start="10:00", end="21:00"),))
    assert s.is_open(datetime(2026, 12, 1, 6, 0, tzinfo=UTC))  # 10:00 Dubai
    assert not s.is_open(datetime(2026, 12, 1, 5, 0, tzinfo=UTC))


def test_V06_day_night_by_clock_and_by_ir_saturation_with_hysteresis():
    cfg = DayNightConfig(mode="schedule", night_start=time(18, 30), night_end=time(6, 30))
    sel = DayNightSelector(cfg)
    assert sel.update(ist(12)) is Profile.DAY
    sel2 = DayNightSelector(DayNightConfig(mode="schedule"))
    assert sel2.update(ist(23)) is Profile.NIGHT

    auto = DayNightSelector(DayNightConfig(mode="auto", hold_s=60))
    t0 = ist(17)
    assert auto.update(t0, saturation=40, luma=120) is Profile.DAY
    # IR kicks in (grayscale) — must hold for 60 s before switching
    assert auto.update(t0 + timedelta(seconds=10), saturation=3, luma=90) is Profile.DAY
    assert auto.update(t0 + timedelta(seconds=70), saturation=3, luma=90) is Profile.NIGHT
    # dead band keeps current profile
    assert auto.update(t0 + timedelta(seconds=200), saturation=17, luma=90) is Profile.NIGHT


def test_P14_postgres_time_format_accepted():
    w = TimeWindow(start="10:00:00", end="21:30:15")
    assert w.start == time(10, 0) and w.end == time(21, 30, 15)
    with pytest.raises(ValidationError):
        TimeWindow(start="10h", end="11:00")
