"""Client for the gateway's control-action endpoint (contracts/additions/ai-brain.md §3).

ai-brain parses intent and checks permissions for a friendly reply, but the gateway is the system of
record: it re-authorises the actor, writes ``audit_logs``, persists snoozes / schedule overrides /
arming state, and publishes ``wm.cmd.config.changed`` or ``wm.cmd.emergency`` (R2). Tenant id is
sent only from the authenticated principal, never from model output (A03).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

import httpx

from ai_brain.contracts import iso, utcnow, uuid7
from ai_brain.observability import get_logger

log = get_logger(__name__)

ActionKind = Literal[
    "site.arm",
    "site.disarm",
    "site.status",
    "schedule.extend_hours",
    "schedule.holiday",
    "snooze.create",
    "emergency",
    "deterrence.trigger",
    "contacts.list",
    "alert.raise_platform",
]
ActionStatus = Literal["applied", "noop", "rejected", "unavailable", "error"]


@dataclass
class ActionRequest:
    tenant_id: str
    actor_user_id: str | None
    kind: ActionKind
    reason: str
    source: Literal["whatsapp", "web", "mobile", "system"] = "whatsapp"
    site_id: str | None = None
    camera_id: str | None = None
    rule_id: str | None = None
    alert_id: str | None = None
    params: dict[str, Any] = field(default_factory=dict)
    emergency: dict[str, Any] | None = None
    confirmed: bool = False
    conversation_id: str | None = None
    action_id: str = field(default_factory=uuid7)

    def payload(self) -> dict[str, Any]:
        body: dict[str, Any] = {
            "schema_version": 1,
            "action_id": self.action_id,
            "tenant_id": self.tenant_id,
            "actor_user_id": self.actor_user_id,
            "source": self.source,
            "kind": self.kind,
            "params": self.params,
            "confirmed": self.confirmed,
            "reason": self.reason[:500],
            "requested_at": iso(utcnow()),
        }
        for k in ("site_id", "camera_id", "rule_id", "alert_id", "conversation_id", "emergency"):
            v = getattr(self, k)
            if v is not None:
                body[k] = v
        return body


@dataclass
class ActionResult:
    status: ActionStatus
    result: dict[str, Any] = field(default_factory=dict)
    error_code: str | None = None
    error: str | None = None
    audit_id: str | None = None

    @property
    def ok(self) -> bool:
        return self.status in ("applied", "noop")


class ActionClient(Protocol):
    async def execute(self, req: ActionRequest) -> ActionResult: ...


class GatewayActionClient:
    def __init__(
        self,
        base_url: str,
        token: str | None,
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 8.0,
    ) -> None:
        self._url = base_url.rstrip("/") + "/internal/v1/actions"
        self._token = token
        self._client = client or httpx.AsyncClient(timeout=timeout_s, follow_redirects=False)
        self._timeout = timeout_s

    async def execute(self, req: ActionRequest) -> ActionResult:
        headers = {"X-WM-Tenant-Id": req.tenant_id, "Idempotency-Key": req.action_id}
        if self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        try:
            resp = await self._client.post(
                self._url, json=req.payload(), headers=headers, timeout=self._timeout
            )
        except httpx.HTTPError as exc:
            log.warning(
                "gateway_action_unreachable", tenant_id=req.tenant_id, kind=req.kind, error=type(exc).__name__
            )
            return ActionResult("unavailable", error_code="unreachable", error=type(exc).__name__)
        try:
            body = resp.json() if resp.content else {}
        except ValueError:
            body = {}
        if not isinstance(body, dict):
            body = {}
        if resp.status_code in (404, 405, 501):
            return ActionResult(
                "unavailable", error_code="not_implemented", error=str(body.get("title") or resp.status_code)
            )
        if resp.status_code >= 500:
            return ActionResult("unavailable", error_code="gateway_error", error=str(resp.status_code))
        if resp.status_code >= 400:
            raw_e = body.get("error")
            e4: dict[str, Any] = raw_e if isinstance(raw_e, dict) else {}
            return ActionResult(
                "rejected",
                error_code=str(
                    e4.get("code")
                    or {403: "forbidden", 409: "conflict", 422: "invalid"}.get(resp.status_code, "rejected")
                ),
                error=str(e4.get("message") or body.get("detail") or body.get("title") or ""),
            )
        raw_status = body.get("status")
        status: ActionStatus = raw_status if raw_status in ("noop", "rejected") else "applied"
        raw_res = body.get("result")
        res: dict[str, Any] = raw_res if isinstance(raw_res, dict) else {}
        raw_err = body.get("error")
        err: dict[str, Any] = raw_err if isinstance(raw_err, dict) else {}
        return ActionResult(
            status,
            result=res,
            error_code=err.get("code") if err else None,
            error=err.get("message") if err else None,
            audit_id=body.get("audit_id") if isinstance(body.get("audit_id"), str) else None,
        )

    async def aclose(self) -> None:
        await self._client.aclose()


class MemoryActionClient:
    """Test double: records requests; scripted responses per kind."""

    def __init__(self) -> None:
        self.requests: list[ActionRequest] = []
        self.responses: dict[str, ActionResult] = {}

    async def execute(self, req: ActionRequest) -> ActionResult:
        self.requests.append(req)
        return self.responses.get(req.kind, ActionResult("applied", {"echo": req.kind}))


class UnavailableActionClient:
    """Used when no gateway is configured: every action reports ``unavailable`` (safe default)."""

    async def execute(self, req: ActionRequest) -> ActionResult:
        return ActionResult(
            "unavailable", error_code="not_configured", error="gateway actions not configured"
        )
