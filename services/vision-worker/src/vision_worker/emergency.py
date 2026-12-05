"""Emergency controls from ``wm.cmd.emergency.<tenant_id|global>`` (blueprint §9, contract v1.1 R2).

Canonical payload: ``{schema_version, emergency_id, tenant_id|null, scope:{type, tenant_id?, site_id?,
camera_id?}, action, reason, actor_id, source, until?, at}``. The legacy scope shapes ``{type, id}`` and
``"type:id"`` are tolerated.

vision-worker acts on ``pause_analysis``/``resume_analysis``, ``lockdown``/``lift_lockdown``
(after-hours rules active now) and ``arm``/``disarm`` (site armed state used by the shutter,
loitering, escrow and closing-checklist features; contracts/additions/vision-worker.md §3.2).
``panic``/``end_panic`` is treated as a lockdown of its scope (all intrusion rules armed while
the gateway runs the call chain). ``mute``/``force_escalate`` are notifier/gateway concerns
and are ignored here. Every action auto-expires at ``until`` (if given).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import structlog

from vision_worker import metrics as m

log = structlog.get_logger(__name__)


@dataclass(frozen=True)
class Scope:
    kind: str  # global | tenant | site | camera
    id: str | None

    def covers(self, tenant_id: str, site_id: str, camera_id: str, owner_tenant: str | None) -> bool:
        if self.kind == "global":
            return True
        if owner_tenant is not None and owner_tenant != tenant_id:
            return False  # a tenant-scoped command can never touch another tenant's cameras
        if self.kind == "tenant":
            return self.id in (None, tenant_id)
        if self.kind == "site":
            return self.id == site_id
        if self.kind == "camera":
            return self.id == camera_id
        return False


def parse_scope(raw: Any, subject_tenant: str | None) -> Scope:
    if isinstance(raw, dict):
        kind = str(raw.get("type") or raw.get("kind") or "tenant")
        sid = raw.get("id")
        if kind == "tenant" and raw.get("tenant_id"):
            sid = raw["tenant_id"]
        if kind == "site" and raw.get("site_id"):
            sid = raw["site_id"]
        if kind == "camera" and raw.get("camera_id"):
            sid = raw["camera_id"]
        if kind == "global":
            sid = None
        return Scope(kind, str(sid) if sid is not None else None)
    if isinstance(raw, str):
        kind, _, sid = raw.partition(":")
        if kind in ("global", "tenant", "site", "camera"):
            return Scope(kind, sid or None)
    return Scope("global", None) if subject_tenant is None else Scope("tenant", subject_tenant)


@dataclass
class _Entry:
    action: str
    scope: Scope
    owner_tenant: str | None
    until: float | None
    reason: str


class EmergencyState:
    def __init__(self) -> None:
        self._entries: list[_Entry] = []

    def apply(self, subject_suffix: str, payload: dict[str, Any], now: float | None = None) -> bool:
        """Apply a command; returns True if vision-worker state changed."""
        action = str(payload.get("action", ""))
        owner = None if subject_suffix == "global" else subject_suffix
        scope = parse_scope(payload.get("scope"), owner)
        if owner is not None and scope.kind == "global":
            scope = Scope("tenant", owner)  # tenants cannot issue global commands
        if owner is not None and scope.kind == "tenant" and scope.id not in (None, owner):
            log.warning("emergency_foreign_tenant_scope_ignored", tenant=owner, scope_id=scope.id)
            return False
        body_tenant = payload.get("tenant_id")
        if owner is not None and body_tenant not in (None, owner):
            log.warning("emergency_tenant_mismatch_ignored", tenant=owner)
            return False
        action = _ALIASES.get(action, action)
        until = _parse_until(payload.get("until"))
        reason = str(payload.get("reason", ""))[:200]
        if action in ("pause_analysis", "lockdown", "arm"):
            self._entries = [e for e in self._entries if not (e.action == action and e.scope == scope)]
            self._entries.append(_Entry(action, scope, owner, until, reason))
        elif action in ("resume_analysis", "lift_lockdown", "disarm"):
            target = {"resume_analysis": "pause_analysis", "lift_lockdown": "lockdown", "disarm": "arm"}[
                action
            ]
            self._entries = [e for e in self._entries if not (e.action == target and e.scope == scope)]
        else:
            return False
        log.warning("emergency_applied", action=action, scope=scope.kind, scope_id=scope.id, tenant=owner)
        self._update_metric(now)
        return True

    def _active(self, now: float | None) -> list[_Entry]:
        now = datetime.now(UTC).timestamp() if now is None else now
        self._entries = [e for e in self._entries if e.until is None or e.until > now]
        return self._entries

    def is_paused(self, tenant_id: str, site_id: str, camera_id: str, now: float | None = None) -> bool:
        return any(
            e.action == "pause_analysis" and e.scope.covers(tenant_id, site_id, camera_id, e.owner_tenant)
            for e in self._active(now)
        )

    def is_lockdown(self, tenant_id: str, site_id: str, camera_id: str, now: float | None = None) -> bool:
        return any(
            e.action == "lockdown" and e.scope.covers(tenant_id, site_id, camera_id, e.owner_tenant)
            for e in self._active(now)
        )

    def is_armed(self, tenant_id: str, site_id: str, camera_id: str, now: float | None = None) -> bool:
        """Explicit site arm (BL-04 WhatsApp arm / BL-07 shutter auto-arm confirmed by the owner)."""
        return any(
            e.action == "arm" and e.scope.covers(tenant_id, site_id, camera_id, e.owner_tenant)
            for e in self._active(now)
        )

    def _update_metric(self, now: float | None) -> None:
        active = self._active(now)
        for kind in ("global", "tenant", "site", "camera"):
            m.PAUSED.labels(scope=kind).set(
                sum(1 for e in active if e.action == "pause_analysis" and e.scope.kind == kind)
            )


# R2 action -> internal action. ``panic`` arms the same rules as a lockdown for its scope; the
# legacy lift spellings are still accepted.
_ALIASES = {
    "panic": "lockdown",
    "end_panic": "lift_lockdown",
    "unlock": "lift_lockdown",
    "lockdown_off": "lift_lockdown",
    "end_lockdown": "lift_lockdown",
}


def _parse_until(v: Any) -> float | None:
    if not v:
        return None
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None
