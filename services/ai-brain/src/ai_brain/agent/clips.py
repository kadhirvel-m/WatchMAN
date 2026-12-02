"""Request clips from stream-gateway (``wm.cmd.clip.request.<tenant>.<camera>``, R1/R9) and await
``wm.cmd.clip.ready`` (WM_CTRL fan-out, ephemeral ordered consumer per replica)."""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from pydantic import ValidationError

from ai_brain.bus.bus import Bus, Envelope
from ai_brain.contracts import ClipReady, ClipRequest, iso, uuid7
from ai_brain.observability import get_logger

log = get_logger(__name__)


@dataclass
class PendingClip:
    request_id: str
    tenant_id: str
    camera_id: str
    created: float
    future: asyncio.Future[ClipReady]
    deliver_late: dict[str, Any] | None = None  # outbound context (phone, locale, caption) if we stop waiting
    caption: str = ""
    abandoned: bool = False  # requester stopped waiting; deliver asynchronously when ready


def clip_request_subject(tenant_id: str, camera_id: str) -> str:
    """Canonical lowercase UUIDs: WM_CMD partitions on the camera token (fnv1a % shards)."""
    return f"wm.cmd.clip.request.{uuid.UUID(tenant_id)}.{uuid.UUID(camera_id)}"


LateHandler = Callable[[PendingClip, ClipReady], Awaitable[None]]


@dataclass
class ClipBroker:
    bus: Bus
    timeout_s: float = 45.0
    max_seconds: int = 60
    on_late: LateHandler | None = None
    ttl_s: float = 600.0
    _pending: dict[str, PendingClip] = field(default_factory=dict)

    async def start(self) -> None:
        # Ephemeral per-replica subscription: every replica sees every "ready" and only acts on its own.
        await self.bus.subscribe("wm.cmd.clip.ready.*", "ai-brain-clip-ready", self._on_ready, ephemeral=True)

    async def _on_ready(self, env: Envelope) -> None:
        try:
            ready = ClipReady.model_validate(env.data)
        except ValidationError:
            return
        pending = self._pending.get(ready.request_id)
        if pending is None:
            return
        if ready.tenant_id != pending.tenant_id:  # never cross tenants, even on a forged message
            log.warning("clip_ready_tenant_mismatch", request_id=ready.request_id)
            return
        if not pending.abandoned and not pending.future.done():
            pending.future.set_result(ready)
            return
        # Requester stopped waiting: deliver asynchronously.
        self._pending.pop(ready.request_id, None)
        if pending.deliver_late is not None and self.on_late is not None:
            try:
                await self.on_late(pending, ready)
            except Exception as exc:
                log.warning("clip_late_delivery_failed", error=type(exc).__name__)

    async def request(
        self,
        *,
        tenant_id: str,
        site_id: str,
        camera_id: str,
        start: datetime,
        end: datetime,
        requested_by: str,
        event_id: str | None = None,
        wait: bool = True,
        deliver_late: dict[str, Any] | None = None,
        caption: str = "",
    ) -> tuple[str, ClipReady | None]:
        self._gc()
        if (end - start).total_seconds() > self.max_seconds:
            end = start + (end - start) * (self.max_seconds / (end - start).total_seconds())
        request_id = uuid7()
        loop = asyncio.get_running_loop()
        pending = PendingClip(
            request_id, tenant_id, camera_id, time.monotonic(), loop.create_future(), deliver_late, caption
        )
        self._pending[request_id] = pending
        msg = ClipRequest.model_validate(
            {
                "request_id": request_id,
                "tenant_id": tenant_id,
                "site_id": site_id,
                "camera_id": camera_id,
                "from": iso(start),
                "to": iso(end),
                "quality": "main",
                "reason": "assistant",
                "event_id": event_id,
                "requested_by": requested_by,
            }
        )
        await self.bus.publish(
            clip_request_subject(tenant_id, camera_id),
            msg.model_dump(by_alias=True, exclude_none=True),
            msg_id=request_id,
        )
        if not wait:
            return request_id, None
        try:
            ready = await asyncio.wait_for(asyncio.shield(pending.future), timeout=self.timeout_s)
        except TimeoutError:
            pending.abandoned = True
            return request_id, None
        self._pending.pop(request_id, None)
        return request_id, ready

    def _gc(self) -> None:
        now = time.monotonic()
        for rid in [r for r, p in self._pending.items() if now - p.created > self.ttl_s]:
            p = self._pending.pop(rid)
            if not p.future.done():
                p.future.cancel()
