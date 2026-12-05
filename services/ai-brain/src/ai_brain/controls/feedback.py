"""BL-05 learned-suppression feedback: ``wm.event.feedback.<tenant>``.

The notifier publishes one feedback message for every ``false_alarm`` / ``real_incident`` ack it
sees (buttons, web, mobile, assistant). When the false alarm comes from a chat message, ai-brain
publishes an *enriched* copy (``source=assistant``) with the user's explanation, a class hint
("mannequin", "poster", "reflection"...) and the region of the detected objects, so vision-worker
can propose a suppression (region + class) for one-tap acceptance. Consumers merge on
``(alert_id, user_id, label)``. Life-safety rules are ``suppressible=false`` (BL-05 acceptance).
"""

from __future__ import annotations

import re
import uuid
from typing import Any

from ai_brain.contracts import FeedbackEvent, iso, utcnow
from ai_brain.controls.safety import never_suppressible
from ai_brain.repo.models import Alert, Event

_NS = uuid.UUID("8f0b7a52-3c1d-4e8f-a0b2-6d5e4c3b2a19")

CLASS_HINTS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"mannequin|dummy|statue|பொம்மை|bommai", re.I), "mannequin"),
    (re.compile(r"poster|photo|picture|banner|calendar|போஸ்டர்|படம்", re.I), "poster"),
    (re.compile(r"reflection|mirror|glass|glare|பிரதிபலிப்பு|கண்ணாடி", re.I), "reflection"),
    (re.compile(r"cloth|curtain|saree|flag|dupatta|துணி|திரை", re.I), "cloth"),
    (re.compile(r"cobweb|spider|web|சிலந்தி|ஒட்டடை", re.I), "cobweb"),
    (re.compile(r"\b(?:cat|dog|rat|bird|pigeon|cow|animal)s?\b|பூனை|நாய்|எலி|பறவை|புறா", re.I), "animal"),
    (re.compile(r"shadow|light|headlight|lamp|நிழல்|வெளிச்சம்|லைட்", re.I), "light_shadow"),
    (re.compile(r"insect|moth|fly|பூச்சி", re.I), "insect"),
    (re.compile(r"staff|our (?:man|boy|worker)|employee|watchman|ஊழியர்|வாட்ச்மேன்", re.I), "known_staff"),
]


def class_hint(text: str) -> str | None:
    for rx, label in CLASS_HINTS:
        if rx.search(text or ""):
            return label
    return None


def _region(objects: list[dict[str, Any]]) -> list[list[float]] | None:
    """Union bbox of the detected objects as a normalised polygon (bbox = [x, y, w, h], 0..1)."""
    boxes: list[list[Any]] = []
    for o in objects:
        b = o.get("bbox") if isinstance(o, dict) else None
        if isinstance(b, list) and len(b) == 4 and all(isinstance(v, int | float) for v in b):
            boxes.append(b)
    if not boxes:
        return None
    x0 = max(0.0, min(float(b[0]) for b in boxes))
    y0 = max(0.0, min(float(b[1]) for b in boxes))
    x1 = min(1.0, max(float(b[0]) + float(b[2]) for b in boxes))
    y1 = min(1.0, max(float(b[1]) + float(b[3]) for b in boxes))
    if x1 <= x0 or y1 <= y0:
        return None
    r = 4
    return [
        [round(x0, r), round(y0, r)],
        [round(x1, r), round(y0, r)],
        [round(x1, r), round(y1, r)],
        [round(x0, r), round(y1, r)],
    ]


def build_feedback(
    alert: Alert,
    event: Event | None,
    label: str,
    user_id: str | None,
    note: str | None,
    source: str = "assistant",
    via: str = "whatsapp",
) -> FeedbackEvent:
    objects: list[dict[str, Any]] = []
    if event is not None:
        raw = event.attributes.get("objects")
        if isinstance(raw, list):
            objects = [o for o in raw if isinstance(o, dict)][:20]
    hint = class_hint(note or "")
    return FeedbackEvent(
        feedback_id=str(uuid.uuid5(_NS, f"{alert.id}:{user_id}:{label}:{source}")),
        tenant_id=alert.tenant_id,
        site_id=alert.site_id,
        camera_id=alert.camera_id,
        event_id=alert.event_id,
        alert_id=alert.id,
        rule_id=alert.rule_id,
        label=label,  # type: ignore[arg-type]
        source=source,  # type: ignore[arg-type]
        via=via,  # type: ignore[arg-type]
        user_id=user_id,
        suppressible=not never_suppressible(alert.rule_id) and hint not in ("known_staff",),
        class_hint=hint,
        region=_region(objects),
        objects=objects or None,
        note=(note or "")[:500] or None,
        at=iso(utcnow()),
    )
