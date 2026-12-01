"""P14: time-expression parsing in Asia/Kolkata for English, Tamil and Tanglish."""

from __future__ import annotations

from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest

from ai_brain.nlp.timeparse import default_range, normalise, parse_time_range

IST = ZoneInfo("Asia/Kolkata")
NOW = datetime(2026, 12, 1, 10, 30, tzinfo=IST)  # Tuesday


def rng(text: str, now: datetime = NOW, tz: str = "Asia/Kolkata") -> tuple[str, str] | None:
    r = parse_time_range(text, now, tz)
    if r is None:
        return None
    z = ZoneInfo(tz)
    return r.start.astimezone(z).strftime("%m-%d %H:%M"), r.end.astimezone(z).strftime("%m-%d %H:%M")


CASES = [
    # --- the founder's examples
    ("what happened yesterday 11 pm to 12?", ("11-30 23:00", "12-01 00:00")),
    ("நேற்று இரவு 11 மணி முதல் 12 மணி வரை என்ன நடந்தது?", ("11-30 23:00", "12-01 00:00")),
    ("nethu night 11 la irundhu 12 varaikum enna aachu", ("11-30 23:00", "12-01 00:00")),
    ("Nethu raathiri 11 manila irundhu 12 mani varai", ("11-30 23:00", "12-01 00:00")),
    ("show me the gate trucks today", ("12-01 00:00", "12-01 10:30")),
    ("was counter 2 left alone this morning?", ("12-01 06:00", "12-01 10:30")),
    ("இன்று காலை யார் லாக்கர் திறந்தார்?", ("12-01 06:00", "12-01 10:30")),
    # --- day anchors
    ("yesterday", ("11-30 00:00", "12-01 00:00")),
    ("நேற்று", ("11-30 00:00", "12-01 00:00")),
    ("nethu", ("11-30 00:00", "12-01 00:00")),
    ("day before yesterday", ("11-29 00:00", "11-30 00:00")),
    ("நேற்று முன்தினம்", ("11-29 00:00", "11-30 00:00")),
    ("munthanaal", ("11-29 00:00", "11-30 00:00")),
    ("today", ("12-01 00:00", "12-01 10:30")),
    ("இன்று", ("12-01 00:00", "12-01 10:30")),
    ("inniki", ("12-01 00:00", "12-01 10:30")),
    ("innaikku", ("12-01 00:00", "12-01 10:30")),
    ("on monday", ("11-30 00:00", "12-01 00:00")),
    ("last sunday", ("11-29 00:00", "11-30 00:00")),
    ("திங்கள்கிழமை", ("11-30 00:00", "12-01 00:00")),
    ("last tuesday", ("11-24 00:00", "11-25 00:00")),
    # --- periods
    ("last night", ("11-30 20:00", "12-01 06:00")),
    ("yesterday night", ("11-30 20:00", "12-01 06:00")),
    ("நேற்று இரவு", ("11-30 20:00", "12-01 06:00")),
    ("nethu raathiri", ("11-30 20:00", "12-01 06:00")),
    ("this morning", ("12-01 06:00", "12-01 10:30")),
    ("inniki kaalaila", ("12-01 06:00", "12-01 10:30")),
    ("yesterday evening", ("11-30 16:00", "11-30 20:00")),
    ("நேற்று மாலை", ("11-30 16:00", "11-30 20:00")),
    ("nethu saayangalam", ("11-30 16:00", "11-30 20:00")),
    ("yesterday afternoon", ("11-30 12:00", "11-30 16:00")),
    ("நேற்று மதியம்", ("11-30 12:00", "11-30 16:00")),
    ("monday evening", ("11-30 16:00", "11-30 20:00")),
    ("tonight", ("12-01 20:00", "12-02 06:00")),
    ("early morning today", ("12-01 00:00", "12-01 06:00")),
    ("இன்று அதிகாலை", ("12-01 00:00", "12-01 06:00")),
    ("midnight", ("11-30 23:30", "12-01 00:30")),
    ("yesterday midnight", ("11-30 23:30", "12-01 00:30")),
    ("நள்ளிரவு", ("11-30 23:30", "12-01 00:30")),
    # --- relative durations
    ("last 2 hours", ("12-01 08:30", "12-01 10:30")),
    ("past 30 minutes", ("12-01 10:00", "12-01 10:30")),
    ("in the last hour", ("12-01 09:30", "12-01 10:30")),
    ("last 3 days", ("11-28 10:30", "12-01 10:30")),
    ("கடந்த 2 மணி நேரத்தில்", ("12-01 08:30", "12-01 10:30")),
    ("kadantha 2 mani neram", ("12-01 08:30", "12-01 10:30")),
    ("கடந்த 30 நிமிடம்", ("12-01 10:00", "12-01 10:30")),
    ("last two hours", ("12-01 08:30", "12-01 10:30")),
    ("last week", ("11-23 00:00", "11-30 00:00")),
    ("this week", ("11-30 00:00", "12-01 10:30")),
    ("இந்த வாரம்", ("11-30 00:00", "12-01 10:30")),
    ("போன வாரம்", ("11-23 00:00", "11-30 00:00")),
    ("pona vaaram", ("11-23 00:00", "11-30 00:00")),
    ("this month", ("12-01 00:00", "12-01 10:30")),
    ("last month", ("11-01 00:00", "12-01 00:00")),
    # --- clock ranges and times
    ("between 2 and 4 pm yesterday", ("11-30 14:00", "11-30 16:00")),
    ("yesterday 2 to 4 pm", ("11-30 14:00", "11-30 16:00")),
    ("from 10:30 to 11:15 yesterday", ("11-30 10:30", "11-30 11:15")),
    ("9am-11am today", ("12-01 09:00", "12-01 11:00")),
    ("yesterday 11 to 1 pm", ("11-30 11:00", "11-30 13:00")),
    ("yesterday 10 pm to 2 am", ("11-30 22:00", "12-01 02:00")),
    ("நேற்று மாலை 6 மணி முதல் 8 மணி வரை", ("11-30 18:00", "11-30 20:00")),
    ("nethu evening 6 la irundhu 8 varai", ("11-30 18:00", "11-30 20:00")),
    ("இன்று காலை 9 மணி முதல் 10 மணி வரை", ("12-01 09:00", "12-01 10:00")),
    ("at 3 pm yesterday", ("11-30 15:00", "11-30 16:00")),
    ("at 3 pm", ("11-30 15:00", "11-30 16:00")),  # future today -> most recent past occurrence
    ("at 9:45 am", ("12-01 09:30", "12-01 10:00")),
    ("around 9:30", ("12-01 09:00", "12-01 10:00")),
    ("after 9 pm yesterday", ("11-30 21:00", "12-01 10:30")),
    ("before 10 am today", ("12-01 00:00", "12-01 10:00")),
    ("since 8 am", ("12-01 08:00", "12-01 10:30")),
    ("இன்று அதிகாலை 2 மணிக்கு", ("12-01 02:00", "12-01 03:00")),
    ("nethu night 2 manikku", ("12-01 02:00", "12-01 03:00")),
    ("yesterday 23:15", ("11-30 23:00", "11-30 23:30")),
    ("10 o'clock this morning", ("12-01 10:00", "12-01 11:00")),
    ("tell me about the robbery at 3:15 am today", ("12-01 03:00", "12-01 03:30")),
    ("today noon", ("12-01 12:00", "12-01 13:00")),
    # --- explicit dates
    ("on 25th", ("11-25 00:00", "11-26 00:00")),
    ("25 Nov", ("11-25 00:00", "11-26 00:00")),
    ("Nov 25", ("11-25 00:00", "11-26 00:00")),
    ("25th november evening", ("11-25 16:00", "11-25 20:00")),
    ("25/11", ("11-25 00:00", "11-26 00:00")),
    ("25-11-2026", ("11-25 00:00", "11-26 00:00")),
    ("2026-11-20", ("11-20 00:00", "11-21 00:00")),
    ("on 3rd", ("11-03 00:00", "11-04 00:00")),
    ("on 1st", ("12-01 00:00", "12-01 10:30")),
    ("5 December", ("12-05 00:00", "12-06 00:00")),  # future date this year -> rolls to last year? see below
]


