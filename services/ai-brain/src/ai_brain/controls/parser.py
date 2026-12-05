"""Deterministic parser for WhatsApp control commands and alert-button payloads (BL-04).

Commands are recognised only when they are imperative (questions such as "was the shop armed?" go
to the assistant). Tamil script and Tanglish are first normalised to canonical English tokens with
the same rules as the time parser (P14), then matched. Nothing here touches tenant scope: camera,
rule and site hints are free text resolved later *inside* the caller's tenant (A03).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Literal

from ai_brain.nlp.timeparse import MONTHS, NUMBER_WORDS, normalise

ControlKind = Literal[
    "arm",
    "disarm",
    "extend_hours",
    "holiday",
    "snooze_camera",
    "snooze_rule",
    "mute_site",
    "unmute_site",
    "status",
    "talkdown",
    "call",
    "confirm_yes",
    "confirm_no",
]
ButtonKind = Literal[
    "snooze_camera",
    "snooze_rule_today",
    "call",
    "talkdown",
    "confirm",
    "cancel",
    "duty_ok",
    "closing_ok",
    "closing_issue",
    "arm_site",
    "ack",
    "false_alarm",
    "real_incident",
    "resolve",
    "escalate",
]

_I = re.IGNORECASE
_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
_TOKEN = r"[A-Za-z0-9_-]{8,64}"  # noqa: S105 - regex, not a secret

# Button payload grammar (contracts/additions/ai-brain.md §2). The gateway handles ACK/FALSE/REAL/
# ESC/RES itself; everything else reaches ai-brain as chat.inbound type=button / interactive.
_BUTTONS: list[tuple[re.Pattern[str], ButtonKind, int | None]] = [
    (re.compile(rf"^SNZ30:({_UUID})$"), "snooze_camera", 30),
    (re.compile(rf"^SNZ2H:({_UUID})$"), "snooze_camera", 120),
    (re.compile(rf"^SNZDAY:({_UUID})$"), "snooze_rule_today", None),
    (re.compile(rf"^CALL:({_UUID})$"), "call", None),
    (re.compile(rf"^TALK:({_UUID})$"), "talkdown", None),
    (re.compile(rf"^CONFIRM:({_TOKEN})$"), "confirm", None),
    (re.compile(rf"^CANCEL:({_TOKEN})$"), "cancel", None),
    (re.compile(rf"^WCHK:({_UUID})$"), "duty_ok", None),
    (re.compile(rf"^CLOK:({_UUID})$"), "closing_ok", None),
    (re.compile(rf"^CLISSUE:({_UUID})$"), "closing_issue", None),
    (re.compile(rf"^ARM:({_UUID})$"), "arm_site", None),
    (re.compile(rf"^(?:ACK|ack):({_UUID})$"), "ack", None),
    (re.compile(rf"^(?:FALSE|false_alarm):({_UUID})$"), "false_alarm", None),
    (re.compile(rf"^(?:REAL|real_incident):({_UUID})$"), "real_incident", None),
    (re.compile(rf"^(?:RES|resolve):({_UUID})$"), "resolve", None),
    (re.compile(rf"^(?:ESC|escalate):({_UUID})$"), "escalate", None),
]


@dataclass(frozen=True)
class ButtonAction:
    kind: ButtonKind
    ref: str  # alert id, check id, site id or confirmation token
    minutes: int | None = None


def parse_button(payload: str | None) -> ButtonAction | None:
    if not payload:
        return None
    p = payload.strip()
    for rx, kind, minutes in _BUTTONS:
        m = rx.match(p)
        if m:
            ref = m.group(1)
            return ButtonAction(kind, ref.lower() if kind not in ("confirm", "cancel") else ref, minutes)
    return None


@dataclass
class ControlIntent:
    kind: ControlKind
    camera_hint: str | None = None
    rule_hint: str | None = None
    site_hint: str | None = None
    duration_min: int | None = None
    until_today: bool = False  # "for today" / "rest of the day"
    close_at: time | None = None  # extend_hours: new closing time (local)
    on_date: date | None = None  # extend_hours: the day (default today)
    dates: list[date] = field(default_factory=list)  # holiday dates (local)
    occasion: str | None = None  # "Deepavali", "wedding" ...
    raw: str = ""
    missing: list[str] = field(default_factory=list)  # slots the user must still give


# --------------------------------------------------------------------------- vocabulary
_QUESTION = re.compile(
    r"\?\s*$|^\s*(?:was|were|is|are|did|does|do|has|have|who|what|when|why|how|which|whether)\b"
    r"|\b(?:enna|ennachu|eppo|yaar|yaaru|evlo)\b|என்ன|எப்போது|யார்|ஏன்",
    _I,
)
_YES = re.compile(
    r"^\s*(?:yes|y|yeah|yep|ok(?:ay)?\s*(?:do it|confirm)?|confirm(?:ed)?|sure|do it|go ahead|ஆம்|ஆமா|ஆமாம்|"
    r"சரி|செய்|aama|aamam|aam|seri|sari|pannu|panunga)\s*[.!✅👍]*\s*$",
    _I,
)
_NO = re.compile(
    r"^\s*(?:no|n|nope|cancel|stop|don'?t|வேண்டாம்|இல்லை|வேணாம்|venam|vendam|illa|illai|cancel pannu)"
    r"\s*[.!❌]*\s*$",
    _I,
)
_STATUS = re.compile(
    r"^\s*(?:status|site status|shop status|நிலை|நிலவரம்|என்ன நிலைமை|nilai|nilaimai|enna nilaimai|status (?:enna|sollu|please)|"
    r"(?:shop|kadai|கடை) status)\s*[.!?]*\s*$",
    _I,
)
# Tamil vowel signs / virama are not ``\w`` in ``re``, so ``\b`` fails after Tamil words; use explicit
# boundaries that treat the Tamil block as word characters.
_WB_L = r"(?<![\w\u0B80-\u0BFF])"
_WB_R = r"(?![\w\u0B80-\u0BFF])"
_ARM = re.compile(
    _WB_L
    + r"(?:arm|re-?arm|activate (?:the )?(?:alarm|security)|(?:alarm|security) on|turn on (?:the )?(?:alarm|security)|"
    r"ஆர்ம்|அலாரம் (?:ஆன்|போடு|வை)|பாதுகாப்பு (?:ஆன்|இயக்கு)|arm pannu|alarm on pannu|security on pannu|alarm podu)"
    + _WB_R,
    _I,
)
_DISARM = re.compile(
    _WB_L
    + r"(?:dis-?arm|deactivate (?:the )?(?:alarm|security)|(?:alarm|security) off|turn off (?:the )?(?:alarm|security)|"
    r"டிஸ்ஆர்ம்|அலாரம் (?:ஆஃப்|நிறுத்து)|பாதுகாப்பு (?:ஆஃப்|நிறுத்து)|disarm pannu|alarm off pannu)" + _WB_R,
    _I,
)
_EXTEND = re.compile(
    r"\b(?:open (?:till|until|upto|up to)|(?:open|opened|closing|close|closes)\s+(?:late|at)|late closing|"
    r"extend (?:the )?(?:hours|closing|timing)|working (?:till|until))\b"
    r"|திறந்திருக்கும்|திறந்து இருக்கும்|மூடுவோம்|varai open|varaikkum open|varaikum open|open irukkum|open irukum|"
    r"late ah close|lateaa close",
    _I,
)
_HOLIDAY = re.compile(
    r"\b(?:holiday|holidays|closed (?:on|for|tomorrow|today)|shop (?:is )?closed|leave (?:on|tomorrow|today)|"
    r"(?:tomorrow|today) (?:is )?(?:a )?(?:holiday|leave)|kadai leave|leave day|vacation)\b"
    r"|விடுமுறை|லீவு|கடை மூடியிருக்கும்|கடை மூடி இருக்கும்|கடை இல்லை",
    _I,
)
_SNOOZE = re.compile(
    r"\b(?:snooze|silence|quiet|pause (?:alerts?|alarms?)|mute (?:cam(?:era)?|alerts? (?:for|from) cam(?:era)?)|"
    r"stop (?:alerts?|alarms?) (?:for|from|on))\b"
    r"|நிறுத்தி வை|நிறுத்து|அமைதி|niruthu|niruthi vai|alert venam|alerts venam|snooze pannu",
    _I,
)
_MUTE = re.compile(
    r"\b(?:mute (?:all|everything|the (?:site|shop)|site|shop|all alerts|alerts)|mute|stop all (?:alerts|alarms))\b"
    r"|எல்லா எச்சரிக்கை(?:களையும்)? நிறுத்து|mute pannu|ellam mute",
    _I,
)
_UNMUTE = re.compile(
    r"\b(?:unmute|resume (?:alerts|alarms)|alerts? (?:back )?on|start alerts)\b|மீண்டும் எச்சரிக்கை|unmute pannu",
    _I,
)
_TALKDOWN = re.compile(
    r"\b(?:siren|sound (?:the )?alarm|play (?:the )?(?:warning|siren|announcement)|talk ?down|warn (?:him|them|her)|"
    r"hooter|strobe)\b|சைரன்|எச்சரிக்கை ஒலி|அலாரம் அடி|siren podu|alarm adi",
    _I,
)
_CALL = re.compile(r"^\s*(?:call (?:me|police|the police|someone)|அழை|call pannu)\b", _I)

_CAM = re.compile(
    r"(?:\bcamera\b|\bcam\b|கேமரா)\s*(?:no\.?\s*|number\s*|#)?([0-9]{1,3}|[A-Za-z][\w .-]{1,30}?)"
    r"(?=\s+(?:for|till|until|today|alerts?|ah?|ai|ku|kku|ஐ|\d)\b|[.,!]|$)",
    _I,
)
_CAM_NAMED = re.compile(
    r"\b(entrance|counter\s*\d+|locker(?: room)?|gate(?:\s*\d+)?|dock\s*\d+|yard|office|back office|parking)\b",
    _I,
)
_RULE_WORDS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(?:phone|mobile)\b|கைபேசி", _I), "phone"),
    (re.compile(r"\b(?:unattended|counter (?:empty|alone))\b|ஆள் இல்லை", _I), "unattended"),
    (re.compile(r"\btray\b|தட்டு", _I), "tray"),
    (re.compile(r"\b(?:crowd|footfall)\b|கூட்டம்", _I), "crowd"),
    (re.compile(r"\b(?:loiter|loitering)\b", _I), "loiter"),
    (re.compile(r"\b(?:ppe|vest|helmet)\b", _I), "ppe"),
    (re.compile(r"\b(?:intrusion|motion|person)\b|ஊடுருவல்", _I), "intrusion"),
    (re.compile(r"\b(?:fire|smoke)\b|தீ|புகை", _I), "fire"),
    (re.compile(r"\b(?:tamper)\b", _I), "tamper"),
    (re.compile(r"\b(?:safe|locker)\b|லாக்கர்", _I), "safe"),
]
_DURATION = re.compile(
    r"(\d{1,3}|\b(?:half|an?|one|two|three|four|five|six|eight|ten|twelve|oru|rendu|moonu|naalu|anju)\b)\s*"
    r"(minutes?|mins?|m|hours?|hrs?|h|nimisham|nimidam|nimish|mani\s*neram|நிமிட\w*|மணி\s*நேர\w*)(?!\w)",
    _I,
)
_HALF_HOUR = re.compile(r"half an hour|அரை மணி|arai mani", _I)
_TODAY = re.compile(r"\b(?:today|for the day|rest of (?:the )?day|till tonight|whole day)\b", _I)
_UNTIL_TIME = re.compile(
    r"\b(?:till|until|upto|up to|by|at|to)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(?:oclock)?", _I
)
_OCCASION = re.compile(
    r"\b(deepavali|diwali|pongal|christmas|ramzan|ramadan|bakrid|new year|ayudha pooja|ayudha puja|"
    r"vinayagar chathurthi|karthigai deepam|wedding|marriage|function|family function|strike|bandh|election)\b"
    r"|தீபாவளி|பொங்கல்|கல்யாணம்|திருமணம்|விழா",
    _I,
)
_DMONTH = re.compile(
    r"\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:of\s+)?(" + "|".join(sorted(MONTHS, key=len, reverse=True)) + r")\b",
    _I,
)
_MONTHD = re.compile(
    r"\b(" + "|".join(sorted(MONTHS, key=len, reverse=True)) + r")\s+(\d{1,2})(?:st|nd|rd|th)?\b", _I
)
_DMY = re.compile(r"\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b")
_RANGE_WORD = re.compile(r"\b(?:to|till|until|-|–)\b|\s[-–]\s", _I)

MAX_SNOOZE_MIN = 24 * 60
MAX_MUTE_MIN = 12 * 60
MAX_HOLIDAY_DAYS = 15


def _num(tok: str) -> int:
    t = tok.lower()
    if t.isdigit():
        return int(t)
    if t == "half":
        return 0
    return NUMBER_WORDS.get(t, 1)


def parse_duration_min(text: str) -> int | None:
    if _HALF_HOUR.search(text):
        return 30
    m = _DURATION.search(text)
    if not m:
        return None
    n, unit = _num(m.group(1)), m.group(2).lower()
    if unit.startswith(("h", "mani", "மணி")):
        return 30 if m.group(1).lower() == "half" else n * 60
    return n


def _clock(h: int, mi: int, mer: str | None, evening_bias: bool) -> time | None:
    if mer:
        mer = mer.lower()
        if mer == "pm" and h < 12:
            h += 12
        if mer == "am" and h == 12:
            h = 0
    elif evening_bias and 1 <= h <= 11:
        h += 12  # "open till 10" -> 22:00 for a shop closing time
    if not (0 <= h <= 23 and 0 <= mi <= 59):
        return None
    return time(h, mi)


def _dates(norm: str, today: date) -> list[date]:
    found: list[date] = []

    def add(d: date | None) -> None:
        if d is not None and d not in found:
            found.append(d)

    def mk(day: int, month: int, year: int | None = None) -> date | None:
        y = year or today.year
        try:
            d = date(y, month, day)
        except ValueError:
            return None
        if year is None and d < today - timedelta(days=1):
            try:
                d = date(y + 1, month, day)  # "5 Jan" said in December = next January
            except ValueError:
                return None
        return d

    for m in _DMONTH.finditer(norm):
        add(mk(int(m.group(1)), MONTHS[m.group(2).lower()]))
    for m in _MONTHD.finditer(norm):
        add(mk(int(m.group(2)), MONTHS[m.group(1).lower()]))
    for m in _DMY.finditer(norm):
        yr = m.group(3)
        year = (2000 + int(yr) if len(yr) == 2 else int(yr)) if yr else None
        add(mk(int(m.group(1)), int(m.group(2)), year))
    if re.search(r"\btomorrow\b", norm):
        add(today + timedelta(days=1))
    if re.search(r"\btoday\b", norm) and not found:
        add(today)
    found.sort()
    # "from 31 Oct to 2 Nov": expand an explicit two-date range
    if len(found) == 2 and _RANGE_WORD.search(norm):
        span = (found[1] - found[0]).days
        if 0 < span < MAX_HOLIDAY_DAYS:
            found = [found[0] + timedelta(days=i) for i in range(span + 1)]
    return found[:MAX_HOLIDAY_DAYS]


def _camera_hint(text: str) -> str | None:
    m = _CAM.search(text)
    if m:
        hint = m.group(1).strip(" .")
        first = (hint.lower().split() or [""])[0]
        if first not in ("for", "till", "until", "today", "alerts", "alert", "ah", "a"):
            return hint
    m2 = _CAM_NAMED.search(text)
    return m2.group(1).strip() if m2 else None


def _rule_hint(text: str) -> str | None:
    for rx, key in _RULE_WORDS:
        if rx.search(text):
            return key
    return None


def parse_control(text: str, now_local: datetime) -> ControlIntent | None:
    """Return a control intent for imperative commands, ``None`` for anything else."""
    raw = (text or "").strip()
    if not raw or len(raw) > 300:
        return None
    if _YES.match(raw):
        return ControlIntent("confirm_yes", raw=raw)
    if _NO.match(raw):
        return ControlIntent("confirm_no", raw=raw)
    if _STATUS.match(raw):
        return ControlIntent("status", raw=raw)
    if _QUESTION.search(raw):
        return None
    norm = normalise(raw)
    today = now_local.date()
    if _CALL.search(raw):
        return ControlIntent("call", raw=raw)
    if _TALKDOWN.search(raw):
        return ControlIntent("talkdown", camera_hint=_camera_hint(raw), raw=raw)
    if _UNMUTE.search(raw):
        return ControlIntent("unmute_site", raw=raw)
    if _DISARM.search(raw):
        return ControlIntent("disarm", raw=raw, duration_min=parse_duration_min(norm))
    if _ARM.search(raw):
        return ControlIntent("arm", raw=raw)
    if _EXTEND.search(raw) or (
        re.search(r"\bopen\b", norm, _I) and re.search(r"\b(?:till|until)\b", norm, _I)
    ):
        intent = ControlIntent("extend_hours", raw=raw, on_date=today)
        if re.search(r"\btomorrow\b", norm):
            intent.on_date = today + timedelta(days=1)
        best: time | None = None
        for m in _UNTIL_TIME.finditer(norm):
            if not m.group(1):
                continue
            if not (
                m.group(2)
                or m.group(3)
                or re.search(r"(?:till|until|upto|up to|by|at|to)\s*$", norm[: m.start(1)])
                or "oclock" in norm[m.end(1) : m.end(1) + 9]
            ):
                continue
            t = _clock(int(m.group(1)), int(m.group(2) or 0), m.group(3), evening_bias=True)
            if t is not None:
                best = t
        intent.close_at = best
        if best is None:
            intent.missing.append("close_at")
        return intent
    if _HOLIDAY.search(raw) or _HOLIDAY.search(norm):
        occ = _OCCASION.search(raw)
        intent = ControlIntent(
            "holiday", raw=raw, occasion=occ.group(0) if occ else None, dates=_dates(norm, today)
        )
        if not intent.dates:
            intent.missing.append("dates")
        return intent
    if _SNOOZE.search(raw) or _SNOOZE.search(norm):
        cam = _camera_hint(raw)
        rule = _rule_hint(raw)
        dur = parse_duration_min(norm)
        until_today = bool(_TODAY.search(norm)) and dur is None
        if cam:
            intent = ControlIntent(
                "snooze_camera",
                camera_hint=cam,
                rule_hint=rule,
                duration_min=dur,
                until_today=until_today,
                raw=raw,
            )
        elif rule:
            intent = ControlIntent(
                "snooze_rule", rule_hint=rule, duration_min=dur, until_today=until_today, raw=raw
            )
        else:
            intent = ControlIntent("snooze_camera", duration_min=dur, until_today=until_today, raw=raw)
            intent.missing.append("camera")
        if dur is None and not until_today:
            intent.missing.append("duration")
        return intent
    if _MUTE.search(raw) or _MUTE.search(norm):
        dur = parse_duration_min(norm)
        intent = ControlIntent("mute_site", duration_min=dur, until_today=bool(_TODAY.search(norm)), raw=raw)
        if dur is None and not intent.until_today:
            intent.missing.append("duration")
        return intent
    return None
