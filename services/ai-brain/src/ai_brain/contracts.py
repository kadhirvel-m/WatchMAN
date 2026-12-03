"""Pydantic models of the bus payloads ai-brain consumes/produces (contracts/README.md §1)."""

from __future__ import annotations

import os
import time
import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

SCHEMA_VERSION = 1
Severity = Literal["info", "low", "medium", "high", "critical"]
SEVERITY_RANK: dict[str, int] = {"info": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}


def uuid7() -> str:
    """RFC 9562 UUIDv7 (time-ordered)."""
    ms = int(time.time() * 1000)
    rand = int.from_bytes(os.urandom(10), "big")
    value = (ms & ((1 << 48) - 1)) << 80
    value |= 0x7 << 76
    value |= ((rand >> 62) & 0xFFF) << 64
    value |= 0b10 << 62
    value |= rand & ((1 << 62) - 1)
    return str(uuid.UUID(int=value))


def utcnow() -> datetime:
    return datetime.now(UTC)


def iso(dt: datetime) -> str:
    """RFC3339 UTC with milliseconds."""
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


class _Base(BaseModel):
    model_config = ConfigDict(extra="allow", populate_by_name=True)


class Verification(_Base):
    status: str = "pending"
    provider: str | None = None
    model: str | None = None
    score: float | None = Field(default=None, ge=0, le=1)
    reason: str | None = None


class DetectedObject(_Base):
    track_id: str | None = None
    class_: str | None = Field(default=None, alias="class")
    bbox: list[float] | None = None
    score: float | None = None


class EventDetected(_Base):
    schema_version: int = SCHEMA_VERSION
    event_id: str
    tenant_id: str
    site_id: str
    camera_id: str
    rule_id: str = Field(min_length=1, max_length=128)
    pack: str | None = None
    severity: Severity = "medium"
    started_at: datetime
    ended_at: datetime | None = None
    detected_at: datetime | None = None
    confidence: float = Field(default=0.0, ge=0, le=1)
    verification: Verification | None = None
    zone_ids: list[str] = Field(default_factory=list)
    objects: list[DetectedObject] = Field(default_factory=list)
    attributes: dict[str, Any] = Field(default_factory=dict)
    snapshot_key: str | None = None
    clip_request_id: str | None = None
    trace_id: str | None = None

    @field_validator("event_id", "tenant_id", "site_id", "camera_id")
    @classmethod
    def _uuid(cls, v: str) -> str:
        uuid.UUID(v)
        return v


class ChatInbound(_Base):
    message_id: str
    tenant_id: str
    user_id: str | None = None
    phone_e164: str = Field(pattern=r"^\+[1-9]\d{7,14}$")
    wa_message_id: str = Field(min_length=1, max_length=256)
    type: Literal["text", "audio", "button", "image", "interactive"]
    text: str | None = Field(default=None, max_length=4096)
    audio_media_id: str | None = Field(default=None, max_length=256)
    button_payload: str | None = Field(default=None, max_length=256)
    image_media_id: str | None = Field(default=None, max_length=256)
    context_wa_message_id: str | None = Field(default=None, max_length=256)
    locale_hint: str | None = None
    received_at: datetime | None = None
    # optional extras the gateway may add (forward compatible)
    audio_duration_s: float | None = Field(default=None, ge=0, le=3600)
    audio_mime: str | None = Field(default=None, max_length=128)
    interactive_id: str | None = Field(default=None, max_length=256)  # list/button reply id (R4)


DEFAULT_BUCKET = {"video": "clips", "image": "snapshots", "audio": "assistant"}


class OutPart(_Base):
    type: Literal["text", "video", "image", "audio"]
    text: str | None = None
    storage_key: str | None = None
    caption: str | None = None
    # R4: media parts name their bucket (audio replies live in `assistant`: <tenant>/assistant/...).
    storage_bucket: Literal["clips", "snapshots", "assistant", "evidence"] | None = None
    mime: str | None = Field(default=None, max_length=64)
    duration_s: float | None = Field(default=None, ge=0)

    def model_post_init(self, __context: Any) -> None:
        if self.type != "text" and self.storage_bucket is None:
            self.storage_bucket = DEFAULT_BUCKET[self.type]  # type: ignore[assignment]