@pytest.mark.parametrize(("text", "expected"), [c for c in CASES if c[0] != "5 December"])
def test_P14_parse(text: str, expected: tuple[str, str]) -> None:
    assert rng(text) == expected


def test_P14_future_calendar_date_rolls_back_a_year() -> None:
    r = parse_time_range("5 December", NOW)
    assert r is not None and r.start.astimezone(IST).year == 2025


@pytest.mark.parametrize(
    "text",
    [
        "hello",
        "dock 2 status",
        "was counter 2 left alone?",
        "show cameras",
        "camera 3 offline?",
        "ACK #1a2b3c4d",
        "TN01AB1234",
        "how many customers",
        "",
        "வணக்கம்",
    ],
)
def test_P14_no_time_expression_returns_none(text: str) -> None:
    assert parse_time_range(text, NOW) is None


def test_P14_results_are_utc_and_label_in_ist() -> None:
    r = parse_time_range("yesterday 11 pm to 12", NOW)
    assert r is not None
    assert r.start.tzinfo is not None and r.start.utcoffset().total_seconds() == 0  # type: ignore[union-attr]
    assert r.start == datetime(2026, 11, 30, 17, 30, tzinfo=UTC)
    assert "IST" in r.label


def test_P14_other_timezone() -> None:
    now = datetime(2026, 12, 1, 5, 0, tzinfo=UTC)
    assert rng("yesterday", now, "Asia/Dubai") == ("11-30 00:00", "12-01 00:00")


def test_P14_late_night_query_last_night_clips_to_now() -> None:
    early = datetime(2026, 12, 1, 3, 0, tzinfo=IST)
    assert rng("last night", early) == ("11-30 20:00", "12-01 03:00")


def test_P14_range_without_day_uses_most_recent_past() -> None:
    assert rng("11 pm to 12") == ("11-30 23:00", "12-01 00:00")


def test_P14_month_boundary() -> None:
    now = datetime(2026, 3, 1, 8, 0, tzinfo=IST)
    assert rng("yesterday", now) == ("02-28 00:00", "03-01 00:00")
    assert rng("last month", now) == ("02-01 00:00", "03-01 00:00")


def test_normalise_maps_tamil_and_tanglish() -> None:
    assert normalise("நேற்று இரவு 11 மணி") == "yesterday night 11 oclock"
    assert normalise("inniki kaalaila") == "today morning"


def test_default_range_is_last_24h() -> None:
    r = default_range(NOW)
    assert (r.end - r.start).total_seconds() == 86400 and not r.explicit
