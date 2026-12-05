"""Persistence for the competitor-backlog features (BL-04 confirmations, BL-07 / BL-22 duty prompts).

Kept separate from :class:`~ai_brain.repo.models.Store` so the core assistant store stays stable.
Tables are specified in ``contracts/additions/ai-brain.md`` §6 (owned by ``supabase/migrations``):
``assistant_pending_actions``, ``duty_check_configs``, ``duty_check_runs``. Every method takes
``tenant_id`` and implementations filter on it (P05/A03).
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from typing import Any, Literal, Protocol

DutyKind = Literal["watchman", "closing"]
DutyStatus = Literal["pending", "ok", "issue", "missed"]


@dataclass(frozen=True)
class DutyContact:
    user_id: str
    phone_e164: str
    locale: str = "ta"


@dataclass(frozen=True)
class DutyConfig:
    tenant_id: str
    site_id: str
    kind: DutyKind
    enabled: bool = True
    timezone: str = "Asia/Kolkata"
    start: str = "22:00"  # watchman: first check; closing: closing time
    end: str = "06:00"  # watchman: last check
    interval_min: int = 60  # watchman: one check per interval
    window_min: int = 10  # minutes to answer before "missed"
    recipients: tuple[DutyContact, ...] = ()  # watchman(s) / closing manager(s)
    escalate_to: tuple[DutyContact, ...] = ()  # owner(s) told about a missed check / issue
    items: tuple[dict[str, Any], ...] = ()  # closing checklist items [{key, label:{en,ta}}]
    site_name: str = ""


@dataclass(frozen=True)
class DutyRun:
    id: str
    tenant_id: str
    site_id: str
    kind: DutyKind
    slot_at: datetime
    due_at: datetime
    status: DutyStatus = "pending"
    sent_at: datetime | None = None
    responder_user_id: str | None = None
    responded_at: datetime | None = None
    note: str | None = None
    payload: dict[str, Any] = field(default_factory=dict)


class FeatureStore(Protocol):
    # BL-04 confirmations
    async def put_pending_action(
        self, tenant_id: str, user_id: str, token: str, payload: dict[str, Any], expires_at: datetime
    ) -> None: ...
    async def take_pending_action(
        self, tenant_id: str, user_id: str, token: str | None, now: datetime
    ) -> dict[str, Any] | None: ...
    async def has_pending_action(self, tenant_id: str, user_id: str, now: datetime) -> bool: ...

    # BL-07 / BL-22 duty prompts
    async def duty_configs(self) -> list[DutyConfig]: ...
    async def claim_duty_run(self, run: DutyRun) -> bool: ...
    async def get_duty_run(self, tenant_id: str, run_id: str) -> DutyRun | None: ...
    async def resolve_duty_run(
        self,
        tenant_id: str,
        run_id: str,
        status: DutyStatus,
        responder_user_id: str | None,
        at: datetime,
        note: str | None = None,
    ) -> bool: ...
    async def due_duty_runs(self, now: datetime) -> list[DutyRun]: ...
    async def duty_runs(
        self, tenant_id: str, site_id: str, kind: DutyKind, start: datetime, end: datetime
    ) -> list[DutyRun]: ...

    # BL-11 per-tenant daily VLM spend of prompt-compiled rules
    async def prompt_rule_spend(self, tenant_id: str, day: date) -> int: ...
    async def add_prompt_rule_spend(self, tenant_id: str, day: date, paise: int) -> int: ...


@dataclass
class InMemoryFeatureStore:
    pending: dict[tuple[str, str], tuple[str, dict[str, Any], datetime]] = field(default_factory=dict)
    configs: list[DutyConfig] = field(default_factory=list)
    runs: dict[str, DutyRun] = field(default_factory=dict)
    spend: dict[tuple[str, date], int] = field(default_factory=dict)

    async def prompt_rule_spend(self, tenant_id: str, day: date) -> int:
        return self.spend.get((tenant_id, day), 0)

    async def add_prompt_rule_spend(self, tenant_id: str, day: date, paise: int) -> int:
        k = (tenant_id, day)
        self.spend[k] = self.spend.get(k, 0) + max(0, int(paise))
        return self.spend[k]

    async def put_pending_action(
        self, tenant_id: str, user_id: str, token: str, payload: dict[str, Any], expires_at: datetime
    ) -> None:
        self.pending[(tenant_id, user_id)] = (token, dict(payload), expires_at)

    async def take_pending_action(
        self, tenant_id: str, user_id: str, token: str | None, now: datetime
    ) -> dict[str, Any] | None:
        hit = self.pending.get((tenant_id, user_id))
        if hit is None:
            return None
        tok, payload, exp = hit
        if token is not None and token != tok:
            return None
        del self.pending[(tenant_id, user_id)]
        return payload if exp > now else None

    async def has_pending_action(self, tenant_id: str, user_id: str, now: datetime) -> bool:
        hit = self.pending.get((tenant_id, user_id))
        return hit is not None and hit[2] > now

    async def duty_configs(self) -> list[DutyConfig]:
        return [c for c in self.configs if c.enabled]

    async def claim_duty_run(self, run: DutyRun) -> bool:
        for r in self.runs.values():
            if (r.tenant_id, r.site_id, r.kind, r.slot_at) == (
                run.tenant_id,
                run.site_id,
                run.kind,
                run.slot_at,
            ):
                return False
        self.runs[run.id] = run
        return True

    async def get_duty_run(self, tenant_id: str, run_id: str) -> DutyRun | None:
        r = self.runs.get(run_id)
        return r if r is not None and r.tenant_id == tenant_id else None

    async def resolve_duty_run(
        self,
        tenant_id: str,
        run_id: str,
        status: DutyStatus,
        responder_user_id: str | None,
        at: datetime,
        note: str | None = None,
    ) -> bool:
        r = self.runs.get(run_id)
        if r is None or r.tenant_id != tenant_id or r.status != "pending":
            return False
        self.runs[run_id] = replace(
            r, status=status, responder_user_id=responder_user_id, responded_at=at, note=note
        )
        return True

    async def due_duty_runs(self, now: datetime) -> list[DutyRun]:
        return sorted(
            (r for r in self.runs.values() if r.status == "pending" and r.due_at <= now),
            key=lambda r: r.due_at,
        )

    async def duty_runs(
        self, tenant_id: str, site_id: str, kind: DutyKind, start: datetime, end: datetime
    ) -> list[DutyRun]:
        return sorted(
            (
                r
                for r in self.runs.values()
                if r.tenant_id == tenant_id
                and r.site_id == site_id
                and r.kind == kind
                and start <= r.slot_at < end
            ),
            key=lambda r: r.slot_at,
        )


def _contacts(raw: Any) -> tuple[DutyContact, ...]:
    out: list[DutyContact] = []
    for c in raw if isinstance(raw, list) else []:
        if isinstance(c, dict) and c.get("user_id") and c.get("phone_e164"):
            out.append(
                DutyContact(
                    str(c["user_id"]), str(c["phone_e164"]), "ta" if c.get("locale") == "ta" else "en"
                )
            )
    return tuple(out)


def _run(r: Any) -> DutyRun:
    payload = r["payload"]
    if isinstance(payload, str):
        payload = json.loads(payload)
    return DutyRun(
        id=r["id"],
        tenant_id=r["tenant_id"],
        site_id=r["site_id"],
        kind=r["kind"],
        slot_at=r["slot_at"],
        due_at=r["due_at"],
        status=r["status"],
        sent_at=r["sent_at"],
        responder_user_id=r["responder_user_id"],
        responded_at=r["responded_at"],
        note=r["note"],
        payload=payload or {},
    )


_RUN_COLS = (
    "id::text, tenant_id::text, site_id::text, kind, slot_at, due_at, status, sent_at, "
    "responder_user_id::text, responded_at, note, payload"
)


class PgFeatureStore:
    """asyncpg implementation over the tables in contracts/additions/ai-brain.md §6."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def prompt_rule_spend(self, tenant_id: str, day: date) -> int:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                "select paise from public.prompt_rule_vlm_spend where tenant_id = $1::uuid and day = $2",
                tenant_id,
                day,
            )
        return int(v or 0)

    async def add_prompt_rule_spend(self, tenant_id: str, day: date, paise: int) -> int:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                """insert into public.prompt_rule_vlm_spend (tenant_id, day, paise, calls)
                   values ($1::uuid, $2, $3, 1)
                   on conflict (tenant_id, day) do update
                   set paise = prompt_rule_vlm_spend.paise + excluded.paise,
                       calls = prompt_rule_vlm_spend.calls + 1, updated_at = now()
                   returning paise""",
                tenant_id,
                day,
                max(0, int(paise)),
            )
        return int(v or 0)

    async def put_pending_action(
        self, tenant_id: str, user_id: str, token: str, payload: dict[str, Any], expires_at: datetime
    ) -> None:
        async with self._pool.acquire() as c:
            await c.execute(
                """insert into public.assistant_pending_actions (tenant_id, user_id, token, payload, expires_at)
                   values ($1::uuid, $2::uuid, $3, $4::jsonb, $5)
                   on conflict (tenant_id, user_id) do update
                   set token = excluded.token, payload = excluded.payload, expires_at = excluded.expires_at,
                       created_at = now(), consumed_at = null""",
                tenant_id,
                user_id,
                token,
                json.dumps(payload),
                expires_at,
            )

    async def take_pending_action(
        self, tenant_id: str, user_id: str, token: str | None, now: datetime
    ) -> dict[str, Any] | None:
        async with self._pool.acquire() as c:
            row = await c.fetchrow(
                """update public.assistant_pending_actions set consumed_at = $4
                   where tenant_id = $1::uuid and user_id = $2::uuid and consumed_at is null
                     and expires_at > $4 and ($3::text is null or token = $3)
                   returning payload""",
                tenant_id,
                user_id,
                token,
                now,
            )
        if row is None:
            return None
        payload = row["payload"]
        result: dict[str, Any] = json.loads(payload) if isinstance(payload, str) else dict(payload)
        return result

    async def has_pending_action(self, tenant_id: str, user_id: str, now: datetime) -> bool:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                """select 1 from public.assistant_pending_actions
                   where tenant_id = $1::uuid and user_id = $2::uuid and consumed_at is null and expires_at > $3""",
                tenant_id,
                user_id,
                now,
            )
        return v is not None

    async def duty_configs(self) -> list[DutyConfig]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                """select d.tenant_id::text, d.site_id::text, d.kind, d.config, s.name, coalesce(s.timezone, 'Asia/Kolkata')
                   from public.duty_check_configs d join public.sites s on s.id = d.site_id and s.tenant_id = d.tenant_id
                   where d.enabled and s.deleted_at is null"""
            )
        out: list[DutyConfig] = []
        for r in rows:
            cfg = r[3] if isinstance(r[3], dict) else json.loads(r[3] or "{}")
            out.append(
                DutyConfig(
                    tenant_id=r[0],
                    site_id=r[1],
                    kind=r[2],
                    timezone=str(cfg.get("timezone") or r[5]),
                    start=str(cfg.get("start", "22:00")),
                    end=str(cfg.get("end", "06:00")),
                    interval_min=int(cfg.get("interval_min", 60)),
                    window_min=int(cfg.get("window_min", 10)),
                    recipients=_contacts(cfg.get("recipients")),
                    escalate_to=_contacts(cfg.get("escalate_to")),
                    items=tuple(i for i in cfg.get("items", []) if isinstance(i, dict)),
                    site_name=r[4] or "",
                )
            )
        return out

    async def claim_duty_run(self, run: DutyRun) -> bool:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                """insert into public.duty_check_runs (id, tenant_id, site_id, kind, slot_at, due_at, status, sent_at, payload)
                   values ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, 'pending', $7, $8::jsonb)
                   on conflict (tenant_id, site_id, kind, slot_at) do nothing returning id""",
                run.id or str(uuid.uuid4()),
                run.tenant_id,
                run.site_id,
                run.kind,
                run.slot_at,
                run.due_at,
                run.sent_at,
                json.dumps(run.payload),
            )
        return v is not None

    async def get_duty_run(self, tenant_id: str, run_id: str) -> DutyRun | None:
        async with self._pool.acquire() as c:
            r = await c.fetchrow(
                f"select {_RUN_COLS} from public.duty_check_runs where tenant_id = $1::uuid and id = $2::uuid",  # noqa: S608
                tenant_id,
                run_id,
            )
        return _run(r) if r is not None else None

    async def resolve_duty_run(
        self,
        tenant_id: str,
        run_id: str,
        status: DutyStatus,
        responder_user_id: str | None,
        at: datetime,
        note: str | None = None,
    ) -> bool:
        async with self._pool.acquire() as c:
            v = await c.fetchval(
                """update public.duty_check_runs set status = $3, responder_user_id = $4::uuid, responded_at = $5, note = $6
                   where tenant_id = $1::uuid and id = $2::uuid and status = 'pending' returning id""",
                tenant_id,
                run_id,
                status,
                responder_user_id,
                at,
                note,
            )
        return v is not None

    async def due_duty_runs(self, now: datetime) -> list[DutyRun]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                f"select {_RUN_COLS} from public.duty_check_runs where status = 'pending' and due_at <= $1 "  # noqa: S608
                "order by due_at limit 200",
                now,
            )
        return [_run(r) for r in rows]

    async def duty_runs(
        self, tenant_id: str, site_id: str, kind: DutyKind, start: datetime, end: datetime
    ) -> list[DutyRun]:
        async with self._pool.acquire() as c:
            rows = await c.fetch(
                f"select {_RUN_COLS} from public.duty_check_runs where tenant_id = $1::uuid and site_id = $2::uuid "  # noqa: S608
                "and kind = $3 and slot_at >= $4 and slot_at < $5 order by slot_at",
                tenant_id,
                site_id,
                kind,
                start,
                end,
            )
        return [_run(r) for r in rows]