class OutButton(_Base):
    """Quick-reply button on the last text part (contracts/additions/ai-brain.md §2, ≤ 3 per message)."""

    id: str = Field(min_length=1, max_length=256)
    title: str = Field(min_length=1, max_length=20)


OutboundKind = Literal[
    "assistant", "report", "confirmation", "duty_check", "duty_missed", "closing_checklist", "control_result"
]


class ChatOutbound(_Base):
    schema_version: int = SCHEMA_VERSION
    message_id: str = Field(default_factory=uuid7)
    reply_to: str | None
    tenant_id: str
    user_id: str | None = None
    phone_e164: str
    parts: list[OutPart] = Field(min_length=1, max_length=10)
    locale: Literal["en", "ta"] = "en"
    trace_id: str | None = None
    # additions (optional; consumers ignore unknown fields): interactive buttons, the outbound kind
    # (selects the approved template outside the 24 h window, N02) and WhatsApp reply-to context.
    buttons: list[OutButton] | None = Field(default=None, max_length=3)
    kind: OutboundKind | None = None
    context_wa_message_id: str | None = Field(default=None, max_length=256)
    template_params: list[str] | None = Field(default=None, max_length=8)

    def payload(self) -> dict[str, Any]:
        """Wire form: optional fields omitted, but ``reply_to`` (required, nullable) always present."""
        d = self.model_dump(exclude_none=True)
        d["reply_to"] = self.reply_to
        return d


class ClipRequest(_Base):
    schema_version: int = SCHEMA_VERSION
    request_id: str
    tenant_id: str
    site_id: str
    camera_id: str
    from_: str = Field(alias="from")
    to: str
    quality: Literal["main", "sub"] = "main"
    reason: Literal["event", "manual", "assistant", "panic", "evidence"] = "assistant"
    event_id: str | None = None
    requested_by: str


class ClipReady(_Base):
    request_id: str
    tenant_id: str
    camera_id: str | None = None
    status: Literal["ok", "partial", "failed"]
    storage_bucket: str | None = "clips"
    storage_key: str | None = None
    duration_s: float | None = None
    size_bytes: int | None = None
    sha256: str | None = None
    error: str | None = None


class AlertAck(_Base):
    schema_version: int = SCHEMA_VERSION
    alert_id: str
    tenant_id: str
    user_id: str
    action: Literal["ack", "false_alarm", "real_incident", "escalate", "resolve"]
    via: Literal["whatsapp", "web", "mobile", "api", "system"] = "whatsapp"
    at: str
    note: str | None = None


class FeedbackEvent(_Base):
    """``wm.event.feedback.<tenant>`` (BL-05): false-alarm / real-incident feedback with context so
    vision-worker can propose a learned suppression (region + class). Safety classes are flagged
    ``suppressible=false`` and must never be suppressed."""

    schema_version: int = SCHEMA_VERSION
    feedback_id: str
    tenant_id: str
    site_id: str | None = None
    camera_id: str | None = None
    event_id: str | None = None
    alert_id: str | None = None
    incident_id: str | None = None
    rule_id: str | None = None
    label: Literal["false_alarm", "real_incident"]
    source: Literal["alert_ack", "assistant", "web", "mobile"]
    via: Literal["whatsapp", "web", "mobile", "api", "system"] = "whatsapp"
    user_id: str | None = None
    suppressible: bool = True
    class_hint: str | None = Field(default=None, max_length=64)
    region: list[list[float]] | None = None
    objects: list[dict[str, Any]] | None = None
    note: str | None = Field(default=None, max_length=500)
    at: str


class ConfigChanged(_Base):
    tenant_id: str
    site_id: str | None = None
    camera_id: str | None = None
    kind: str
    version: int | str | None = None


class ServiceHealth(_Base):
    schema_version: int = SCHEMA_VERSION
    service: str = "ai-brain"
    instance: str
    version: str = "1.0.0"
    status: Literal["ok", "degraded", "down"]
    tenant_id: str | None = None
    checks: dict[str, Any] = Field(default_factory=dict)
    at: str
