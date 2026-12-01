"""Domain records and the persistence protocol used by ai-brain.

Every read takes ``tenant_id`` as its first argument and implementations MUST filter on it
(defence in depth on top of Postgres RLS, P05/A03).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Protocol

from ai_brain.router.budget import UsageRecord


@dataclass(frozen=True)
class Principal:
    """Authenticated identity. Tenant scope is derived ONLY from authentication (A03)."""

    tenant_id: str
    user_id: str | None
    roles: frozenset[str] = frozenset()
    permissions: frozenset[str] = frozenset()
    site_ids: frozenset[str] | None = None  # None = all sites of the tenant
    locale: str = "ta"
    timezone: str = "Asia/Kolkata"
    display_name: str | None = None
    phone_e164: str | None = None
    channel: str = "whatsapp"

    def can(self, perm: str) -> bool:
        return "*" in self.permissions or perm in self.permissions

    def site_allowed(self, site_id: str) -> bool:
        return self.site_ids is None or site_id in self.site_ids


@dataclass(frozen=True)
class Site:
    id: str
    tenant_id: str
    name: str
    code: str = ""
    kind: str = "shop"
    timezone: str = "Asia/Kolkata"
    status: str = "active"


@dataclass(frozen=True)
class Camera:
    id: str
    tenant_id: str
    site_id: str
    name: str
    kind: str = "general"
    status: str = "unknown"
    status_reason: str | None = None
    last_frame_at: datetime | None = None


@dataclass(frozen=True)
class Event:
    id: str
    tenant_id: str
    site_id: str
    camera_id: str
    rule_id: str
    severity: str
    started_at: datetime
    ended_at: datetime | None = None
    confidence: float = 0.0
    verification_status: str = "pending"
    attributes: dict[str, Any] = field(default_factory=dict)
    snapshot_key: str | None = None
    caption: str | None = None
    feedback: str | None = None

    @property
    def ref(self) -> str:
        """Short, human-quotable reference (last 8 hex of the UUID)."""
        return self.id.replace("-", "")[-8:]


@dataclass(frozen=True)
class EventQuery:
    start: datetime
    end: datetime
    site_ids: frozenset[str] | None = None
    camera_ids: frozenset[str] | None = None
    rule_prefixes: tuple[str, ...] = ()
    min_severity: str | None = None
    limit: int = 50


@dataclass(frozen=True)
class Alert:
    id: str
    tenant_id: str
    site_id: str
    camera_id: str | None
    event_id: str | None
    rule_id: str
    severity: str
    status: str
    title_en: str
    title_ta: str
    created_at: datetime
    acknowledged_at: datetime | None = None

    @property
    def ref(self) -> str:
        return self.id.replace("-", "")[-8:]


@dataclass(frozen=True)
class AttendanceRow:
    staff_id: str
    staff_name: str
    site_id: str
    work_date: date
    first_in_at: datetime | None
    last_out_at: datetime | None
    source: str


@dataclass(frozen=True)
class VehicleRow:
    id: str
    site_id: str
    plate: str
    entry_at: datetime | None
    exit_at: datetime | None
    dwell_seconds: int | None
    status: str
    expected: bool | None
    entry_event_id: str | None = None
    exit_event_id: str | None = None


@dataclass(frozen=True)
class EmbeddingRecord:
    event_id: str
    event_started_at: datetime
    tenant_id: str
    site_id: str
    camera_id: str
    rule_id: str
    caption: str
    locale: str
    embedding: list[float]
    model: str


@dataclass(frozen=True)
class ApiKeyRow:
    id: str
    tenant_id: str
    scopes: frozenset[str]
    site_ids: frozenset[str] | None
    expires_at: datetime
    revoked: bool


@dataclass(frozen=True)
class ReportRecipient:
    tenant_id: str
    site_id: str
    user_id: str
    phone_e164: str
    locale: str
    timezone: str


@dataclass(frozen=True)
class ChatTurn:
    role: str
    content: str
    cited_event_ids: tuple[str, ...] = ()
    created_at: datetime | None = None


class Store(Protocol):
    # --- health
    async def ping(self) -> None: ...

    # --- identity
    async def resolve_user_by_phone(self, tenant_id: str, phone_e164: str) -> Principal | None: ...
    async def get_principal(self, tenant_id: str, user_id: str) -> Principal | None: ...
    async def lookup_api_key(self, key_hash: str) -> ApiKeyRow | None: ...

    # --- topology
    async def list_sites(self, tenant_id: str, site_ids: frozenset[str] | None) -> list[Site]: ...
    async def list_cameras(self, tenant_id: str, site_ids: frozenset[str] | None) -> list[Camera]: ...
    async def get_camera(self, tenant_id: str, camera_id: str) -> Camera | None: ...
    async def rule_names(self) -> dict[str, dict[str, str]]: ...
    async def staff_names(self, tenant_id: str) -> list[str]: ...

    # --- events / retrieval
    async def search_events(self, tenant_id: str, q: EventQuery) -> list[Event]: ...
    async def get_events(self, tenant_id: str, event_ids: list[str]) -> list[Event]: ...
    async def find_events_by_ref(
        self, tenant_id: str, ref: str, site_ids: frozenset[str] | None
    ) -> list[Event]: ...
    async def count_events_by_rule(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: datetime, end: datetime
    ) -> dict[str, int]: ...
    async def has_embedding(self, tenant_id: str, event_id: str, model: str) -> bool: ...
    async def upsert_event_embedding(self, rec: EmbeddingRecord) -> None: ...
    async def vector_search(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        vector: list[float],
        model: str,
        k: int,
    ) -> list[tuple[str, float]]: ...
    async def keyword_search(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        terms: list[str],
        k: int,
    ) -> list[tuple[str, float]]: ...

    # --- alerts
    async def list_alerts(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        statuses: tuple[str, ...] | None,
        start: datetime | None,
        end: datetime | None,
        limit: int,
    ) -> list[Alert]: ...
    async def get_alert(self, tenant_id: str, alert_id: str) -> Alert | None: ...
    async def find_alerts_by_ref(
        self, tenant_id: str, ref: str, site_ids: frozenset[str] | None
    ) -> list[Alert]: ...
    async def record_alert_ack(
        self,
        tenant_id: str,
        alert_id: str,
        user_id: str | None,
        action: str,
        via: str,
        note: str | None,
        at: datetime,
    ) -> None: ...

    # --- reports
    async def attendance(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: date, end: date
    ) -> list[AttendanceRow]: ...
    async def vehicles_seen(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        plate: str | None,
    ) -> list[VehicleRow]: ...
    async def bills_count(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: datetime, end: datetime
    ) -> int | None: ...
    async def report_recipients(self) -> list[ReportRecipient]: ...
    async def claim_report_run(
        self,
        tenant_id: str,
        site_id: str,
        kind: str,
        period_start: datetime,
        period_end: datetime,
        locale: str,
    ) -> bool: ...
    async def mark_report(
        self,
        tenant_id: str,
        site_id: str,
        kind: str,
        period_start: datetime,
        locale: str,
        status: str,
        summary: dict[str, Any],
    ) -> None: ...

    # --- conversations
    async def get_or_create_conversation(
        self, tenant_id: str, user_id: str | None, phone_e164: str | None, channel: str, locale: str
    ) -> str: ...
    async def append_chat_message(
        self,
        tenant_id: str,
        conversation_id: str,
        role: str,
        content: str,
        *,
        msg_type: str = "text",
        wa_message_id: str | None = None,
        cited_event_ids: list[str] | None = None,
        locale: str | None = None,
        input_tokens: int | None = None,
        output_tokens: int | None = None,
        tool_calls: Any = None,
        parts: list[dict[str, Any]] | None = None,
    ) -> None: ...
    async def recent_chat_turns(self, tenant_id: str, conversation_id: str, limit: int) -> list[ChatTurn]: ...
    async def inbound_seen(self, tenant_id: str, wa_message_id: str) -> bool: ...

    # --- AI accounting / policy
    async def record_ai_usage(self, rec: UsageRecord) -> None: ...
    async def ai_spend_since(self, tenant_id: str, since: datetime) -> int: ...
    async def load_ai_policy_rows(self, tenant_id: str | None) -> list[dict[str, Any]]: ...
    async def save_ai_policy_row(self, row: dict[str, Any]) -> None: ...
