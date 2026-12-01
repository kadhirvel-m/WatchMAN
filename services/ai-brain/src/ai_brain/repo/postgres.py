"""Supabase Postgres implementation of :class:`Store` (asyncpg, service role inside the cluster).

Every query filters on ``tenant_id`` explicitly even though the service role bypasses RLS, so a
bug elsewhere cannot widen tenant scope (P05/A03). Table shapes follow ``supabase/migrations``.
"""

from __future__ import annotations

import json
import re
import uuid
from datetime import date, datetime
from typing import Any

import asyncpg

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

TASK_TO_DB = {"chat": "assistant", "stt": "transcribe"}
TASK_FROM_DB = {v: k for k, v in TASK_TO_DB.items()}
STATUS_TO_DB = {"ok": "ok", "degraded": "fallback", "error": "error", "cache_hit": "ok"}
_HEX_REF = re.compile(r"^[0-9a-f]{4,32}$")
_EVENT_COLS = (
    "id::text, tenant_id::text, site_id::text, camera_id::text, rule_id, severity::text, started_at, ended_at, "
    "coalesce(confidence, 0)::float8, verification_status::text, attributes, snapshot_key, caption, feedback"
)
_ALERT_COLS = (
    "id::text, tenant_id::text, site_id::text, camera_id::text, event_id::text, rule_id, severity::text, status::text, "
    "coalesce(title->>'en',''), coalesce(title->>'ta',''), created_at, acknowledged_at"
)
REPORT_ROLES = ("tenant_owner", "tenant_admin", "site_manager")


def _sites(site_ids: frozenset[str] | None) -> list[str] | None:
    return None if site_ids is None else sorted(site_ids)


def _like_escape(s: str) -> str:
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _vec(v: list[float]) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in v) + "]"


def _event(r: asyncpg.Record) -> Event:
    return Event(
        id=r[0],
        tenant_id=r[1],
        site_id=r[2],
        camera_id=r[3],
        rule_id=r[4],
        severity=r[5],
        started_at=r[6],
        ended_at=r[7],
        confidence=float(r[8]),
        verification_status=r[9],
        attributes=r[10] or {},
        snapshot_key=r[11],
        caption=r[12],
        feedback=r[13],
    )


def _alert(r: asyncpg.Record) -> Alert:
    return Alert(
        id=r[0],
        tenant_id=r[1],
        site_id=r[2],
        camera_id=r[3],
        event_id=r[4],
        rule_id=r[5],
        severity=r[6],
        status=r[7],
        title_en=r[8],
        title_ta=r[9],
        created_at=r[10],
        acknowledged_at=r[11],
    )


async def _init_conn(conn: asyncpg.Connection) -> None:
    for typ in ("json", "jsonb"):
        await conn.set_type_codec(typ, encoder=json.dumps, decoder=json.loads, schema="pg_catalog")


