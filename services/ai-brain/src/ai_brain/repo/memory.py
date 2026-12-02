"""In-memory implementation of :class:`Store` for tests, evals and local dev."""

from __future__ import annotations

import math
import uuid
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from typing import Any

from ai_brain.contracts import SEVERITY_RANK
from ai_brain.repo.models import (
    Alert,
    ApiKeyRow,
    AttendanceRow,
    Camera,
    ChatTurn,
    EmbeddingRecord,
    Event,
    EventQuery,
    Principal,
    ReportRecipient,
    Site,
    VehicleRow,
)
from ai_brain.router.budget import UsageRecord


@dataclass
class InMemoryStore:
    principals: list[Principal] = field(default_factory=list)
    sites: list[Site] = field(default_factory=list)
    cameras: list[Camera] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    alerts: list[Alert] = field(default_factory=list)
    attendance_rows: dict[str, list[AttendanceRow]] = field(default_factory=dict)  # tenant -> rows
    vehicles: dict[str, list[VehicleRow]] = field(default_factory=dict)
    bills: dict[str, list[tuple[str, datetime]]] = field(default_factory=dict)  # tenant -> (site, at)
    staff: dict[str, list[str]] = field(default_factory=dict)
    rules: dict[str, dict[str, str]] = field(default_factory=dict)
    api_keys: dict[str, ApiKeyRow] = field(default_factory=dict)
    recipients: list[ReportRecipient] = field(default_factory=list)
    embeddings: dict[tuple[str, str], EmbeddingRecord] = field(default_factory=dict)
    acks: list[dict[str, Any]] = field(default_factory=list)
    usage: list[UsageRecord] = field(default_factory=list)
    policy_rows: list[dict[str, Any]] = field(default_factory=list)
    conversations: dict[str, dict[str, Any]] = field(default_factory=dict)
    messages: list[dict[str, Any]] = field(default_factory=list)
    reports: dict[tuple[str, str, str, datetime, str], dict[str, Any]] = field(default_factory=dict)
    fail_ping: bool = False

    async def ping(self) -> None:
        if self.fail_ping:
            raise ConnectionError("db down")

    # --- identity -------------------------------------------------------------------------
    async def resolve_user_by_phone(self, tenant_id: str, phone_e164: str) -> Principal | None:
        for p in self.principals:
            if p.tenant_id == tenant_id and p.phone_e164 == phone_e164:
                return p
        return None

    async def get_principal(self, tenant_id: str, user_id: str) -> Principal | None:
        for p in self.principals:
            if p.tenant_id == tenant_id and p.user_id == user_id:
                return p
        return None

    async def lookup_api_key(self, key_hash: str) -> ApiKeyRow | None:
        return self.api_keys.get(key_hash)

    # --- topology -------------------------------------------------------------------------
    async def list_sites(self, tenant_id: str, site_ids: frozenset[str] | None) -> list[Site]:
        return [s for s in self.sites if s.tenant_id == tenant_id and (site_ids is None or s.id in site_ids)]

    async def list_cameras(self, tenant_id: str, site_ids: frozenset[str] | None) -> list[Camera]:
        return [
            c
            for c in self.cameras
            if c.tenant_id == tenant_id and (site_ids is None or c.site_id in site_ids)
        ]

    async def get_camera(self, tenant_id: str, camera_id: str) -> Camera | None:
        return next((c for c in self.cameras if c.tenant_id == tenant_id and c.id == camera_id), None)

    async def rule_names(self) -> dict[str, dict[str, str]]:
        return dict(self.rules)

    async def staff_names(self, tenant_id: str) -> list[str]:
        return list(self.staff.get(tenant_id, []))

    # --- events ---------------------------------------------------------------------------
    def _tenant_events(self, tenant_id: str, site_ids: frozenset[str] | None) -> list[Event]:
        return [
            e for e in self.events if e.tenant_id == tenant_id and (site_ids is None or e.site_id in site_ids)
        ]

    async def search_events(self, tenant_id: str, q: EventQuery) -> list[Event]:
        out = []
        for e in self._tenant_events(tenant_id, q.site_ids):
            if not (q.start <= e.started_at < q.end):
                continue
            if q.camera_ids is not None and e.camera_id not in q.camera_ids:
                continue
            if q.rule_prefixes and not any(e.rule_id.startswith(p) for p in q.rule_prefixes):
                continue
            if q.min_severity and SEVERITY_RANK[e.severity] < SEVERITY_RANK[q.min_severity]:
                continue
            out.append(e)
        out.sort(key=lambda e: e.started_at)
        return out[: q.limit]

    async def get_events(self, tenant_id: str, event_ids: list[str]) -> list[Event]:
        ids = set(event_ids)
        return [e for e in self.events if e.tenant_id == tenant_id and e.id in ids]

    async def find_events_by_ref(
        self, tenant_id: str, ref: str, site_ids: frozenset[str] | None
    ) -> list[Event]:
        r = ref.lower().replace("-", "")
        return [
            e
            for e in self._tenant_events(tenant_id, site_ids)
            if e.id.replace("-", "").endswith(r) or e.id == ref
        ]

    async def count_events_by_rule(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: datetime, end: datetime
    ) -> dict[str, int]:
        out: dict[str, int] = {}
        for e in self._tenant_events(tenant_id, site_ids):
            if start <= e.started_at < end:
                out[e.rule_id] = out.get(e.rule_id, 0) + 1
        return out

    async def has_embedding(self, tenant_id: str, event_id: str, model: str) -> bool:
        rec = self.embeddings.get((event_id, model))
        return rec is not None and rec.tenant_id == tenant_id

    async def upsert_event_embedding(self, rec: EmbeddingRecord) -> None:
        if not any(e.id == rec.event_id and e.tenant_id == rec.tenant_id for e in self.events):
            raise LookupError("event not persisted yet")  # mirrors the FK in Postgres
        self.embeddings[(rec.event_id, rec.model)] = rec
        self.events = [replace(e, caption=rec.caption) if e.id == rec.event_id else e for e in self.events]

    async def vector_search(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        vector: list[float],
        model: str,
        k: int,
    ) -> list[tuple[str, float]]:
        scored = []
        for rec in self.embeddings.values():
            if rec.tenant_id != tenant_id or rec.model != model:
                continue
            if site_ids is not None and rec.site_id not in site_ids:
                continue
            if not (start <= rec.event_started_at < end):
                continue
            scored.append((rec.event_id, _cos(vector, rec.embedding)))
        scored.sort(key=lambda x: -x[1])
        return scored[:k]

    async def keyword_search(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        terms: list[str],
        k: int,
    ) -> list[tuple[str, float]]:
        if not terms:
            return []
        scored = []
        for rec in self.embeddings.values():
            if rec.tenant_id != tenant_id or (site_ids is not None and rec.site_id not in site_ids):
                continue
            if not (start <= rec.event_started_at < end):
                continue
            cap = rec.caption.lower()
            hits = sum(1 for t in terms if t.lower() in cap)
            if hits:
                scored.append((rec.event_id, hits / len(terms)))
        scored.sort(key=lambda x: -x[1])
        return scored[:k]

    # --- alerts ---------------------------------------------------------------------------
    async def list_alerts(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        statuses: tuple[str, ...] | None,
        start: datetime | None,
        end: datetime | None,
        limit: int,
    ) -> list[Alert]:
        out = [
            a
            for a in self.alerts
            if a.tenant_id == tenant_id
            and (site_ids is None or a.site_id in site_ids)
            and (statuses is None or a.status in statuses)
            and (start is None or a.created_at >= start)
            and (end is None or a.created_at < end)
        ]
        out.sort(key=lambda a: a.created_at, reverse=True)
        return out[:limit]

    async def get_alert(self, tenant_id: str, alert_id: str) -> Alert | None:
        return next((a for a in self.alerts if a.tenant_id == tenant_id and a.id == alert_id), None)

    async def find_alerts_by_ref(
        self, tenant_id: str, ref: str, site_ids: frozenset[str] | None
    ) -> list[Alert]:
        r = ref.lower().replace("-", "")
        return [
            a
            for a in self.alerts
            if a.tenant_id == tenant_id
            and (site_ids is None or a.site_id in site_ids)
            and (a.id == ref or a.id.replace("-", "").endswith(r))
        ]

    async def record_alert_ack(
        self,
        tenant_id: str,
        alert_id: str,
        user_id: str | None,
        action: str,
        via: str,
        note: str | None,
        at: datetime,
    ) -> None:
        alert = await self.get_alert(tenant_id, alert_id)
        if alert is None:
            raise LookupError("alert not found")
        self.acks.append(
            {
                "tenant_id": tenant_id,
                "alert_id": alert_id,
                "user_id": user_id,
                "action": action,
                "via": via,
                "note": note,
                "at": at,
            }
        )
        status = {
            "ack": "acknowledged",
            "real_incident": "acknowledged",
            "false_alarm": "false_alarm",
            "escalate": "escalated",
            "resolve": "resolved",
        }[action]
        # mirrors wm.apply_alert_ack(): resolve/escalate are not acknowledgements
        self.alerts = [
            (
                replace(a, status=status)
                if action in ("resolve", "escalate")
                else replace(a, status=status, acknowledged_at=at)
            )
            if a.id == alert_id
            else a
            for a in self.alerts
        ]

    # --- reports --------------------------------------------------------------------------
    async def attendance(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: date, end: date
    ) -> list[AttendanceRow]:
        return [
            r
            for r in self.attendance_rows.get(tenant_id, [])
            if start <= r.work_date <= end and (site_ids is None or r.site_id in site_ids)
        ]

    async def vehicles_seen(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        plate: str | None,
    ) -> list[VehicleRow]:
        out = []
        for v in self.vehicles.get(tenant_id, []):
            t = v.entry_at or v.exit_at
            if t is None or not (start <= t < end):
                continue
            if site_ids is not None and v.site_id not in site_ids:
                continue
            if plate and plate.upper() not in v.plate:
                continue
            out.append(v)
        out.sort(key=lambda v: v.entry_at or v.exit_at or start)
        return out

    async def bills_count(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: datetime, end: datetime
    ) -> int | None:
        rows = self.bills.get(tenant_id)
        if rows is None:
            return None
        return sum(1 for s, at in rows if start <= at < end and (site_ids is None or s in site_ids))

    async def report_recipients(self) -> list[ReportRecipient]:
        return list(self.recipients)

    async def claim_report_run(
        self,
        tenant_id: str,
        site_id: str,
        kind: str,
        period_start: datetime,
        period_end: datetime,
        locale: str,
    ) -> bool:
        key = (tenant_id, site_id, kind, period_start, locale)
        if key in self.reports:
            return False
        self.reports[key] = {"status": "pending", "period_end": period_end}
        return True

    async def mark_report(
        self,
        tenant_id: str,
        site_id: str,
        kind: str,
        period_start: datetime,
        locale: str,
        status: str,
        summary: dict[str, Any],
    ) -> None:
        self.reports[(tenant_id, site_id, kind, period_start, locale)] = {
            "status": status,
            "summary": summary,
        }

    # --- conversations --------------------------------------------------------------------
    async def get_or_create_conversation(
        self, tenant_id: str, user_id: str | None, phone_e164: str | None, channel: str, locale: str
    ) -> str:
        for cid, c in self.conversations.items():
            if c["tenant_id"] == tenant_id and c["user_id"] == user_id and c["channel"] == channel:
                return cid
        cid = str(uuid.uuid4())
        self.conversations[cid] = {
            "tenant_id": tenant_id,
            "user_id": user_id,
            "channel": channel,
            "locale": locale,
        }
        return cid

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
    ) -> None:
        conv = self.conversations.get(conversation_id)
        if conv is None or conv["tenant_id"] != tenant_id:
            raise LookupError("conversation not in tenant")
        self.messages.append(
            {
                "tenant_id": tenant_id,
                "conversation_id": conversation_id,
                "role": role,
                "content": content,
                "type": msg_type,
                "wa_message_id": wa_message_id,
                "cited_event_ids": list(cited_event_ids or []),
                "locale": locale,
                "parts": parts or [],
                "created_at": datetime.now().astimezone(),
            }
        )

    async def recent_chat_turns(self, tenant_id: str, conversation_id: str, limit: int) -> list[ChatTurn]:
        rows = [
            m
            for m in self.messages
            if m["tenant_id"] == tenant_id
            and m["conversation_id"] == conversation_id
            and m["role"] in ("user", "assistant")
        ]
        return [
            ChatTurn(m["role"], m["content"], tuple(m["cited_event_ids"]), m["created_at"])
            for m in rows[-limit:]
        ]

    async def inbound_seen(self, tenant_id: str, wa_message_id: str) -> bool:
        return any(m["tenant_id"] == tenant_id and m["wa_message_id"] == wa_message_id for m in self.messages)

    # --- AI accounting --------------------------------------------------------------------
    async def record_ai_usage(self, rec: UsageRecord) -> None:
        self.usage.append(rec)

    async def ai_spend_since(self, tenant_id: str, since: datetime) -> int:
        return sum(r.cost_paise for r in self.usage if r.tenant_id == tenant_id and r.created_at >= since)

    async def load_ai_policy_rows(self, tenant_id: str | None) -> list[dict[str, Any]]:
        return [r for r in self.policy_rows if r.get("tenant_id") in (None, tenant_id)]

    async def save_ai_policy_row(self, row: dict[str, Any]) -> None:
        self.policy_rows = [
            r
            for r in self.policy_rows
            if not (r.get("tenant_id") == row.get("tenant_id") and r.get("task") == row.get("task"))
        ]
        self.policy_rows.append(row)


def _cos(a: list[float], b: list[float]) -> float:
    if len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0
