"""Language detection for English, Tamil (script) and Tanglish (romanised Tamil) - A09."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

Lang = Literal["en", "ta", "tanglish", "unknown"]

_TAMIL = re.compile(r"[஀-௿]")
_LATIN = re.compile(r"[A-Za-z]")
_OTHER_INDIC = re.compile(r"[ऀ-୿ఀ-෿]")  # Devanagari..Odia, Telugu..Sinhala
_WORD = re.compile(r"[a-z'-]+")

# Common romanised-Tamil words (high precision; avoid English homographs).
TANGLISH_WORDS = frozenset(
    [
        "enna",
        "ennachu",
        "enga",
        "engey",
        "yaar",
        "yaaru",
        "yaru",
        "eppo",
        "eppadi",
        "epdi",
        "evlo",
        "evvalavu",
        "ethana",
        "ethanai",
        "inniki",
        "innaikku",
        "inniku",
        "indru",
        "innikku",
        "nethu",
        "netru",
        "nethiku",
        "nethikku",
        "nethu'",
        "naalaiku",
        "naalai",
        "kaalai",
        "kalaila",
        "kaalaila",
        "kaalaiyila",
        "madhiyam",
        "mathiyam",
        "saayangalam",
        "sayangalam",
        "maalai",
        "raathiri",
        "rathri",
        "raatri",
        "rathiri",
        "iravu",
        "irukku",
        "irukka",
        "irundhuchu",
        "irundhu",
        "irunthu",
        "irundha",
        "illa",
        "illai",
        "illaya",
        "iruka",
        "vandhan",
        "vanthan",
        "vandha",
        "vanthaanga",
        "vandhaanga",
        "ponaan",
        "ponanga",
        "poitaanga",
        "thirandhaan",
        "thiranthaan",
        "thiranthanga",
        "thiranthu",
        "thirandhu",
        "paaru",
        "paru",
        "paathu",
        "paakanum",
        "kaattu",
        "kaatu",
        "kaminga",
        "kaami",
        "anuppu",
        "anupu",
        "sollu",
        "sollunga",
        "solla",
        "da",
        "dei",
        "di",
        "machan",
        "anna",
        "akka",
        "sir-u",
        "kadai",
        "kadaila",
        "kadaiyila",
        "counter-la",
        "gate-la",
        "vandi",
        "lorry-a",
        "laari",
        "lari",
        "aalu",
        "aal",
        "aalunga",
        "yaarum",
        "yaarume",
        "onnum",
        "ondrum",
        "kooda",
        "koodave",
        "thaniya",
        "thaniyaa",
        "thaniya-va",
        "nadanthuchu",
        "nadandhuchu",
        "nadanthathu",
        "nadandhadhu",
        "aachu",
        "achu",
        "aagala",
        "aaguthu",
        "varaikkum",
        "varai",
        "varaikum",
        "la-irundhu",
        "mani",
        "manikku",
        "manila",
        "neram",
        "nimisham",
        "vechu",
        "vachan",
        "eduthaan",
        "eduthanga",
        "thoranthu",
        "theranthu",
    ]
)


@dataclass(frozen=True)
class LanguageResult:
    lang: Lang
    confidence: float
    reply_locale: Literal["en", "ta"]


def detect_language(text: str, hint: str | None = None) -> LanguageResult:
    """Detect en / ta / tanglish. Unknown scripts fall back to English replies."""
    if not text or not text.strip():
        loc: Literal["en", "ta"] = "ta" if (hint or "").startswith("ta") else "en"
        return LanguageResult("unknown", 0.0, loc)
    tamil = len(_TAMIL.findall(text))
    latin = len(_LATIN.findall(text))
    other = len(_OTHER_INDIC.findall(text))
    letters = tamil + latin + other
    if letters == 0:
        loc = "ta" if (hint or "").startswith("ta") else "en"
        return LanguageResult("unknown", 0.0, loc)
    if tamil / letters >= 0.3:
        return LanguageResult("ta", min(1.0, 0.5 + tamil / letters / 2), "ta")
    if other / letters >= 0.5:
        return LanguageResult("unknown", other / letters, "en")
    words = _WORD.findall(text.lower())
    if not words:
        return LanguageResult("en", 0.5, "en")
    hits = sum(1 for w in words if w in TANGLISH_WORDS or _tanglish_suffix(w))
    ratio = hits / len(words)
    if hits >= 2 or (hits >= 1 and len(words) <= 4) or ratio >= 0.25:
        return LanguageResult("tanglish", min(1.0, 0.5 + ratio), "en")
    return LanguageResult("en", max(0.5, 1.0 - ratio), "en")


_SUFFIXES = ("-la", "-ku", "-kku", "kitta", "oda", "-a")


def _tanglish_suffix(word: str) -> bool:
    # e.g. "counter-la", "gate-la", "shop-ku"
    return "-" in word and word.endswith(_SUFFIXES)
