"""MCP server (streamable HTTP at ``/mcp``) exposing the assistant tools to WatchMAN staff / MCP clients.

Every request is authenticated (API key or JWT -> tenant scope) by the ASGI wrapper *and* again
inside the tool handler from the same request headers; tool arguments never carry tenant scope.
"""

from __future__ import annotations

import contextvars
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import mcp.types as mt
from mcp.server.lowlevel import Server
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager

from ai_brain.agent.chat_service import RateLimiter
from ai_brain.agent.permissions import can
from ai_brain.agent.tools import MCP_TOOL_NAMES, TOOLS, ToolContext, execute_tool
from ai_brain.auth import Authenticator, AuthError
from ai_brain.nlp.timeparse import default_range
from ai_brain.observability import get_logger
from ai_brain.repo.models import Principal

log = get_logger(__name__)

_current_principal: contextvars.ContextVar[Principal | None] = contextvars.ContextVar(
    "mcp_principal", default=None
)
ContextFactory = Callable[[Principal], ToolContext]
Scope = dict[str, Any]
ASGIApp = Callable[
    [Scope, Callable[[], Awaitable[dict[str, Any]]], Callable[[dict[str, Any]], Awaitable[None]]],
    Awaitable[None],
]

INSTRUCTIONS = (
    "WatchMAN support tools. All data is scoped to the tenant of your credential. Event refs look like #1a2b3c4d; "
    "times are Asia/Kolkata. Cite refs and times when answering."
)


class McpGateway:
    def __init__(self, auth: Authenticator, make_ctx: ContextFactory, rate: RateLimiter) -> None:
        self._auth = auth
        self._make_ctx = make_ctx
        self._rate = rate
        self.server: Server[Any] = Server(
            "watchman-ai-brain",
            version="1.0.0",
            instructions=INSTRUCTIONS,
            on_list_tools=self._list_tools,
            on_call_tool=self._call_tool,
        )
        self.sessions = StreamableHTTPSessionManager(app=self.server, stateless=True, json_response=True)

    async def _principal_from_ctx(self, ctx: Any) -> Principal:
        req = getattr(ctx, "request", None)
        headers = getattr(req, "headers", None)
        if headers is not None:
            return await self._auth.principal(headers.get("authorization"), headers.get("x-api-key"), "mcp")
        p = _current_principal.get()
        if p is None:
            raise AuthError("unauthenticated")
        return p

    async def _list_tools(self, ctx: Any, params: mt.PaginatedRequestParams | None) -> mt.ListToolsResult:
        try:
            principal = await self._principal_from_ctx(ctx)
        except AuthError:
            return mt.ListToolsResult(tools=[])
        tools = [
            mt.Tool(
                name=t.name,
                description=t.description,
                input_schema=t.json_schema(),
                annotations=mt.ToolAnnotations(
                    read_only_hint=not t.side_effect,
                    destructive_hint=False,
                    idempotent_hint=not t.side_effect,
                ),
            )
            for name in MCP_TOOL_NAMES
            if (t := TOOLS[name]) and can(principal, t.permission)
        ]
        return mt.ListToolsResult(tools=tools)

    async def _call_tool(self, ctx: Any, params: mt.CallToolRequestParams) -> mt.CallToolResult:
        try:
            principal = await self._principal_from_ctx(ctx)
        except AuthError as exc:
            return _error(f"unauthorized: {exc}")
        if not await self._rate.allow_async(f"mcp:{principal.tenant_id}:{principal.user_id}"):
            return _error("rate limited; retry in a minute")
        args = params.arguments or {}
        if not isinstance(args, dict):
            return _error("arguments must be an object")
        tctx = self._make_ctx(principal)
        if params.name == "ack_alert":
            # MCP callers confirm explicitly through the argument; the note is mandatory for audit.
            tctx.user_text = "ack" if args.get("confirm") is True else ""
        result = await execute_tool(tctx, params.name, args)
        payload = {
            "status": result.status,
            "summary": result.summary_en,
            "data": result.data,
            "next_actions": result.next_actions,
            "citations": [c.__dict__ for c in tctx.citations.values()],
            "parts": tctx.parts,
        }
        log.info("mcp_tool_called", tenant_id=principal.tenant_id, tool=params.name, status=result.status)
        return mt.CallToolResult(
            content=[
                mt.TextContent(type="text", text=json.dumps(payload, ensure_ascii=False, default=str)[:20000])
            ],
            structured_content=json.loads(json.dumps(payload, default=str)),
            is_error=result.status == "error",
        )

    def asgi(self) -> ASGIApp:
        async def app(scope: Scope, receive: Any, send: Any) -> None:
            if scope.get("type") != "http":
                return
            headers = {k.decode().lower(): v.decode() for k, v in scope.get("headers", [])}
            try:
                principal = await self._auth.principal(
                    headers.get("authorization"), headers.get("x-api-key"), "mcp"
                )
            except AuthError as exc:
                body = json.dumps({"error": "unauthorized", "detail": str(exc)}).encode()
                await send(
                    {
                        "type": "http.response.start",
                        "status": exc.status,
                        "headers": [(b"content-type", b"application/json"), (b"www-authenticate", b"Bearer")],
                    }
                )
                await send({"type": "http.response.body", "body": body})
                return
            token = _current_principal.set(principal)
            try:
                await self.sessions.handle_request(scope, receive, send)
            finally:
                _current_principal.reset(token)

        return app

    @asynccontextmanager
    async def run(self) -> AsyncIterator[None]:
        async with self.sessions.run():
            yield


def _error(msg: str) -> mt.CallToolResult:
    return mt.CallToolResult(content=[mt.TextContent(type="text", text=msg)], is_error=True)


def default_ctx_factory(store: Any, **kw: Any) -> ContextFactory:
    def make(p: Principal) -> ToolContext:
        now = datetime.now(UTC)
        return ToolContext(
            principal=p, store=store, now=now, default_range=default_range(now), locale="en", **kw
        )

    return make
