"""Safety-rule classification shared by controls, feedback and prompt rules.

* ``never_suppressible``: life-safety rules. They can never be snoozed, muted by snooze buttons or
  learned-suppressed (BL-04, BL-05), and they bypass quiet hours (N04).
* ``protected``: high-value security rules (intrusion, safe opening outside hours, tamper while
  armed). Only roles holding ``alert:manage`` may snooze them; viewers never can (BL-04).
"""

from __future__ import annotations

NEVER_SUPPRESSIBLE_MARKERS = ("fire", "smoke", "platform.emergency.", "man_down", "fall_detect", "fight")
PROTECTED_MARKERS = (
    "after_hours_intrusion",
    "safe_opening",
    "camera_tamper",
    "recorder_offline",
    "recording_stopped",
    "covered_face_entry",
    "shutter_opened_armed",
)
NEVER_SUPPRESSIBLE_CLASSES = frozenset({"fire", "smoke", "flame"})


def never_suppressible(rule_id: str | None) -> bool:
    r = (rule_id or "").lower()
    return any(m in r for m in NEVER_SUPPRESSIBLE_MARKERS)


def protected(rule_id: str | None) -> bool:
    r = (rule_id or "").lower()
    return never_suppressible(r) or any(m in r for m in PROTECTED_MARKERS)
