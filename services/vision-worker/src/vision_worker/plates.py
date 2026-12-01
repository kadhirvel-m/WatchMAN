"""Indian vehicle registration plate validation, OCR-error correction and multi-frame voting.

Supported formats
- Standard (MoRTH): ``SS DD[D] L{0,3} NNNN`` e.g. ``TN01AB1234``, ``DL3CAB1234``, ``MH12A1234``.
- Bharat series (2021+): ``YY BH NNNN L{1,2}`` e.g. ``22BH1234AB`` (letters exclude I and O).

Correction is position-aware: an OCR "0" where the grammar needs a letter becomes "O" (and vice
versa), etc. We choose the parse with the fewest substitutions; ties prefer the most common layout.
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field

STATE_CODES = frozenset(
    [
        "AN",
        "AP",
        "AR",
        "AS",
        "BR",
        "CG",
        "CH",
        "DD",
        "DL",
        "DN",
        "GA",
        "GJ",
        "HP",
        "HR",
        "JH",
        "JK",
        "KA",
        "KL",
        "LA",
        "LD",
        "MH",
        "ML",
        "MN",
        "MP",
        "MZ",
        "NL",
        "OD",
        "OR",
        "PB",
        "PY",
        "RJ",
        "SK",
        "TN",
        "TR",
        "TS",
        "UK",
        "UA",
        "UP",
        "WB",
    ]
)

TO_LETTER = {"0": "O", "1": "I", "2": "Z", "4": "A", "5": "S", "6": "G", "7": "T", "8": "B", "3": "B"}
TO_DIGIT = {
    "O": "0",
    "D": "0",
    "Q": "0",
    "U": "0",
    "I": "1",
    "L": "1",
    "J": "1",
    "Z": "2",
    "S": "5",
    "B": "8",
    "G": "6",
    "T": "7",
    "A": "4",
    "E": "3",
}

_STD_RE = re.compile(r"^([A-Z]{2})(\d{1,3})([A-Z]{0,3})(\d{1,4})$")
_BH_RE = re.compile(r"^(\d{2})BH(\d{4})([A-HJ-NP-Z]{1,2})$")


@dataclass(frozen=True)
class PlateParse:
    text: str  # canonical, no spaces
    kind: str  # "standard" | "bh"
    corrections: int
    state: str | None = None

    @property
    def formatted(self) -> str:
        if self.kind == "bh":
            m = _BH_RE.match(self.text)
            assert m
            return f"{m.group(1)} BH {m.group(2)} {m.group(3)}"
        m = _STD_RE.match(self.text)
        assert m
        parts = [m.group(1), m.group(2), m.group(3), m.group(4)]
        return " ".join(p for p in parts if p)


def normalise(raw: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", raw.upper())


def _fix(ch: str, want: str) -> tuple[str, int] | None:
    if want == "L":
        if ch.isalpha():
            return ch, 0
        return (TO_LETTER[ch], 1) if ch in TO_LETTER else None
    if ch.isdigit():
        return ch, 0
    return (TO_DIGIT[ch], 1) if ch in TO_DIGIT else None


def _apply(s: str, pattern: str) -> tuple[str, int] | None:
    out = []
    cost = 0
    for ch, want in zip(s, pattern, strict=True):
        r = _fix(ch, want)
        if r is None:
            return None
        out.append(r[0])
        cost += r[1]
    return "".join(out), cost


# (district_digits, series_letters, number_digits) ordered by prevalence for tie-breaks
_STD_LAYOUTS = [
    (2, 2, 4),
    (2, 1, 4),
    (1, 2, 4),
    (1, 3, 4),
    (2, 3, 4),
    (1, 1, 4),
    (2, 0, 4),
    (3, 2, 4),
    (2, 2, 3),
    (2, 1, 3),
    (2, 2, 2),
    (2, 2, 1),
    (2, 0, 3),
    (1, 0, 4),
]


def parse_plate(raw: str, max_corrections: int = 2) -> PlateParse | None:
    """Return the best valid interpretation of an OCR string, or ``None`` if implausible."""
    s = normalise(raw)
    # Some plates carry the "IND" hologram text; OCR often prepends it.
    if s.startswith("IND") and len(s) > 9:
        s = s[3:]
    if not 6 <= len(s) <= 11:
        return None
    best: PlateParse | None = None
    rank = 0
    for d, letters, n in _STD_LAYOUTS:
        rank += 1
        if 2 + d + letters + n != len(s):
            continue
        pattern = "LL" + "D" * d + "L" * letters + "D" * n
        r = _apply(s, pattern)
        if r is None:
            continue
        text, cost = r
        state = text[:2]
        if state not in STATE_CODES or int(text[2 : 2 + d]) == 0 or int(text[-n:]) == 0:
            continue
        series = text[2 + d : 2 + d + letters]
        if any(c in "IO" for c in series) and series != s[2 + d : 2 + d + letters]:
            cost += 2  # series letters avoid I/O; a correction *producing* them is implausible
        cand = PlateParse(text=text, kind="standard", corrections=cost, state=state)
        if cost <= max_corrections and (best is None or cost < best.corrections):
            best = cand
    if len(s) in (9, 10):
        pattern = "DDLLDDDD" + "L" * (len(s) - 8)
        r = _apply(s, pattern)
        if r is not None:
            text, cost = r
            if (
                text[2:4] == "BH"
                and _BH_RE.match(text)
                and cost <= max_corrections
                and (best is None or cost < best.corrections)
            ):
                best = PlateParse(text=text, kind="bh", corrections=cost, state=None)
    return best


def is_valid_plate(text: str) -> bool:
    p = parse_plate(text, max_corrections=0)
    return p is not None and p.text == normalise(text)


@dataclass
class PlateVoter:
    """Accumulates OCR reads for one vehicle track and elects a plate once reads agree."""

    min_votes: int = 2
    min_conf: float = 0.5
    _scores: dict[str, float] = field(default_factory=lambda: defaultdict(float))
    _counts: dict[str, int] = field(default_factory=lambda: defaultdict(int))

    def add(self, raw: str, conf: float) -> None:
        if conf < self.min_conf:
            return
        p = parse_plate(raw)
        if p is None:
            return
        weight = conf / (1 + p.corrections)
        self._scores[p.text] += weight
        self._counts[p.text] += 1

    def best(self) -> tuple[str, float] | None:
        if not self._scores:
            return None
        text = max(self._scores, key=lambda k: self._scores[k])
        if self._counts[text] < self.min_votes:
            return None
        total = sum(self._scores.values())
        return text, self._scores[text] / total if total else 0.0
