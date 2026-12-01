"""PII redaction before any external AI call (phones, emails, Aadhaar/PAN, staff names).

Staff names are replaced by stable placeholders (``[STAFF_1]``) and restored locally in the
model's answer, so the provider never sees them but the customer still gets a readable reply.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

_PHONE = re.compile(r"(?<![\w-])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\w])|\+[1-9]\d{7,14}(?!\d)")
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_AADHAAR = re.compile(r"(?<![\w-])[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)")
_PAN = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")
_UPI = re.compile(r"\b[\w.-]{2,}@(?:ok\w+|upi|ybl|paytm|ibl|axl|apl)\b", re.IGNORECASE)
_PLACEHOLDER = re.compile(r"\[STAFF_\d+\]")


@dataclass
class Redactor:
    staff_names: list[str] = field(default_factory=list)
    mapping: dict[str, str] = field(default_factory=dict)  # placeholder -> original

    def __post_init__(self) -> None:
        names = sorted(
            {n.strip() for n in self.staff_names if n and len(n.strip()) >= 3}, key=len, reverse=True
        )
        self._name_res = [(n, re.compile(rf"(?<!\w){re.escape(n)}(?!\w)", re.IGNORECASE)) for n in names]
        self._by_name: dict[str, str] = {}

    def redact(self, text: str) -> str:
        if not text:
            return text
        t = _EMAIL.sub("[EMAIL]", text)
        t = _UPI.sub("[UPI]", t)
        t = _AADHAAR.sub("[ID_NUMBER]", t)
        t = _PAN.sub("[ID_NUMBER]", t)
        t = _PHONE.sub("[PHONE]", t)
        for name, rx in self._name_res:
            if rx.search(t):
                ph = self._by_name.get(name.lower())
                if ph is None:
                    ph = f"[STAFF_{len(self._by_name) + 1}]"
                    self._by_name[name.lower()] = ph
                    self.mapping[ph] = name
                t = rx.sub(ph, t)
        return t

    def restore(self, text: str) -> str:
        if not self.mapping or not text:
            return text
        return _PLACEHOLDER.sub(lambda m: self.mapping.get(m.group(0), m.group(0)), text)


def contains_pii(text: str) -> bool:
    return bool(_PHONE.search(text) or _EMAIL.search(text) or _AADHAAR.search(text) or _PAN.search(text))
