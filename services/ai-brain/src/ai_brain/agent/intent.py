"""Deterministic keyword intent router (en / ta / Tanglish).

Used by the offline FakeLLM (evals/tests) and by the rules-based last-resort provider when every
LLM is down or the tenant budget is exhausted (A01/A02 degrade path).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

_FLAGS = re.IGNORECASE


def _rx(*words: str) -> re.Pattern[str]:
    return re.compile("|".join(words), _FLAGS)


ACK = _rx(
    r"\back\b",
    r"acknowledg",
    r"mark (?:it |alert )?(?:as )?(?:ok|false|real)",
    r"false alarm",
    r"சரி\s*செய்",
    r"ஏற்றுக்கொள்",
    r"ok pannu",
    r"sari pannu",
    r"\bresolve",
    r"\bclose (?:the )?alert",
)
CLIP = _rx(
    r"\bclip",
    r"\bvideo",
    r"footage",
    r"recording",
    r"காணொளி",
    r"வீடியோ",
    r"கிளிப்",
    r"anuppu.*video",
    r"video.*(?:anuppu|kaattu|kaatu)",
)
ATTEND = _rx(
    r"attendance",
    r"came to work",
    r"\bpresent\b",
    r"absent",
    r"\blate\b.*staff",
    r"staff.*\blate\b",
    r"வருகை",
    r"varugai",
    r"யார் வந்தா",
    r"vela(?:i)?kku vand",
)
VEHICLE = _rx(
    r"\btrucks?\b",
    r"lorr(?:y|ies)",
    r"vehicles?",
    r"number plate",
    r"\bplates?\b",
    r"லாரி",
    r"வாகன",
    r"வண்டி",
    r"\bvandi",
    r"laari",
    r"\b[A-Z]{2}\s?\d{1,2}\s?[A-Z]{1,3}\s?\d{3,4}\b",
)
DOCK = _rx(r"\bdock", r"loading", r"unloading", r"turnaround", r"டாக்", r"ஏற்றுதல்", r"இறக்குதல்")
FOOT = _rx(
    r"footfall",
    r"how many (?:customers|visitors|people)",
    r"visitors",
    r"walk[- ]?ins?",
    r"walk[- ]?outs?",
    r"conversion",
    r"\bsales\b",
    r"வாடிக்கையாளர்கள் எத்தனை",
    r"வருகையாளர்",
    r"customers? evlo",
    r"evlo (?:customers?|per)",
    r"எத்தனை பேர் வந்",
)
CAMERA = _rx(
    r"cameras?\b.*(?:status|working|online|offline|down)",
    r"(?:status|working|online|offline).*cameras?",
    r"camera status",
    r"கேமரா.*(?:இயங்|வேலை|நிலை)",
    r"camera.*(?:velai|work aagala|odala)",
)
ALERTS = _rx(r"\balerts?\b", r"\balarms?\b", r"எச்சரிக்கை", r"alert enna", r"pending alerts?")
OVERVIEW = _rx(
    r"overview",
    r"how is (?:my|the) (?:shop|store|site|warehouse)",
    r"everything (?:ok|fine|alright)",
    r"site status",
    r"எல்லாம் சரியா",
    r"kadai epdi",
    r"ellam ok(?:a|va)?",
)
SUMMARY = _rx(
    r"summar",
    r"\breport\b",
    r"what happened",
    r"anything (?:happen|unusual|wrong)",
    r"என்ன நடந்த",
    r"சுருக்க",
    r"enna nadan?th",
    r"enna aach",
    r"edhavadhu nadan?th",
)
GREETING = _rx(r"^\s*(?:hi|hello|hey|vanakkam|வணக்கம்|good (?:morning|evening))\W*$")

RULE_HINTS: list[tuple[re.Pattern[str], list[str]]] = [
    (_rx(r"locker", r"\bsafe\b", r"vault", r"லாக்கர்", r"பெட்டக"), ["jewellery.security.safe_opening"]),
    (
        _rx(
            r"left alone",
            r"unattended",
            r"alone",
            r"no staff",
            r"nobody at",
            r"தனியாக",
            r"ஊழியர் இல்லை",
            r"thaniya",
        ),
        ["jewellery.counter.counter_unattended", "jewellery.counter.customer_alone_with_tray"],
    ),
    (
        _rx(r"\btray", r"தட்டு"),
        [
            "jewellery.counter.tray_out_too_long",
            "jewellery.counter.tray_count_mismatch",
            "jewellery.counter.customer_alone_with_tray",
        ],
    ),
    (
        _rx(r"\bmask", r"helmet", r"covered face", r"burqa", r"முகமூடி", r"ஹெல்மெட்"),
        ["jewellery.security.covered_face_entry"],
    ),
    (
        _rx(
            r"intru",
            r"break[- ]?in",
            r"thief",
            r"theft",
            r"robber",
            r"robbed",
            r"burglar",
            r"after[- ]hours",
            r"ஊடுருவ",
            r"திருட",
            r"கொள்ளை",
        ),
        ["jewellery.security.after_hours_intrusion", "logistics.safety.after_hours_intrusion"],
    ),
    (_rx(r"\bfire\b", r"smoke", r"தீ(?=\s|$|\?)", r"புகை", r"\bthee\b"), ["logistics.safety.fire_smoke"]),
    (_rx(r"phone", r"mobile", r"கைபேசி", r"செல்போன்"), ["jewellery.staff.phone_use_at_counter"]),
    (_rx(r"tamper", r"camera (?:covered|blocked|moved)", r"மறைப்பு"), ["platform.health.camera_tamper"]),
    (_rx(r"forklift"), ["logistics.safety.forklift_near_miss"]),
    (_rx(r"\bppe\b", r"vest", r"safety helmet"), ["logistics.safety.ppe_violation"]),
    (_rx(r"crowd", r"கூட்டம்"), ["jewellery.security.crowd_distraction"]),
]
_PLATE = re.compile(r"\b([A-Z]{2})\s?(\d{1,2})\s?([A-Z]{1,3})\s?(\d{3,4})\b")
_REF = re.compile(r"#?\b([0-9a-f]{8})\b", re.IGNORECASE)
_CAMERA_NO = re.compile(r"(?:camera|cam|counter|கேமரா|கவுண்டர்)\s*(\d{1,2})", re.IGNORECASE)


@dataclass
class Intent:
    tool: str | None
    args: dict[str, Any] = field(default_factory=dict)
    reason: str = ""


def rule_hints(text: str) -> list[str]:
    out: list[str] = []
    for rx, prefixes in RULE_HINTS:
        if rx.search(text):
            out.extend(p for p in prefixes if p not in out)
    return out


def classify(text: str, range_hours: float | None = None) -> Intent:
    t = text.strip()
    if GREETING.search(t):
        return Intent(None, reason="greeting")
    ref = _REF.search(t)
    if ACK.search(t) and ref:
        action = (
            "false_alarm"
            if re.search(r"false|தவறு", t, _FLAGS)
            else (
                "real_incident"
                if re.search(r"real|உண்மை", t, _FLAGS)
                else ("resolve" if re.search(r"resolve|close", t, _FLAGS) else "ack")
            )
        )
        return Intent(
            "ack_alert", {"alert_ref": ref.group(1).lower(), "action": action, "confirm": True}, "ack"
        )
    if CLIP.search(t):
        if ref:
            return Intent("get_clip", {"event_ref": ref.group(1).lower()}, "clip_ref")
        return Intent("search_events", _search_args(t), "clip_needs_event")
    if ATTEND.search(t):
        return Intent("attendance_report", {}, "attendance")
    if DOCK.search(t):
        return Intent("dock_report", {}, "dock")
    if VEHICLE.search(t):
        args: dict[str, Any] = {}
        m = _PLATE.search(t.upper())
        if m:
            args["plate"] = "".join(m.groups())
        if re.search(r"still|on site|inside|உள்ளே", t, _FLAGS):
            args["only_on_site"] = True
        return Intent("vehicle_log", args, "vehicle")
    if FOOT.search(t):
        return Intent("sales_footfall_report", {}, "footfall")
    if CAMERA.search(t):
        return Intent(
            "camera_status",
            {"only_problems": bool(re.search(r"offline|down|not working|odala", t, _FLAGS))},
            "camera",
        )
    if ALERTS.search(t) and not rule_hints(t):
        return Intent(
            "list_alerts", {"status": "all" if re.search(r"\ball\b", t, _FLAGS) else "open"}, "alerts"
        )
    hints = rule_hints(t)
    if hints:
        return Intent("search_events", _search_args(t, hints), "rule_hint")
    if OVERVIEW.search(t):
        return Intent("site_overview", {}, "overview")
    if SUMMARY.search(t):
        if range_hours is not None and range_hours <= 6:
            return Intent("search_events", _search_args(t), "what_happened_short")
        return Intent("summarize_period", {}, "summary")
    return Intent("search_events", _search_args(t), "default")


def _search_args(t: str, hints: list[str] | None = None) -> dict[str, Any]:
    args: dict[str, Any] = {"query": t[:200]}
    if hints:
        args["rule_prefix"] = hints[:6]
    return args
