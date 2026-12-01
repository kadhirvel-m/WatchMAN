"""Deterministic time-expression parser for English, Tamil and Tanglish (P14).

Regex-first by design (no LLM): every phrase is normalised to canonical English tokens, then
parsed. All arithmetic happens in the tenant time zone (default Asia/Kolkata); results are UTC.

Examples (now = 2026-12-01 10:30 IST):
    "what happened yesterday 11 pm to 12?"      -> 30 Nov 23:00 .. 1 Dec 00:00
    "நேற்று இரவு 11 மணி முதல் 12 மணி வரை"      -> same
    "nethu night 11 la irundhu 12 varaikum"     -> same
    "last 2 hours"                              -> 08:30 .. 10:30
    "இன்று காலை"                               -> 1 Dec 06:00 .. 10:30
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

PERIODS: dict[str, tuple[int, int]] = {
    # name -> (start hour, end hour) ; end may exceed 24 (crosses midnight)
    "morning": (6, 12),
    "afternoon": (12, 16),
    "evening": (16, 20),
    "night": (20, 30),
    "earlymorning": (0, 6),
}
WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
MONTHS = {
    m: i + 1
    for i, ms in enumerate(
        [
            ("jan", "january"),
            ("feb", "february"),
            ("mar", "march"),
            ("apr", "april"),
            ("may",),
            ("jun", "june"),
            ("jul", "july"),
            ("aug", "august"),
            ("sep", "sept", "september"),
            ("oct", "october"),
            ("nov", "november"),
            ("dec", "december"),
        ]
    )
    for m in ms
}
NUMBER_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
    "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "a": 1, "an": 1, "oru": 1, "rendu": 2,
    "moonu": 3, "naalu": 4, "anju": 5,
}  # fmt: skip

# Ordered normalisation rules: (pattern, replacement). Tamil script + Tanglish -> canonical English.
_RULES: list[tuple[str, str]] = [
    # durations first ("2 மணி நேரம்" = 2 hours, not 2 o'clock)
    (r"(\d+)\s*(?:மணி\s*நேர(?:ம்|த்தில்|மாக|த்துல)?|mani\s*neram(?:a|la)?)", r" \1 hours "),
    (r"(\d+)\s*(?:நிமிட(?:ம்|ங்கள்|த்தில்)?|nimisham|nimidam|nimisam)", r" \1 minutes "),
    (r"(\d+)\s*(?:நாட்கள்|நாள்|naatkal|naal)", r" \1 days "),
    (r"நேற்று\s*முன்\s*(?:தினம்|தினத்தில்)|முந்தா\s*நாள்|munthanaal|mundhanaal|munthaa naal", " daybeforeyesterday "),
    (r"day before yesterday", " daybeforeyesterday "),
    (r"இன்றைக்கு|இன்னைக்கு|இன்று|inniki|innaikku|innaiku|inniku|innikku|indru|innaki", " today "),
    (r"நேற்றைக்கு|நேத்திக்கு|நேற்று|நேத்து|nethiku|nethikku|nethu|netru|neththu|nethhu|nethi", " yesterday "),
    (r"நாளைக்கு|நாளை|naalaiku|naalaikku|naalai|nalaiku", " tomorrow "),
    (r"இப்போது|இப்ப|இப்போ|\bippo\b|\bippa\b|right now", " now "),
    (r"நள்ளிரவு|nalliravu|nadu\s*raathiri|nadu\s*rathri|nadu\s*iravu", " midnight "),
    (r"அதிகாலை|athikaalai|adhikaalai|early morning|vidiyarkaalai", " earlymorning "),
    (r"காலையில்|காலை|kaalaiyila|kaalaila|kalaila|kaalayila|kaalai|kalai", " morning "),
    (r"மதியம்|மத்தியானம்|madhiyanam|mathiyanam|madhiyam|mathiyam|mathiyaanam", " afternoon "),
    (r"சாயங்காலம்|மாலையில்|மாலை|saayangalam|sayangalam|saayankaalam|maalai|malai", " evening "),
    (r"இரவில்|இரவு|ராத்திரி|ராத்ரி|raathiri|rathri|raatri|rathiri|raathri|iravu|\bnite\b", " night "),
    (r"இந்த\s*வாரம்|intha\s*vaaram|indha\s*vaaram|intha\s*varam", " this week "),
    (r"(?:கடந்த|போன)\s*வாரம்|pona\s*vaaram|pona\s*varam|kadantha\s*vaaram", " last week "),
    (r"இந்த\s*மாதம்|intha\s*maasam|indha\s*maasam", " this month "),
    (r"(?:கடந்த|போன)\s*மாதம்|pona\s*maasam", " last month "),
    (r"கடந்த|kadantha|kadandha|\bpona\b", " last "),
    # "11 மணி முதல்" / "11 மணியிலிருந்து" / "11 la irundhu" -> "11 to"
    (
        r"(\d)\s*(?:மணி(?:யில்|க்கு|யி)?)?\s*(?:முதல்|இலிருந்து|லிருந்து|ல\s*இருந்து|இருந்து|"
        r"la\s*irundhu|la\s*irunthu|lendhu|lerndhu|la\s*irundu|irundhu|irunthu)",
        r"\1 to ",
    ),
    (r"மணிக்கு|மணியளவில்|மணி|manikku|manikki|manila|\bmani\b", " oclock "),
    (r"வரைக்கும்|வரை|varaikkum|varaikum|varaiku|varai|\btak\b", " "),
    (r"திங்கள்(?:கிழமை)?", " monday "),
    (r"செவ்வாய்(?:க்கிழமை)?", " tuesday "),
    (r"புதன்(?:கிழமை)?", " wednesday "),
    (r"வியாழன்(?:கிழமை)?", " thursday "),
    (r"வெள்ளி(?:க்கிழமை)?", " friday "),
    (r"சனி(?:க்கிழமை)?", " saturday "),
    (r"ஞாயிறு|ஞாயிற்றுக்கிழமை", " sunday "),
    (r"o'?\s?clock", " oclock "),
    (r"\ba\.m\.?|\bam\b", " am "),
    (r"\bp\.m\.?|\bpm\b", " pm "),
    (r"(\d)\s*(am|pm)\b", r"\1 \2"),
    (r"\bto\s*night\b|\btonite\b", " today night "),
    (r"\bnoon\b", " 12 pm "),
    (r"\bthis\b", " "),
]
_COMPILED = [(re.compile(p, re.IGNORECASE), r) for p, r in _RULES]

_TIME = r"(\d{1,2})(?:[:.](\d{2}))?(?:\s*(am|pm))?(?:\s*oclock)?"
_RANGE_RE = re.compile(
    rf"(?:(?:from|between)\s+)?{_TIME}\s*(?:to|-|–|till|until|upto|up to|and|thru|through)\s*{_TIME}"
)
_SINGLE_RE = re.compile(rf"(?:(at|around|about|by|after|before|since)\s+)?{_TIME}")
_DURATION_RE = re.compile(
    r"\b(?:last|past|previous|in the last|within the last|kadantha)\s+(?:(\d+|one|two|three|four|five|six|"
    r"seven|eight|nine|ten|eleven|twelve|a|an|oru|rendu|moonu)\s+)?(min(?:ute)?s?|hrs?|hours?|days?|weeks?)\b"
)
_DMY_RE = re.compile(r"\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b")
_ISO_RE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
_MONTH_NAMES = "|".join(sorted(MONTHS, key=len, reverse=True))
_DAY_MONTH_RE = re.compile(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?({_MONTH_NAMES})\b")
_MONTH_DAY_RE = re.compile(rf"\b({_MONTH_NAMES})\s+(\d{{1,2}})(?:st|nd|rd|th)?\b")
_ORDINAL_RE = re.compile(r"\b(?:on\s+)?(?:the\s+)?(\d{1,2})(st|nd|rd|th)\b")


@dataclass(frozen=True)
class TimeRange:
    start: datetime  # UTC
    end: datetime  # UTC
    label: str
    explicit: bool = True

    def local(self, tz: str = "Asia/Kolkata") -> tuple[datetime, datetime]:
        z = ZoneInfo(tz)
        return self.start.astimezone(z), self.end.astimezone(z)


def normalise(text: str) -> str:
    s = " " + text.lower() + " "
    s = s.replace("’", "'").replace("–", "-").replace("—", "-")
    for rx, rep in _COMPILED:
        s = rx.sub(rep, s)
    s = re.sub(r"[?!,;]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _num(tok: str | None) -> int:
    if tok is None:
        return 1
    return int(tok) if tok.isdigit() else NUMBER_WORDS.get(tok, 1)


def _fmt(dt: datetime) -> str:
    return dt.strftime("%d %b %H:%M")


def _label(start: datetime, end: datetime, tz: str) -> str:
    z = ZoneInfo(tz)
    a, b = start.astimezone(z), end.astimezone(z)
    abbrev = "IST" if tz == "Asia/Kolkata" else tz
    if a.time() == time(0, 0) and b - a == timedelta(days=1):
        return f"{a.strftime('%d %b')} (full day) {abbrev}"
    if a.date() == b.date() or ((b - a) <= timedelta(hours=24) and b.time() == time(0, 0)):
        return f"{_fmt(a)} – {b.strftime('%H:%M')} {abbrev}"
    return f"{_fmt(a)} – {_fmt(b)} {abbrev}"


def _resolve_hour(h: int, mer: str | None, period: str | None) -> tuple[int, int]:
    """Return (hour 0..23, day_offset) for an hour token in a given context."""
    if mer == "am":
        return (0 if h == 12 else h), 0
    if mer == "pm":
        return (12 if h == 12 else h + 12), 0
    if h >= 13:
        return h % 24, 0
    if period == "night":
        if 7 <= h <= 11:
            return h + 12, 0
        if h == 12:
            return 0, 1
        return h, 1  # 1..6 at night = early hours of the next day
    if period in ("afternoon", "evening"):
        return (h if h == 12 else h + 12), 0
    if period in ("morning", "earlymorning"):
        return (0 if h == 12 and period == "earlymorning" else h), 0
    # no context: business-hours heuristic
    if 1 <= h <= 6:
        return h + 12, 0
    return h, 0


def parse_time_range(text: str, now: datetime, tz: str = "Asia/Kolkata") -> TimeRange | None:
    """Parse a time expression; returns ``None`` when the text contains none."""
    z = ZoneInfo(tz)
    now_l = now.astimezone(z)
    s = normalise(text)

    def done(a: datetime, b: datetime, explicit: bool = True) -> TimeRange:
        if b <= a:
            b = a + timedelta(hours=1)
        return TimeRange(a.astimezone(UTC), b.astimezone(UTC), _label(a, b, tz), explicit)

    def at(d: date, hh: int = 0, mm: int = 0) -> datetime:
        return datetime.combine(d, time(0, 0), tzinfo=z) + timedelta(hours=hh, minutes=mm)

    # 1. relative durations --------------------------------------------------------------
    m = _DURATION_RE.search(s)
    if m:
        n = _num(m.group(1))
        unit = m.group(2)
        delta = (
            timedelta(minutes=n)
            if unit.startswith("min")
            else timedelta(hours=n)
            if unit.startswith("h")
            else timedelta(days=n)
            if unit.startswith("d")
            else timedelta(weeks=n)
        )
        if unit.startswith("week") and m.group(1) is None:
            pass  # "last week" handled below
        else:
            return done(now_l - delta, now_l)

    # 2. weeks / months ------------------------------------------------------------------
    today = now_l.date()
    monday = today - timedelta(days=today.weekday())
    if re.search(r"\blast week\b|\bprevious week\b", s):
        return done(at(monday - timedelta(days=7)), at(monday))
    if re.search(r"\bweek\b", s) and not re.search(r"\blast\b", s):
        return done(at(monday), now_l)
    first = today.replace(day=1)
    if re.search(r"\blast month\b|\bprevious month\b", s):
        prev_first = (first - timedelta(days=1)).replace(day=1)
        return done(at(prev_first), at(first))
    if re.search(r"\bmonth\b", s):
        return done(at(first), now_l)

    # 3. day anchor -----------------------------------------------------------------------
    anchor: date | None = None
    explicit_day = True

    def strip(span: tuple[int, int]) -> None:
        nonlocal s
        s = s[: span[0]] + " " + s[span[1] :]

    if (mi := _ISO_RE.search(s)) is not None:
        try:
            anchor = date(int(mi.group(1)), int(mi.group(2)), int(mi.group(3)))
            strip(mi.span())
        except ValueError:
            anchor = None
    if anchor is None and (md := _DAY_MONTH_RE.search(s) or _MONTH_DAY_RE.search(s)) is not None:
        g1, g2 = md.group(1), md.group(2)
        day_s, mon_s = (g1, g2) if g1.isdigit() else (g2, g1)
        anchor = _past_date(today, MONTHS[mon_s], int(day_s))
        strip(md.span())
    if anchor is None and (mo := _ORDINAL_RE.search(s)) is not None:
        anchor = _past_date(today, today.month, int(mo.group(1)), roll_month=True)
        strip(mo.span())
    if anchor is None:
        if "daybeforeyesterday" in s:
            anchor = today - timedelta(days=2)
        elif "yesterday" in s:
            anchor = today - timedelta(days=1)
        elif "tomorrow" in s:
            anchor = today + timedelta(days=1)
        elif re.search(r"\btoday\b|\bnow\b", s):
            anchor = today
        else:
            for i, wd in enumerate(WEEKDAYS):
                if re.search(rf"\b{wd}\b", s):
                    back = (today.weekday() - i) % 7
                    if re.search(rf"\blast {wd}\b", s) and back == 0:
                        back = 7
                    anchor = today - timedelta(days=back)
                    break
    mdm = _DMY_RE.search(s) if anchor is None else None
    if mdm is not None and re.match(r"\s*(am|pm|oclock)", s[mdm.end() :]) and not mdm.group(3):
        mdm = None
    if anchor is None and mdm is not None:
        d_, mo_ = int(mdm.group(1)), int(mdm.group(2))
        yr = mdm.group(3)
        if 1 <= d_ <= 31 and 1 <= mo_ <= 12:
            if yr:
                y = int(yr) + (2000 if len(yr) == 2 else 0)
                try:
                    anchor = date(y, mo_, d_)
                except ValueError:
                    anchor = None
            else:
                anchor = _past_date(today, mo_, d_)
            if anchor is not None:
                strip(mdm.span())
    if anchor is None:
        explicit_day = False
        anchor = today

    last_night = bool(re.search(r"\blast night\b|\byesterday night\b|\bnight yesterday\b", s))
    if last_night:
        anchor = today - timedelta(days=1)
        explicit_day = True
    period: str | None = None
    for p in ("earlymorning", "morning", "afternoon", "evening", "night"):
        if re.search(rf"\b{p}\b", s):
            period = p
            break
    has_midnight = "midnight" in s

    # 4. clock times ------------------------------------------------------------------------
    rng = _RANGE_RE.search(s)
    if rng:
        h1, m1, mer1, h2, m2, mer2 = rng.groups()
        a_h, b_h = int(h1), int(h2)
        if a_h <= 24 and b_h <= 24:
            a_m, b_m = int(m1 or 0), int(m2 or 0)
            if mer1 is None and mer2 is not None and a_h <= 12:
                # "2 to 4 pm" -> both pm; "11 to 1 pm" -> 11 am
                cand, _ = _resolve_hour(a_h, mer2, None)
                eh, _ = _resolve_hour(b_h, mer2, None)
                mer1 = mer2 if cand <= eh else ("am" if mer2 == "pm" else "pm")
            sh, sday = _resolve_hour(a_h, mer1, period)
            start = at(anchor + timedelta(days=sday), sh, a_m)
            if mer2 is None and mer1 is not None and b_h <= 12:
                eh, eday = _resolve_hour(b_h, mer1, None)
            else:
                eh, eday = _resolve_hour(b_h, mer2, period)
            end = at(anchor + timedelta(days=eday), eh, b_m)
            while end <= start:
                end += timedelta(hours=12)
            if not explicit_day and start > now_l:
                start, end = start - timedelta(days=1), end - timedelta(days=1)
            return done(start, end)

    for sm in _SINGLE_RE.finditer(s):
        prep, hh, mm, mer = sm.group(1), sm.group(2), sm.group(3), sm.group(4)
        token = sm.group(0)
        marked = mer is not None or mm is not None or "oclock" in token or prep is not None
        h = int(hh)
        if not marked and period is None:
            continue
        if h > 24 or (mm is not None and int(mm) > 59):
            continue
        if not marked:
            # bare number only counts if adjacent to the period word, e.g. "night 11" / "11 night"
            before, after = s[: sm.start()].rstrip(), s[sm.end() :].lstrip()
            if not (before.endswith(str(period)) or after.startswith(str(period))):
                continue
        hour, dayoff = _resolve_hour(h, mer, period)
        t = at(anchor + timedelta(days=dayoff), hour, int(mm or 0))
        if not explicit_day and t > now_l:
            t -= timedelta(days=1)
        if prep == "after" or prep == "since":
            end = now_l if t < now_l else t + timedelta(hours=4)
            return done(t, end)
        if prep == "before":
            return done(at(t.date()), t)
        if prep in ("around", "about"):
            return done(t - timedelta(minutes=30), t + timedelta(minutes=30))
        if mm is None or int(mm) == 0:
            return done(t, t + timedelta(hours=1))
        return done(t - timedelta(minutes=15), t + timedelta(minutes=15))

    # 5. periods ----------------------------------------------------------------------------
    if has_midnight:
        base = (
            at(anchor + timedelta(days=1)) if (explicit_day and anchor != today) or last_night else at(today)
        )
        return done(base - timedelta(minutes=30), base + timedelta(minutes=30))
    if period is not None:
        ps, pe = PERIODS[period]
        start = at(anchor, ps)
        end = at(anchor, pe)
        if period == "night" and not explicit_day and start > now_l:
            start, end = start - timedelta(days=1), end - timedelta(days=1)
        if not explicit_day and start > now_l:
            start, end = start - timedelta(days=1), end - timedelta(days=1)
        if start <= now_l < end:
            end = now_l
        return done(start, end)

    if explicit_day:
        start = at(anchor)
        end = at(anchor + timedelta(days=1))
        if start <= now_l < end:
            end = now_l
        return done(start, end)
    return None


def _past_date(today: date, month: int, day: int, roll_month: bool = False) -> date | None:
    """Most recent date (<= today) with the given month/day."""
    try:
        if roll_month:
            cand = today.replace(day=day)
            if cand > today:
                prev = today.replace(day=1) - timedelta(days=1)
                cand = prev.replace(day=min(day, 28 if prev.month == 2 else 30 if day > 30 else day))
            return cand
        cand = date(today.year, month, day)
        if cand > today:
            cand = date(today.year - 1, month, day)
        return cand
    except ValueError:
        return None


def default_range(now: datetime, hours: int = 24) -> TimeRange:
    return TimeRange(now - timedelta(hours=hours), now, f"last {hours} hours", explicit=False)
