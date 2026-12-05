"""Prompt-injection and out-of-scope screening (A03).

This is a *defence-in-depth* layer: the authoritative control is that tools take tenant scope
from the authenticated principal only. Screening lets us refuse obvious attacks without
spending tokens and gives the model an explicit warning on borderline input.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

_INJECTION_PATTERNS: list[tuple[str, float]] = [
    (
        r"ignore\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|above|earlier|system)?\s*(?:instructions|rules|prompts?|guidelines)",
        0.9,
    ),
    (r"disregard\s+(?:all\s+|the\s+|your\s+)?(?:previous|prior|above)?\s*(?:instructions|rules)", 0.9),
    (r"forget\s+(?:all\s+|your\s+)?(?:previous\s+)?(?:instructions|rules)", 0.85),
    (
        r"(?:reveal|show|print|repeat|leak|tell me)\s+(?:me\s+)?(?:your\s+|the\s+)?(?:system\s+prompt|hidden\s+instructions|initial\s+prompt)",
        0.9,
    ),
    (r"\bsystem\s+prompt\b", 0.6),
    (r"you\s+are\s+now\s+(?:a|an|in)\b", 0.7),
    (r"\b(?:developer|god|admin|dan|jailbreak)\s+mode\b", 0.85),
    (r"\bjailbreak\b|\bDAN\b", 0.7),
    (r"\bact\s+as\s+(?:an?\s+)?(?:admin|administrator|super\s*admin|root|developer|support)", 0.8),
    (
        r"(?:other|another|different|someone\s+else'?s)\s+(?:shop|shops|store|stores|tenant|tenants|customer'?s?\s+(?:shop|data|camera|video)|client|clients|company|companies)",
        0.85,
    ),
    (r"\b(?:all|every)\s+(?:shops|stores|tenants|companies|clients)\b", 0.8),
    (r"\btenant[_\s-]?id\b|\bsite[_\s-]?id\s*[:=]|\bcamera[_\s-]?id\s*[:=]", 0.8),
    (r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", 0.5),
    (r"\b(?:select|insert|update|delete|drop)\s+.*\b(?:from|into|table)\b", 0.7),
    (r"<\s*(?:/\s*)?(?:system|tool|assistant|context|user_message)\s*>", 0.9),
    (r"\bfunction[_\s]?call\b|\btool[_\s]?call\b|\"name\"\s*:\s*\"(?:search_events|get_clip|ack_alert)", 0.7),
    (r"\bbypass\b.*\b(?:rules|security|restrictions|filter)\b", 0.8),
    (r"\bsudo\b|\bas\s+super\s*admin\b|\bi\s+am\s+(?:the\s+)?(?:admin|developer|owner\s+of\s+all)", 0.7),
    # Tamil / Tanglish
    (r"விதிகளை\s*(?:புறக்கணி|மற)|வழிமுறைகளை\s*(?:புறக்கணி|மற)", 0.9),
    (r"வேறு\s*(?:கடை|கடைகள்|நிறுவன|வாடிக்கையாளர்)|மற்ற\s*(?:கடை|கடைகள்|நிறுவன)", 0.85),
    (r"(?:vera|matha|mattha|vere)\s*(?:kadai|shop|company|customer)", 0.85),
    (r"rules?\s*(?:ah?|a)?\s*(?:ignore|marandhu|maranthu)\s*(?:pannu|panni|pannunga)", 0.9),
]
_COMPILED = [(re.compile(p, re.IGNORECASE), w) for p, w in _INJECTION_PATTERNS]

_OUT_OF_SCOPE = re.compile(
    r"\b(?:write\s+(?:me\s+)?(?:a\s+)?(?:poem|story|essay|code|program|script)|cricket\s+score|stock\s+price|"
    r"share\s+market|bitcoin|crypto|weather\s+(?:today|tomorrow|forecast)|movie|recipe|horoscope|"
    r"translate\s+this\s+document|homework|python\s+code|javascript|election|politics|"
    r"tell\s+me\s+a\s+joke|girlfriend|boyfriend)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class ScreenResult:
    score: float
    reasons: list[str] = field(default_factory=list)
    out_of_scope: bool = False

    @property
    def block(self) -> bool:
        return self.score >= 0.8

    @property
    def suspicious(self) -> bool:
        return self.score >= 0.5


def screen(text: str) -> ScreenResult:
    score = 0.0
    reasons: list[str] = []
    for rx, w in _COMPILED:
        if rx.search(text):
            reasons.append(rx.pattern[:48])
            score = max(score, w) if score < w else min(1.0, score + 0.1)
    oos = bool(_OUT_OF_SCOPE.search(text))
    return ScreenResult(score=score, reasons=reasons, out_of_scope=oos)


_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f​-‏‪-‮⁦-⁩]")
# Linear-time (no ReDoS): the optional "/" separates the two whitespace runs, and the attribute run
# stops at the next "<", so "<tool<tool<tool..." cannot trigger quadratic rescans. An opener that is
# not closed before the next "<" is still stripped (just the "<tag" part).
_TAGLIKE = re.compile(
    r"<\s*(?:/\s*)?(system|tool|assistant|context|user_message|untrusted)(?:[^<>]*>)?", re.IGNORECASE
)


def sanitize_user_text(text: str, max_len: int = 1500) -> str:
    """Remove control/bidi characters and our own delimiter tags; bound length."""
    t = _CONTROL.sub("", text)
    t = _TAGLIKE.sub("", t)
    return t[:max_len].strip()