class PgStore:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self._pool = pool

    @classmethod
    async def connect(cls, dsn: str, min_size: int = 1, max_size: int = 10) -> PgStore:
        pool = await asyncpg.create_pool(
            dsn,
            min_size=min_size,
            max_size=max_size,
            init=_init_conn,
            command_timeout=10,
            server_settings={"application_name": "ai-brain", "statement_timeout": "8000"},
        )
        return cls(pool)

    async def close(self) -> None:
        await self._pool.close()

    async def ping(self) -> None:
        async with self._pool.acquire(timeout=3) as c:
            await c.fetchval("select 1")

    # --- identity -------------------------------------------------------------------------
    async def _principal(self, tenant_id: str, where: str, arg: str) -> Principal | None:
        async with self._pool.acquire() as c:
            prof = await c.fetchrow(
                f"""select p.id::text, p.full_name, p.locale::text, p.timezone, p.phone_e164
                      from public.profiles p
                     where {where} and p.disabled_at is null and p.deleted_at is null""",
                arg,
            )
            if prof is None:
                return None
            rows = await c.fetch(
                """select m.scope_type::text, m.site_id::text, r.key,
                          coalesce(array_agg(rp.permission_key) filter (where rp.permission_key is not null), '{}')
                     from public.memberships m
                     join public.roles r on r.id = m.role_id and r.deleted_at is null
                     join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
                                          and t.status not in ('cancelled')
                     left join public.role_permissions rp on rp.role_id = m.role_id
                    where m.user_id = $1::uuid and m.tenant_id = $2::uuid and m.revoked_at is null
                      and (m.expires_at is null or m.expires_at > now())
                    group by m.id, m.scope_type, m.site_id, r.key""",
                prof[0],
                tenant_id,
            )
            tz = await c.fetchval("select timezone from public.tenants where id = $1::uuid", tenant_id)
        if not rows:
            return None
        roles = frozenset(r[2] for r in rows)
        perms = frozenset(p for r in rows for p in r[3])
        tenant_wide = any(r[0] == "tenant" for r in rows)
        site_ids = None if tenant_wide else frozenset(r[1] for r in rows if r[1])
        return Principal(
            tenant_id=tenant_id,
            user_id=prof[0],
            roles=roles,
            permissions=perms,
            site_ids=site_ids,
            locale=prof[2] or "ta",
            timezone=tz or prof[3] or "Asia/Kolkata",
            display_name=prof[1],
            phone_e164=prof[4],
        )

    async def resolve_user_by_phone(self, tenant_id: str, phone_e164: str) -> Principal | None:
        return await self._principal(
            tenant_id,
            "p.phone_e164 = $1 and p.whatsapp_opted_out_at is null and p.phone_invalid_at is null",
            phone_e164,
        )

    async def get_principal(self, tenant_id: str, user_id: str) -> Principal | None:
        return await self._principal(tenant_id, "p.id = $1::uuid", user_id)

    async def lookup_api_key(self, key_hash: str) -> ApiKeyRow | None:
        async with self._pool.acquire() as c:
            r = await c.fetchrow(
                """select id::text, tenant_id::text, scopes, site_ids, expires_at, revoked_at is not null
                     from public.api_keys where key_hash = $1""",
                key_hash,
            )
        if r is None:
            return None
        return ApiKeyRow(
            id=r[0],
            tenant_id=r[1],
            scopes=frozenset(r[2] or []),
            site_ids=frozenset(str(s) for s in r[3]) if r[3] else None,
            expires_at=r[4],
            revoked=bool(r[5]),
        )

    # --- topology -------------------------------------------------------------------------
    async def list_sites(self, tenant_id: str, site_ids: frozenset[str] | None) -> list[Site]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select id::text, tenant_id::text, name, code, kind, timezone, status from public.sites
                    where tenant_id = $1::uuid and deleted_at is null
                      and ($2::uuid[] is null or id = any($2::uuid[])) order by name""",
                tenant_id,
                _sites(site_ids),
            )
        return [Site(*r) for r in rows]

    async def list_cameras(self, tenant_id: str, site_ids: frozenset[str] | None) -> list[Camera]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select c.id::text, c.tenant_id::text, c.site_id::text, c.name, c.kind::text,
                          coalesce(h.status, c.status)::text, coalesce(h.reason, c.status_reason),
                          coalesce(h.last_frame_at, c.last_frame_at)
                     from public.cameras c
                     left join public.camera_health h on h.camera_id = c.id and h.tenant_id = c.tenant_id
                    where c.tenant_id = $1::uuid and c.deleted_at is null
                      and ($2::uuid[] is null or c.site_id = any($2::uuid[])) order by c.name""",
                tenant_id,
                _sites(site_ids),
            )
        return [Camera(*r) for r in rows]

    async def get_camera(self, tenant_id: str, camera_id: str) -> Camera | None:
        cams = [c for c in await self.list_cameras(tenant_id, None) if c.id == camera_id]
        return cams[0] if cams else None

    async def rule_names(self) -> dict[str, dict[str, str]]:
        async with self._pool.acquire() as c:
            rows = await c.fetch("select id, name from public.rule_definitions")
        return {r[0]: {"en": r[1].get("en", r[0]), "ta": r[1].get("ta", r[0])} for r in rows}

    async def staff_names(self, tenant_id: str) -> list[str]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select full_name from public.staff where tenant_id = $1::uuid and deleted_at is null
                      and anonymised_at is null""",
                tenant_id,
            )
        return [r[0] for r in rows]

    # --- events ---------------------------------------------------------------------------
    async def search_events(self, tenant_id: str, q: EventQuery) -> list[Event]:
        prefixes = [_like_escape(p) + "%" for p in q.rule_prefixes] or None
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                f"""select {_EVENT_COLS} from public.events
                     where tenant_id = $1::uuid and started_at >= $2 and started_at < $3 and not is_shadow
                       and ($4::uuid[] is null or site_id = any($4::uuid[]))
                       and ($5::uuid[] is null or camera_id = any($5::uuid[]))
                       and ($6::text[] is null or rule_id like any($6::text[]))
                       and ($7::text is null or severity >= $7::public.severity)
                     order by started_at limit $8""",
                tenant_id,
                q.start,
                q.end,
                _sites(q.site_ids),
                _sites(q.camera_ids),
                prefixes,
                q.min_severity,
                min(max(q.limit, 1), 500),
            )
        return [_event(r) for r in rows]

    async def get_events(self, tenant_id: str, event_ids: list[str]) -> list[Event]:
        ids = [i for i in event_ids if _is_uuid(i)]
        if not ids:
            return []
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                f"select {_EVENT_COLS} from public.events where tenant_id = $1::uuid and id = any($2::uuid[])",
                tenant_id,
                ids,
            )
        return [_event(r) for r in rows]

    async def find_events_by_ref(
        self, tenant_id: str, ref: str, site_ids: frozenset[str] | None
    ) -> list[Event]:
        if _is_uuid(ref):
            return [
                e
                for e in await self.get_events(tenant_id, [ref])
                if site_ids is None or e.site_id in site_ids
            ]
        r = ref.lower().replace("-", "")
        if not _HEX_REF.match(r):
            return []
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                f"""select {_EVENT_COLS} from public.events
                     where tenant_id = $1::uuid and started_at > now() - interval '35 days'
                       and replace(id::text, '-', '') like $2
                       and ($3::uuid[] is null or site_id = any($3::uuid[])) limit 5""",
                tenant_id,
                "%" + r,
                _sites(site_ids),
            )
        return [_event(x) for x in rows]

    async def count_events_by_rule(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: datetime, end: datetime
    ) -> dict[str, int]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select rule_id, count(*) from public.events
                    where tenant_id = $1::uuid and started_at >= $2 and started_at < $3 and not is_shadow
                      and ($4::uuid[] is null or site_id = any($4::uuid[])) group by rule_id""",
                tenant_id,
                start,
                end,
                _sites(site_ids),
            )
        return {r[0]: int(r[1]) for r in rows}

    async def has_embedding(self, tenant_id: str, event_id: str, model: str) -> bool:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                """select 1 from public.event_embeddings
                    where tenant_id = $1::uuid and event_id = $2::uuid and model = $3""",
                tenant_id,
                event_id,
                model,
            )
        return v is not None

    async def upsert_event_embedding(self, rec: EmbeddingRecord) -> None:
        async with self._pool.acquire() as c:
            await c.execute(
                """insert into public.event_embeddings
                     (event_id, event_started_at, model, tenant_id, site_id, camera_id, rule_id, caption, locale, embedding)
                   values ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9::public.locale,
                           $10::text::extensions.vector)
                   on conflict (event_id, model) do update
                     set caption = excluded.caption, embedding = excluded.embedding, locale = excluded.locale""",
                rec.event_id,
                rec.event_started_at,
                rec.model,
                rec.tenant_id,
                rec.site_id,
                rec.camera_id,
                rec.rule_id,
                rec.caption,
                rec.locale if rec.locale in ("en", "ta") else "en",
                _vec(rec.embedding),
            )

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
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select event_id::text,
                          (1 - (embedding operator(extensions.<=>) $6::text::extensions.vector))::float8
                     from public.event_embeddings
                    where tenant_id = $1::uuid and model = $2 and event_started_at >= $3 and event_started_at < $4
                      and ($5::uuid[] is null or site_id = any($5::uuid[]))
                    order by embedding operator(extensions.<=>) $6::text::extensions.vector
                    limit $7""",
                tenant_id,
                model,
                start,
                end,
                _sites(site_ids),
                _vec(vector),
                min(max(k, 1), 200),
            )
        return [(r[0], float(r[1])) for r in rows]

    async def keyword_search(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        terms: list[str],
        k: int,
    ) -> list[tuple[str, float]]:
        pats = ["%" + _like_escape(t) + "%" for t in terms if t][:12]
        if not pats:
            return []
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select e.event_id::text,
                          (select count(*) from unnest($6::text[]) p where e.caption ilike p)::float8
                            / cardinality($6::text[])
                     from public.event_embeddings e
                    where e.tenant_id = $1::uuid and e.event_started_at >= $2 and e.event_started_at < $3
                      and ($4::uuid[] is null or e.site_id = any($4::uuid[]))
                      and e.caption ilike any($6::text[])
                    order by 2 desc limit $5""",
                tenant_id,
                start,
                end,
                _sites(site_ids),
                min(max(k, 1), 200),
                pats,
            )
        return [(r[0], float(r[1])) for r in rows]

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
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                f"""select {_ALERT_COLS} from public.alerts
                     where tenant_id = $1::uuid and not is_shadow
                       and ($2::uuid[] is null or site_id = any($2::uuid[]))
                       and ($3::text[] is null or status::text = any($3::text[]))
                       and ($4::timestamptz is null or created_at >= $4)
                       and ($5::timestamptz is null or created_at < $5)
                     order by created_at desc limit $6""",
                tenant_id,
                _sites(site_ids),
                list(statuses) if statuses else None,
                start,
                end,
                min(max(limit, 1), 200),
            )
        return [_alert(r) for r in rows]

    async def get_alert(self, tenant_id: str, alert_id: str) -> Alert | None:
        if not _is_uuid(alert_id):
            return None
        async with self._pool.acquire() as c:
            r = await c.fetchrow(
                f"select {_ALERT_COLS} from public.alerts where tenant_id = $1::uuid and id = $2::uuid",
                tenant_id,
                alert_id,
            )
        return _alert(r) if r else None

    async def find_alerts_by_ref(
        self, tenant_id: str, ref: str, site_ids: frozenset[str] | None
    ) -> list[Alert]:
        if _is_uuid(ref):
            a = await self.get_alert(tenant_id, ref)
            return [a] if a and (site_ids is None or a.site_id in site_ids) else []
        r = ref.lower().replace("-", "")
        if not _HEX_REF.match(r):
            return []
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                f"""select {_ALERT_COLS} from public.alerts
                     where tenant_id = $1::uuid and created_at > now() - interval '35 days'
                       and replace(id::text, '-', '') like $2
                       and ($3::uuid[] is null or site_id = any($3::uuid[])) limit 5""",
                tenant_id,
                "%" + r,
                _sites(site_ids),
            )
        return [_alert(x) for x in rows]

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
        async with self._pool.acquire() as c:
            await c.execute(
                """insert into public.alert_acks (alert_id, tenant_id, user_id, action, via, note, at)
                   values ($1::uuid, $2::uuid, $3::uuid, $4::public.ack_action, $5::public.ack_via, $6, $7)
                   on conflict do nothing""",
                alert_id,
                tenant_id,
                user_id,
                action,
                via,
                note,
                at,
            )

    # --- reports --------------------------------------------------------------------------
    async def attendance(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: date, end: date
    ) -> list[AttendanceRow]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select a.staff_id::text, s.full_name, a.site_id::text, a.work_date, a.first_in_at, a.last_out_at,
                          a.source
                     from public.attendance a
                     join public.staff s on s.id = a.staff_id and s.tenant_id = a.tenant_id
                    where a.tenant_id = $1::uuid and a.work_date between $2 and $3
                      and ($4::uuid[] is null or a.site_id = any($4::uuid[]))
                    order by a.work_date, s.full_name limit 500""",
                tenant_id,
                start,
                end,
                _sites(site_ids),
            )
        return [AttendanceRow(*r) for r in rows]

    async def vehicles_seen(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        plate: str | None,
    ) -> list[VehicleRow]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select id::text, site_id::text, plate, entry_at, exit_at, dwell_seconds, status, expected,
                          entry_event_id::text, exit_event_id::text
                     from public.vehicles_seen
                    where tenant_id = $1::uuid and coalesce(entry_at, exit_at) >= $2 and coalesce(entry_at, exit_at) < $3
                      and ($4::uuid[] is null or site_id = any($4::uuid[]))
                      and ($5::text is null or plate like $5)
                    order by coalesce(entry_at, exit_at) limit 300""",
                tenant_id,
                start,
                end,
                _sites(site_ids),
                ("%" + _like_escape(plate.upper()) + "%") if plate else None,
            )
        return [VehicleRow(*r) for r in rows]

    async def bills_count(
        self, tenant_id: str, site_ids: frozenset[str] | None, start: datetime, end: datetime
    ) -> int | None:
        async with self._pool.acquire() as c:
            has_any = await c.fetchval(
                "select exists(select 1 from public.erp_records where tenant_id = $1::uuid and record_type = 'bill')",
                tenant_id,
            )
            if not has_any:
                return None
            v = await c.fetchval(
                """select count(*) from public.erp_records
                    where tenant_id = $1::uuid and record_type = 'bill' and occurred_at >= $2 and occurred_at < $3
                      and ($4::uuid[] is null or site_id = any($4::uuid[]))""",
                tenant_id,
                start,
                end,
                _sites(site_ids),
            )
        return int(v or 0)

    async def report_recipients(self) -> list[ReportRecipient]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select distinct m.tenant_id::text, s.id::text, p.id::text, p.phone_e164, p.locale::text,
                          coalesce(s.timezone, t.timezone)
                     from public.memberships m
                     join public.roles r on r.id = m.role_id and r.key = any($1::text[]) and r.deleted_at is null
                     join public.profiles p on p.id = m.user_id and p.phone_e164 is not null
                          and p.whatsapp_opt_in_at is not null and p.whatsapp_opted_out_at is null
                          and p.phone_invalid_at is null and p.disabled_at is null and p.deleted_at is null
                     join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
                          and t.status in ('active', 'grace')
                     join public.sites s on s.tenant_id = m.tenant_id and s.deleted_at is null and s.status = 'active'
                          and (m.site_id is null or s.id = m.site_id)
                    where m.revoked_at is null and (m.expires_at is null or m.expires_at > now())
                      and m.scope_type in ('tenant', 'site')
                      and coalesce((t.settings -> 'reports' ->> 'whatsapp_summary')::boolean, true)""",
                list(REPORT_ROLES),
            )
        return [ReportRecipient(*r) for r in rows]

    async def claim_report_run(
        self,
        tenant_id: str,
        site_id: str,
        kind: str,
        period_start: datetime,
        period_end: datetime,
        locale: str,
    ) -> bool:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                """insert into public.reports (tenant_id, site_id, kind, period_start, period_end, locale, status)
                   values ($1::uuid, $2::uuid, $3, $4, $5, $6::public.locale, 'pending')
                   on conflict do nothing returning id""",
                tenant_id,
                site_id,
                kind,
                period_start,
                period_end,
                locale,
            )
        return v is not None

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
        async with self._pool.acquire() as c:
            await c.execute(
                """update public.reports set status = $6, summary = $7::jsonb
                    where tenant_id = $1::uuid and site_id = $2::uuid and kind = $3 and period_start = $4
                      and locale = $5::public.locale""",
                tenant_id,
                site_id,
                kind,
                period_start,
                locale,
                status,
                summary,
            )

    # --- conversations --------------------------------------------------------------------
    async def get_or_create_conversation(
        self, tenant_id: str, user_id: str | None, phone_e164: str | None, channel: str, locale: str
    ) -> str:
        async with self._pool.acquire() as c, c.transaction():
            cid = await c.fetchval(
                """select id::text from public.conversations
                    where tenant_id = $1::uuid and user_id is not distinct from $2::uuid and channel = $3
                      and status = 'open' order by last_message_at desc limit 1""",
                tenant_id,
                user_id,
                channel,
            )
            if cid:
                return str(cid)
            return str(
                await c.fetchval(
                    """insert into public.conversations (tenant_id, user_id, phone_e164, channel, locale)
                       values ($1::uuid, $2::uuid, $3, $4, $5::public.locale) returning id::text""",
                    tenant_id,
                    user_id,
                    phone_e164,
                    channel,
                    locale if locale in ("en", "ta") else "ta",
                )
            )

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
        async with self._pool.acquire() as c, c.transaction():
            await c.execute(
                """insert into public.chat_messages
                     (tenant_id, conversation_id, role, type, wa_message_id, content, parts, tool_calls,
                      cited_event_ids, locale, input_tokens, output_tokens)
                   values ($1::uuid, $2::uuid, $3::public.chat_role, $4, $5, $6, $7::jsonb, $8::jsonb,
                           $9::uuid[], $10::public.locale, $11, $12)""",
                tenant_id,
                conversation_id,
                role,
                msg_type,
                wa_message_id,
                content,
                parts or [],
                tool_calls,
                [i for i in (cited_event_ids or []) if _is_uuid(i)],
                locale if locale in ("en", "ta") else None,
                input_tokens,
                output_tokens,
            )
            await c.execute(
                """update public.conversations set last_message_at = now(),
                          wa_session_expires_at = case when $3 = 'user' and channel = 'whatsapp'
                                                       then now() + interval '24 hours' else wa_session_expires_at end
                    where tenant_id = $1::uuid and id = $2::uuid""",
                tenant_id,
                conversation_id,
                role,
            )

    async def recent_chat_turns(self, tenant_id: str, conversation_id: str, limit: int) -> list[ChatTurn]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select role::text, coalesce(content, ''), cited_event_ids, created_at from public.chat_messages
                    where tenant_id = $1::uuid and conversation_id = $2::uuid and role in ('user', 'assistant')
                      and created_at > now() - interval '7 days' and redacted_at is null
                    order by created_at desc limit $3""",
                tenant_id,
                conversation_id,
                max(limit, 0),
            )
        return [ChatTurn(r[0], r[1], tuple(str(x) for x in (r[2] or [])), r[3]) for r in reversed(rows)]

    async def inbound_seen(self, tenant_id: str, wa_message_id: str) -> bool:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                """select 1 from public.chat_messages where tenant_id = $1::uuid and wa_message_id = $2
                      and created_at > now() - interval '4 days' limit 1""",
                tenant_id,
                wa_message_id,
            )
        return v is not None

    # --- AI accounting / policy -----------------------------------------------------------
    async def record_ai_usage(self, rec: UsageRecord) -> None:
        status = STATUS_TO_DB.get(rec.status, "ok")
        if rec.status == "error" and rec.error_kind == "timeout":
            status = "timeout"
        async with self._pool.acquire() as c:
            await c.execute(
                """insert into public.ai_usage (tenant_id, task, provider, model, request_id, status, input_tokens,
                                               output_tokens, latency_ms, cost_paise, at)
                   values ($1::uuid, $2::public.ai_task, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                   on conflict do nothing""",
                rec.tenant_id,
                TASK_TO_DB.get(rec.task, rec.task),
                rec.provider,
                rec.model,
                f"{rec.request_id or 'r'}:{uuid.uuid4().hex[:10]}",
                status,
                rec.input_tokens,
                rec.output_tokens,
                rec.latency_ms,
                rec.cost_paise,
                rec.created_at,
            )

    async def ai_spend_since(self, tenant_id: str, since: datetime) -> int:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                "select coalesce(sum(cost_paise), 0) from public.ai_usage where tenant_id = $1::uuid and at >= $2",
                tenant_id,
                since,
            )
        return int(v or 0)

    async def load_ai_policy_rows(self, tenant_id: str | None) -> list[dict[str, Any]]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select tenant_id::text, task::text, chain, daily_budget_paise, degrade_to, pii_redaction, enabled
                     from public.ai_provider_configs
                    where enabled and (tenant_id is null or tenant_id = $1::uuid)""",
                tenant_id,
            )
        out = []
        for r in rows:
            degrade = r[4]
            if isinstance(degrade, dict):
                degrade = [degrade]
            out.append(
                {
                    "tenant_id": r[0],
                    "task": TASK_FROM_DB.get(r[1], r[1]),
                    "chain": r[2],
                    "daily_budget_paise": r[3],
                    "degrade_chain": degrade,
                    "redact_pii": r[5],
                    "enabled": r[6],
                }
            )
        return out

    async def save_ai_policy_row(self, row: dict[str, Any]) -> None:
        task = TASK_TO_DB.get(str(row["task"]), str(row["task"]))
        async with self._pool.acquire() as c:
            await c.execute(
                """insert into public.ai_provider_configs (tenant_id, task, chain, enabled)
                   values ($1::uuid, $2::public.ai_task, $3::jsonb, true)
                   on conflict ((coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid)), task)
                   do update set chain = excluded.chain, enabled = true,
                                 version = public.ai_provider_configs.version + 1""",
                row.get("tenant_id"),
                task,
                row["chain"],
            )


def _is_uuid(v: str) -> bool:
    try:
        uuid.UUID(v)
    except (ValueError, AttributeError, TypeError):
        return False
    return True
