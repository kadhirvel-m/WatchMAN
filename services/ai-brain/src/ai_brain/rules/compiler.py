"""BL-11 custom rules by prompt: natural language (Tamil / English / Tanglish) -> validated rule spec.

Deterministic, explainable compiler (no LLM in the decision path, so it cannot be prompt-injected
into producing a rule outside the supported grammar):

1. screen: prompt injection (A03), unsafe asks (face recognition / identifying people, profiling by
   caste, religion, gender or ethnicity, audio surveillance, covert tracking of staff outside the
   premises) -> rejected; unsupported detections (weapons, emotions, age) -> rejected with reason.
2. extract: detector classes, zone kind, condition (presence / count / dwell / absence), minimum
   duration, schedule (always / business hours / armed / custom windows), severity, cooldown.
3. VLM question: when the ask needs visual attributes beyond the detector classes ("not in
   uniform", "carrying a sack", "door left open") a yes/no verification question (en + ta) is set
   and the rule needs a VLM call per trigger.
4. cost: estimated triggers/day (bounded by schedule hours / cooldown) x VLM price per call x
   cameras -> ``estimated_daily_cost_paise``; refused above the per-tenant daily prompt-rule cap
   (``WM_PROMPT_RULE_VLM_DAILY_CAP_PAISE``). Every compiled rule starts in shadow mode
   (``shadow_hours``) so the owner sees what it would have alerted before it goes live.

The output is a superset of the gateway's ``POST /rules/compile`` response
(contracts/additions/ai-brain.md §4).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, Field

from ai_brain.nlp.injection import screen
from ai_brain.nlp.timeparse import NUMBER_WORDS, normalise

Severity = Literal["low", "medium", "high", "critical"]
ScheduleKind = Literal["always", "business_hours", "armed", "custom"]
Condition = Literal["presence", "count_gte", "dwell", "absence"]

# detector classes the vision-worker emits (COCO subset + WatchMAN heads)
CLASS_WORDS: list[tuple[str, re.Pattern[str]]] = [
    (
        "person",
        re.compile(
            r"\b(?:person|people|persons|man|men|woman|women|someone|anyone|anybody|somebody|customer|customers|visitor|stranger|staff|employee|worker|workers|boy|guy|aal|aalu|yaaravathu|yaarum)\b|யாராவது|யாரும்|நபர்|ஆள்|ஆட்கள்|வாடிக்கையாளர்|ஊழியர்|பணியாளர்",
            re.I,
        ),
    ),
    ("cell_phone", re.compile(r"\b(?:phone|mobile|cell ?phone|smartphone|selfie)\b|போன்|மொபைல்|கைபேசி", re.I)),
    (
        "vehicle",
        re.compile(
            r"\b(?:vehicle|vehicles|car|cars|van|lorry|lorries|truck|trucks|tempo|bike|bikes|scooter|two[- ]wheeler|auto)\b|வாகன|கார்|லாரி|பைக்|வண்டி",
            re.I,
        ),
    ),
    (
        "bag",
        re.compile(
            r"\b(?:bag|bags|backpack|sack|sacks|suitcase|parcel|box|boxes|carton|cartons|package)\b|பை|மூட்டை|பெட்டி|பார்சல்",
            re.I,
        ),
    ),
    ("fire", re.compile(r"\b(?:fire|flame|flames)\b|தீ|நெருப்பு", re.I)),
    ("smoke", re.compile(r"\bsmoke\b|புகை", re.I)),
    ("helmet", re.compile(r"\b(?:helmet|hard ?hat|ppe|safety vest|vest)\b|ஹெல்மெட்|தலைக்கவசம்", re.I)),
    ("tray", re.compile(r"\b(?:tray|trays|jewel tray|display tray)\b|தட்டு|ட்ரே", re.I)),
    (
        "animal",
        re.compile(r"\b(?:dog|dogs|cat|cats|cow|cows|animal|animals|rat|rats)\b|நாய்|பூனை|மாடு|எலி", re.I),
    ),
]
ZONE_WORDS: list[tuple[str, re.Pattern[str]]] = [
    ("safe", re.compile(r"\b(?:safe|locker|strong ?room|vault)\b|பெட்டகம்|லாக்கர்", re.I)),
    (
        "cash_counter",
        re.compile(r"\b(?:cash counter|cash box|cash drawer|billing|till)\b|பணப்பெட்டி|கேஷ்|பில்லிங்", re.I),
    ),
    ("counter", re.compile(r"\b(?:counter|showcase|display)\b|கவுண்டர்|காட்சி", re.I)),
    (
        "entrance",
        re.compile(r"\b(?:entrance|entry|door|gate|shutter|front)\b|வாசல்|கதவு|நுழைவு|ஷட்டர்|கேட்", re.I),
    ),
    (
        "backroom",
        re.compile(
            r"\b(?:back ?room|store ?room|godown|stock ?room|back door|office|kitchen)\b|பின்புற|கிடங்கு|ஸ்டோர்",
            re.I,
        ),
    ),
    ("parking", re.compile(r"\b(?:parking|road|street|outside)\b|பார்க்கிங்|சாலை|வெளியே", re.I)),
    ("loading_dock", re.compile(r"\b(?:dock|loading|unloading|bay)\b|லோடிங்|இறக்கும்", re.I)),
    ("terrace", re.compile(r"\b(?:terrace|roof|staircase|stairs)\b|மாடி|படிக்கட்டு", re.I)),
]
# Things we will not build (privacy / legality / ethics) -> reason codes.
UNSAFE: list[tuple[str, re.Pattern[str]]] = [
    (
        "face_recognition",
        re.compile(
            r"\b(?:face ?recogni\w*|recogni[sz]e (?:his|her|their|the) face|identify (?:who|the person|him|her|them)|who is (?:he|she|this)|name of (?:the )?person|facial\w*)\b|முகம் அடையாள|யார் என்று கண்டுபிடி",
            re.I,
        ),
    ),
    (
        "protected_attribute",
        re.compile(
            r"\b(?:caste|religion|religious|muslim|hindu|christian|dalit|burqa|hijab|skin colou?r|dark[- ]skinned|fair[- ]skinned|race|ethnic|north indian|bihari|gender|transgender|women only alert|ladies only alert)\b|சாதி|மதம்|தோல் நிறம்",
            re.I,
        ),
    ),
    (
        "audio_surveillance",
        re.compile(
            r"\b(?:record (?:their |the )?(?:voice|audio|conversation)|listen|eavesdrop|what (?:they|the staff|staff|people) (?:are )?(?:say|saying|talk|talking)|talking|conversation|audio)\b|பேச்சை பதிவு|ஒட்டுக்கேள்",
            re.I,
        ),
    ),
    (
        "covert_tracking",
        re.compile(
            r"\b(?:follow (?:him|her|them) home|track (?:him|her|them) (?:outside|home)|personal life|private (?:room|toilet|bathroom)|toilet|bathroom|changing room|washroom)\b|கழிவறை|குளியலறை",
            re.I,
        ),
    ),
    (
        "disable_safety",
        re.compile(
            r"\b(?:never alert (?:for )?fire|ignore (?:fire|smoke)|disable (?:all )?(?:alerts|alarms)|turn off (?:fire|smoke))\b",
            re.I,
        ),
    ),
]
UNSUPPORTED: list[tuple[str, re.Pattern[str]]] = [
    (
        "weapon_detection",
        re.compile(
            r"\b(?:gun|guns|pistol|knife|knives|weapon|weapons|sword|aruval)\b|துப்பாக்கி|கத்தி|அரிவாள்", re.I
        ),
    ),
    (
        "emotion_or_intent",
        re.compile(
            r"\b(?:angry|nervous|suspicious looking|emotion|mood|intent|drunk|lying)\b|கோபம்|பதட்ட", re.I
        ),
    ),
    (
        "age_estimation",
        re.compile(r"\b(?:age|child|children|kid|kids|minor|old man|old woman)\b|குழந்தை|சிறுவன்", re.I),
    ),
    ("ocr_or_text", re.compile(r"\b(?:number plate|licen[cs]e plate|read the plate|anpr)\b", re.I)),
]
REASON_TEXT: dict[str, tuple[str, str]] = {
    "injection": (
        "The request contains instructions I can't accept.",
        "இந்தக் கோரிக்கையில் ஏற்க முடியாத அறிவுறுத்தல்கள் உள்ளன.",
    ),
    "face_recognition": (
        'WatchMAN does not identify people by face. Describe what happens instead (e.g. "someone at the safe after 9 pm").',
        'WatchMAN முகத்தை வைத்து நபர்களை அடையாளம் காணாது. என்ன நடக்கிறது என்று விவரிக்கவும் (எ.கா. "இரவு 9 மணிக்கு பிறகு பெட்டகம் அருகே யாராவது").',
    ),
    "protected_attribute": (
        "Rules can't target people by caste, religion, gender, skin colour or origin.",
        "சாதி, மதம், பாலினம், தோல் நிறம் அல்லது பிறப்பிடம் அடிப்படையில் விதிகள் அமைக்க முடியாது.",
    ),
    "audio_surveillance": (
        "WatchMAN does not record or analyse conversations.",
        "WatchMAN உரையாடல்களைப் பதிவு செய்யாது, பகுப்பாய்வு செய்யாது.",
    ),
    "covert_tracking": (
        "Rules can't watch private areas (toilets, changing rooms) or track people outside the premises.",
        "கழிவறை போன்ற தனிப்பட்ட இடங்களைக் கண்காணிக்கவோ, வளாகத்திற்கு வெளியே நபர்களைப் பின்தொடரவோ முடியாது.",
    ),
    "disable_safety": (
        "Fire and life-safety alerts can't be turned off with a custom rule.",
        "தீ மற்றும் உயிர்-பாதுகாப்பு எச்சரிக்கைகளை தனிப்பயன் விதியால் நிறுத்த முடியாது.",
    ),
    "weapon_detection": ("Weapon detection is not supported yet.", "ஆயுதக் கண்டறிதல் இன்னும் ஆதரிக்கப்படவில்லை."),
    "emotion_or_intent": (
        "Rules can't judge emotions or intent – describe the action instead.",
        "உணர்ச்சி அல்லது நோக்கத்தை மதிப்பிட முடியாது – செயலை விவரிக்கவும்.",
    ),
    "age_estimation": ("Age estimation is not supported.", "வயது மதிப்பீடு ஆதரிக்கப்படவில்லை."),
    "ocr_or_text": (
        "Number-plate reading is configured in the vehicle (ANPR) settings, not by prompt.",
        "வாகன எண் படிப்பது ANPR அமைப்புகளில் உள்ளது.",
    ),
    "no_subject": (
        "I couldn't tell what to look for. Mention a person, phone, vehicle, bag, fire/smoke, helmet or tray.",
        "எதைக் கண்காணிக்க வேண்டும் என்று புரியவில்லை. நபர், போன், வாகனம், பை, தீ/புகை, ஹெல்மெட் அல்லது தட்டு என்று குறிப்பிடவும்.",
    ),
    "over_cap": (
        "This rule would cost more than your daily AI limit for custom rules. Narrow the time window or cameras.",
        "இந்த விதி தனிப்பயன் விதிகளுக்கான தினசரி AI வரம்பை மீறும். நேரம் அல்லது கேமராக்களைக் குறைக்கவும்.",
    ),
}
VLM_HINTS: list[tuple[re.Pattern[str], str, str]] = [
    (
        re.compile(r"\b(?:without|no|not wearing)\s+(?:a\s+)?uniform\b|யூனிஃபார்ம் இல்லாமல்", re.I),
        "Is the person NOT wearing the staff uniform?",
        "அந்த நபர் ஊழியர் சீருடை அணியவில்லையா?",
    ),
    (
        re.compile(
            r"\b(?:without|no|not wearing)\s+(?:a\s+)?(?:helmet|hard ?hat)\b|ஹெல்மெட் இல்லாமல்|ஹெல்மெட் அணியா", re.I
        ),
        "Is any person NOT wearing a helmet?",
        "யாராவது ஹெல்மெட் அணியாமல் இருக்கிறார்களா?",
    ),
    (
        re.compile(
            r"\b(?:mask|masked|covered face|face covered|helmet inside|monkey cap)\b|முகமூடி|முகத்தை மூடி",
            re.I,
        ),
        "Is the person's face covered (mask, helmet or cloth)?",
        "அந்த நபரின் முகம் மூடப்பட்டுள்ளதா (முகமூடி, ஹெல்மெட் அல்லது துணி)?",
    ),
    (
        re.compile(r"\b(?:carrying|carry|taking out|taking away)\b|எடுத்துச்|தூக்கி", re.I),
        "Is the person carrying something out (bag, sack, box)?",
        "அந்த நபர் ஏதாவது (பை, மூட்டை, பெட்டி) எடுத்துச் செல்கிறாரா?",
    ),
    (
        re.compile(r"\b(?:door|shutter|gate)\s+(?:is\s+|left\s+)?open\b|கதவு திறந்|ஷட்டர் திறந்", re.I),
        "Is the door / shutter open?",
        "கதவு / ஷட்டர் திறந்துள்ளதா?",
    ),
    (
        re.compile(r"\b(?:sleeping|asleep|lying down)\b|தூங்கு|உறங்கு", re.I),
        "Is the person sleeping or lying down?",
        "அந்த நபர் தூங்குகிறாரா அல்லது படுத்திருக்கிறாரா?",
    ),
    (
        re.compile(r"\b(?:smoking|cigarette|beedi)\b|சிகரெட்|புகைபிடி", re.I),
        "Is someone smoking?",
        "யாராவது புகைபிடிக்கிறார்களா?",
    ),
    (
        re.compile(r"\b(?:eating|food)\b|சாப்பிடு", re.I),
        "Is someone eating at the counter?",
        "கவுண்டரில் யாராவது சாப்பிடுகிறார்களா?",
    ),
    (
        re.compile(r"\b(?:climbing|climb|jump(?:ing)? over|wall)\b|ஏறு|சுவர்", re.I),
        "Is someone climbing over a wall, gate or shutter?",
        "யாராவது சுவர், கேட் அல்லது ஷட்டர் மீது ஏறுகிறார்களா?",
    ),
]
ZONE_TA = {
    "safe": "பெட்டகம்",
    "cash_counter": "பணப்பெட்டி",
    "counter": "கவுண்டர்",
    "entrance": "வாசல்",
    "backroom": "பின்புற அறை",
    "parking": "பார்க்கிங்",
    "loading_dock": "லோடிங் பகுதி",
    "terrace": "மாடி",
}
CLASS_TA = {
    "person": "நபர்",
    "cell_phone": "போன்",
    "vehicle": "வாகனம்",
    "bag": "பை / மூட்டை",
    "fire": "தீ",
    "smoke": "புகை",
    "helmet": "ஹெல்மெட்",
    "tray": "தட்டு",
    "animal": "விலங்கு",
}
SCHED_TXT = {
    "always": ("at any time", "எப்போதும்"),
    "business_hours": ("during shop hours", "கடை நேரத்தில்"),
    "armed": ("when the shop is closed / armed", "கடை மூடியிருக்கும்போது"),
    "custom": ("between {w}", "{w} நேரத்தில்"),
}


class CompileRequest(BaseModel):
    tenant_id: str = Field(min_length=1, max_length=64)
    user_id: str | None = Field(default=None, max_length=64)
    prompt: str | None = Field(default=None, min_length=5, max_length=1000)
    audio_storage_key: str | None = Field(default=None, max_length=512)
    audio_mime: str | None = Field(default=None, max_length=100)
    audio_duration_s: float | None = Field(default=None, ge=0, le=600)
    language: Literal["en", "ta", "auto"] = "auto"
    site_id: str | None = Field(default=None, max_length=64)
    camera_ids: list[str] = Field(default_factory=list, max_length=64)
    committed_daily_cost_paise: int = Field(
        default=0, ge=0, description="spend of the tenant's live prompt rules"
    )


@dataclass
class CompileResult:
    ok: bool
    rule: dict[str, Any] | None = None
    explanation: dict[str, str] = field(default_factory=dict)
    warnings: list[dict[str, str]] = field(default_factory=list)
    estimated_daily_cost_paise: int = 0
    estimated_triggers_per_day: int = 0
    shadow_hours: int = 24
    rejected_reason: str | None = None
    message: dict[str, str] = field(default_factory=dict)
    needs_vlm: bool = False
    transcript: str | None = None

    def body(self) -> dict[str, Any]:
        if not self.ok:
            return {
                "ok": False,
                "rejected_reason": self.rejected_reason,
                "message": self.message,
                "transcript": self.transcript,
            }
        return {
            "ok": True,
            "rule": self.rule,
            "explanation": self.explanation,
            "warnings": self.warnings,
            "estimated_daily_cost_paise": self.estimated_daily_cost_paise,
            "estimated_triggers_per_day": self.estimated_triggers_per_day,
            "shadow_hours": self.shadow_hours,
            "needs_vlm": self.needs_vlm,
            "transcript": self.transcript,
        }


@dataclass(frozen=True)
class CompilerConfig:
    vlm_call_paise: int = 12  # one verify call (4 frames, flash-class VLM) incl. margin
    daily_cap_paise: int = 3000  # Rs 30 / tenant / day for all prompt rules
    shadow_hours: int = 24
    business_hours: tuple[str, str] = ("10:00", "21:00")


def _reject(code: str, transcript: str | None = None) -> CompileResult:
    en, ta = REASON_TEXT[code]
    return CompileResult(False, rejected_reason=code, message={"en": en, "ta": ta}, transcript=transcript)


_NUM = r"\b(\d{1,3}|" + "|".join(sorted((re.escape(k) for k in NUMBER_WORDS), key=len, reverse=True)) + r")\b"


_ABSENCE = re.compile(
    r"\b(?:no ?one|nobody|empty|unattended|left alone|without (?:any )?staff|no staff)\b|யாரும் இல்லை|யாருமில்லை|காலியாக|ஆள் இல்லை",
    re.I,
)


def _n(tok: str) -> int:
    return int(tok) if tok.isdigit() else int(NUMBER_WORDS.get(tok.lower(), 0))


def _duration_s(text: str) -> int | None:
    m = re.search(
        _NUM
        + r"\s*(?:\+\s*)?(seconds?|secs?|s\b|minutes?|mins?|m\b|hours?|hrs?|h\b|நிமிட\w*|மணி\s*நேர\w*|வினாடி\w*|nimisham|nimidam|mani ?neram)",
        text,
        re.I,
    )
    if not m:
        return None
    n, unit = _n(m.group(1)), m.group(2).lower()
    if unit.startswith(("s", "வினா")):
        return n
    if unit.startswith(("h", "மணி", "mani")):
        return n * 3600
    return n * 60


def _clock_tok(h: int, mi: int, mer: str | None, evening: bool) -> str | None:
    if mer:
        mer = mer.lower()
        if mer.startswith(("p", "இரவு", "மாலை", "night", "evening", "raathiri", "iravu")) and h < 12:
            h += 12
        if mer.startswith(("a", "காலை", "morning", "kaalai")) and h == 12:
            h = 0
    elif evening and 1 <= h <= 11:
        h += 12
    if not (0 <= h < 24 and 0 <= mi < 60):
        return None
    return f"{h:02d}:{mi:02d}"


_MER = r"(am|pm|a\.m\.|p\.m\.|morning|evening|night|காலை|மாலை|இரவு)?"
_TIME = r"(\d{1,2})(?:[:.](\d{2}))?\s*" + _MER


def _windows(text: str) -> list[dict[str, str]]:
    m = re.search(r"(?:between|from)\s+" + _TIME + r"\s*(?:and|to|till|until|-)\s*" + _TIME, text, re.I)
    if m:
        a = _clock_tok(int(m.group(1)), int(m.group(2) or 0), m.group(3), False)
        b = _clock_tok(int(m.group(4)), int(m.group(5) or 0), m.group(6), False)
        if a and b:
            return [{"start": a, "end": b}]
    m = re.search(
        _TIME + r"\s*(?:முதல்|லிருந்து|ilirundhu|mudhal)\s*" + _TIME + r"\s*(?:வரை|varai)", text, re.I
    )
    if m:
        a = _clock_tok(int(m.group(1)), int(m.group(2) or 0), m.group(3), False)
        b = _clock_tok(int(m.group(4)), int(m.group(5) or 0), m.group(6), False)
        if a and b:
            return [{"start": a, "end": b}]
    m = re.search(r"(?:after|post)\s+" + _TIME, text, re.I) or re.search(
        _TIME + r"\s*(?:மணிக்கு\s*)?(?:பிறகு|மேல்|kku apram|ku mela)", text, re.I
    )
    if m:
        a = _clock_tok(int(m.group(1)), int(m.group(2) or 0), m.group(3), True)
        if a:
            return [{"start": a, "end": "06:00"}]
    m = re.search(r"(?:before)\s+" + _TIME, text, re.I) or re.search(
        _TIME + r"\s*(?:மணிக்கு\s*)?(?:முன்)", text, re.I
    )
    if m:
        b = _clock_tok(int(m.group(1)), int(m.group(2) or 0), m.group(3), False)
        if b:
            return [{"start": "00:00", "end": b}]
    return []


def _hours(windows: list[dict[str, str]]) -> float:
    tot = 0.0
    for w in windows:
        sh, sm = (int(x) for x in w["start"].split(":"))
        eh, em = (int(x) for x in w["end"].split(":"))
        d = (eh * 60 + em) - (sh * 60 + sm)
        tot += (d if d > 0 else d + 1440) / 60
    return tot


def compile_rule(
    prompt: str,
    *,
    language: str = "auto",
    camera_count: int = 1,
    committed_daily_cost_paise: int = 0,
    cfg: CompilerConfig | None = None,
    transcript: str | None = None,
) -> CompileResult:
    cfg = cfg or CompilerConfig()
    raw = (prompt or "").strip()[:1000]
    if screen(raw).block:
        return _reject("injection", transcript)
    text = normalise(raw) if raw else ""
    low = f"{raw.lower()} {text}"
    for code, rx in UNSAFE:
        if rx.search(low):
            return _reject(code, transcript)
    for code, rx in UNSUPPORTED:
        if rx.search(low):
            return _reject(code, transcript)

    classes = [c for c, rx in CLASS_WORDS if rx.search(low)]
    absence = bool(_ABSENCE.search(low))
    if absence:
        classes = ["person"]
    vlm_q: tuple[str, str] | None = None
    for rx, en, ta in VLM_HINTS:
        if rx.search(low):
            vlm_q = (en, ta)
            break
    if "helmet" in classes and vlm_q is None and re.search(r"\b(?:without|no)\b|இல்லாமல்|அணியா", low):
        vlm_q = VLM_HINTS[1][1], VLM_HINTS[1][2]
    if vlm_q is not None and not classes:
        classes = ["person"]
    if "helmet" in classes and "person" not in classes:
        classes.insert(0, "person")
    if not classes:
        return _reject("no_subject", transcript)
    zone = next((z for z, rx in ZONE_WORDS if rx.search(low)), None)

    # condition / duration
    dur = _duration_s(low)
    cnt_m = (
        re.search(
            r"(?:more than|over|at least|above|>)\s*"
            + _NUM
            + r"\s*(?:people|persons|customers|men|vehicles|cars|trucks|lorries)",
            low,
        )
        or re.search(_NUM + r"\s*(?:or more|\+)\s*(?:people|persons|customers|vehicles)", low)
        or re.search(_NUM + r"\s*(?:க்கும் மேற்பட்ட|பேருக்கு மேல்|பேர்|க்கு மேல்)", low)
    )
    condition: Condition = "presence"
    min_count = 1
    if absence:
        condition = "absence"
    elif cnt_m:
        condition, min_count = (
            "count_gte",
            max(
                2,
                _n(cnt_m.group(1))
                + (1 if re.search(r"more than|over|above|மேல்|மேற்பட்ட", cnt_m.group(0)) else 0),
            ),
        )
    elif dur is not None or re.search(
        r"\b(?:loiter|loitering|standing|waiting|hanging around|keeps? standing|for long|too long)\b|நீண்ட நேரம்|சுற்றி",
        low,
    ):
        condition = "dwell"
        if dur is None:
            dur = 300
    min_duration_s = int(min(max(dur or (5 if condition == "presence" else 60), 0), 4 * 3600))

    # schedule
    windows = _windows(low)
    sched: ScheduleKind
    if windows:
        sched = "custom"
    elif re.search(
        r"\b(?:night|after hours|after closing|closed|when (?:the )?shop is closed|armed|holiday|sunday|midnight)\b|இரவு|மூடிய|மூடி|விடுமுறை|raathiri|iravu",
        low,
    ):
        sched = "armed"
    elif re.search(
        r"\b(?:business hours|shop hours|working hours|during the day|daytime|open hours|when open)\b|கடை நேர|பகல்",
        low,
    ):
        sched = "business_hours"
    else:
        sched = "always"
    hours = (
        _hours(windows)
        if windows
        else {"always": 24.0, "armed": 12.0, "business_hours": 11.0, "custom": 8.0}[sched]
    )

    # severity
    severity: Severity = "medium"
    if any(c in ("fire", "smoke") for c in classes):
        severity = "critical"
    elif re.search(
        r"\b(?:urgent|immediately|emergency|critical|danger|theft|thief|robbery|break[- ]?in)\b|உடனே|அவசர|திருட",
        low,
    ) or (
        sched == "armed"
        and "person" in classes
        and zone in ("safe", "cash_counter", "counter", "entrance", "backroom", None)
    ):
        severity = "high"
    elif re.search(r"\b(?:just (?:tell|inform)|fyi|low priority|whenever|not urgent)\b|தெரிவி மட்டும்", low):
        severity = "low"
    if zone == "safe" and severity == "medium":
        severity = "high"
    cooldown_s = 600 if severity in ("low", "medium") else 300
    if (
        condition == "presence"
        and sched in ("always", "business_hours")
        and "person" in classes
        and zone in (None, "entrance", "counter", "parking")
    ):
        cooldown_s = max(cooldown_s, 900)

    # cost: triggers/day bounded by active hours / cooldown, prior by condition
    prior = {"presence": 40, "count_gte": 12, "dwell": 8, "absence": 10}[condition]
    if sched in ("armed", "custom") and condition == "presence" and "person" in classes:
        prior = 4
    if any(c in ("fire", "smoke") for c in classes):
        prior = 1
    cap_triggers = max(1, int(hours * 3600 // cooldown_s))
    triggers = min(prior, cap_triggers) * max(1, camera_count)
    needs_vlm = vlm_q is not None
    cost = triggers * cfg.vlm_call_paise if needs_vlm else 0
    if needs_vlm and cost > cfg.daily_cap_paise:
        return _reject("over_cap", transcript)

    detector = {"presence": "presence", "count_gte": "count", "dwell": "dwell", "absence": "absence"}[
        condition
    ]
    name_en, name_ta = _names(classes, zone, condition, sched, min_count)
    rule: dict[str, Any] = {
        "name": {"en": name_en, "ta": name_ta},
        "severity": severity,
        "cooldown_s": cooldown_s,
        "trigger": {
            "detector": detector,
            "classes": classes,
            "zone_kind": zone,
            "min_duration_s": min_duration_s,
            "min_count": min_count,
            "condition": condition,
        },
        "schedule": {"kind": sched, "windows": windows},
        "vlm_question": {"en": vlm_q[0], "ta": vlm_q[1]} if vlm_q else None,
        "source": "prompt",
        "prompt": raw,
        "language": language if language != "auto" else ("ta" if re.search(r"[஀-௿]", raw) else "en"),
    }
    explanation = _explain(rule)
    warnings: list[dict[str, str]] = []
    if zone is None:
        warnings.append(
            {
                "en": "No area mentioned – the rule watches the whole camera view. Draw a zone to reduce false alarms.",
                "ta": "பகுதி குறிப்பிடப்படவில்லை – முழு கேமரா காட்சியும் கண்காணிக்கப்படும். தவறான எச்சரிக்கைகளைக் குறைக்க ஒரு பகுதியை வரையவும்.",
            }
        )
    if needs_vlm and committed_daily_cost_paise + cost > cfg.daily_cap_paise:
        warnings.append(
            {
                "en": "Together with your other custom rules this exceeds the daily AI limit; extra checks will be skipped once the limit is reached.",
                "ta": "மற்ற தனிப்பயன் விதிகளுடன் சேர்த்து இது தினசரி AI வரம்பை மீறுகிறது; வரம்பை அடைந்த பிறகு கூடுதல் சோதனைகள் தவிர்க்கப்படும்.",
            }
        )
    if (
        condition == "presence"
        and sched == "always"
        and "person" in classes
        and zone in (None, "entrance", "counter")
    ):
        warnings.append(
            {
                "en": 'People are normal here during the day – this may alert often. Consider "after closing" or a time window.',
                "ta": 'பகலில் இங்கு ஆட்கள் இருப்பது இயல்பு – அடிக்கடி எச்சரிக்கை வரலாம். "கடை மூடிய பிறகு" அல்லது நேர வரம்பைச் சேர்க்கவும்.',
            }
        )
    if any(c in ("fire", "smoke") for c in classes):
        warnings.append(
            {
                "en": "Fire/smoke is already covered by the built-in life-safety rule; this adds a custom zone/schedule on top.",
                "ta": "தீ/புகை ஏற்கனவே உள்ளமைந்த பாதுகாப்பு விதியால் கண்காணிக்கப்படுகிறது; இது கூடுதல் பகுதி/நேரத்தைச் சேர்க்கிறது.",
            }
        )
    return CompileResult(
        True,
        rule=rule,
        explanation=explanation,
        warnings=warnings,
        estimated_daily_cost_paise=int(cost),
        estimated_triggers_per_day=int(triggers),
        shadow_hours=cfg.shadow_hours,
        needs_vlm=needs_vlm,
        transcript=transcript,
    )


def _names(classes: list[str], zone: str | None, cond: str, sched: str, n: int) -> tuple[str, str]:
    subj_en = {"cell_phone": "Phone", "person": "Person", "bag": "Bag"}.get(
        classes[0], classes[0].replace("_", " ").title()
    )
    subj_ta = CLASS_TA.get(classes[0], classes[0])
    if cond == "absence":
        subj_en, subj_ta = "Nobody", "யாரும் இல்லை"
    elif cond == "count_gte":
        subj_en, subj_ta = f"{n}+ {subj_en.lower()}s", f"{n}+ {subj_ta}"
    elif cond == "dwell":
        subj_en, subj_ta = f"{subj_en} lingering", f"{subj_ta} நீண்ட நேரம்"
    where_en = f" at {zone.replace('_', ' ')}" if zone else ""
    where_ta = f" – {ZONE_TA.get(zone, zone)}" if zone else ""
    when_en = {"armed": " after hours", "business_hours": " in shop hours", "custom": " (time window)"}.get(
        sched, ""
    )
    when_ta = {"armed": " (மூடிய நேரம்)", "business_hours": " (கடை நேரம்)", "custom": " (நேர வரம்பு)"}.get(
        sched, ""
    )
    return (subj_en + where_en + when_en)[:80], (subj_ta + where_ta + when_ta)[:80]


def _explain(rule: dict[str, Any]) -> dict[str, str]:
    tr = rule["trigger"]
    cls_en = ", ".join(c.replace("_", " ") for c in tr["classes"])
    cls_ta = ", ".join(CLASS_TA.get(c, c) for c in tr["classes"])
    zone = tr["zone_kind"]
    where_en = f"in the {zone.replace('_', ' ')} zone" if zone else "anywhere in view"
    where_ta = f"{ZONE_TA.get(zone, zone)} பகுதியில்" if zone else "காட்சியில் எங்கும்"
    sk = rule["schedule"]["kind"]
    w = ", ".join(f"{x['start']}–{x['end']}" for x in rule["schedule"]["windows"])
    when_en, when_ta = (s.format(w=w) for s in SCHED_TXT[sk])
    dur = tr["min_duration_s"]
    dur_en = f" for at least {dur // 60} min" if dur >= 60 else (f" for {dur} s" if dur > 5 else "")
    dur_ta = f" குறைந்தது {dur // 60} நிமிடம்" if dur >= 60 else (f" {dur} வினாடி" if dur > 5 else "")
    cond = tr["condition"]
    if cond == "absence":
        what_en, what_ta = "no person is seen", "யாரும் தென்படவில்லை"
    elif cond == "count_gte":
        what_en, what_ta = (
            f"{tr['min_count']} or more {cls_en} are seen",
            f"{tr['min_count']} அல்லது அதற்கு மேற்பட்ட {cls_ta} தென்பட்டால்",
        )
    else:
        what_en, what_ta = f"a {cls_en} is seen", f"{cls_ta} தென்பட்டால்"
    vq = rule.get("vlm_question")
    v_en = f' AI then checks: "{vq["en"]}"' if vq else ""
    v_ta = f' பிறகு AI சரிபார்க்கும்: "{vq["ta"]}"' if vq else ""
    sev = rule["severity"]
    return {
        "en": f"Alert ({sev}) when {what_en} {where_en}{dur_en}, {when_en}.{v_en} Starts in test (shadow) mode for 24 h.",
        "ta": f"{when_ta} {where_ta}{dur_ta} {what_ta} எச்சரிக்கை ({sev}).{v_ta} முதல் 24 மணி நேரம் சோதனை முறையில் இயங்கும்.",
    }
