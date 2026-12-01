"""Anthropic Claude via the Messages REST API - direct, or through Google Vertex AI.

Claude on AWS Bedrock is served by :mod:`bedrock` (Converse API) using an ``anthropic.*`` model id.
"""

from __future__ import annotations

import time
from typing import Any, Literal

import httpx

from ai_brain.router.providers.base import HttpProvider, elapsed_ms, parse_json_args
from ai_brain.router.providers.gcp_auth import TokenSource
from ai_brain.router.types import (
    CallOptions,
    Capability,
    ChatRequest,
    ChatResult,
    ErrorKind,
    ProviderError,
    ToolCall,
    Usage,
)

ANTHROPIC_VERSION = "2026-10-21"
VERTEX_ANTHROPIC_VERSION = "vertex-2023-10-16"


class AnthropicProvider(HttpProvider):
    capabilities = frozenset({Capability.CHAT, Capability.VISION})
    external = True

    def __init__(
        self,
        *,
        transport: Literal["direct", "vertex"] = "direct",
        api_key: str | None = None,
        base_url: str = "https://api.anthropic.com",
        vertex_project: str | None = None,
        vertex_region: str = "global",
        tokens: TokenSource | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        super().__init__(client)
        self.transport = transport
        self.name = "anthropic" if transport == "direct" else "anthropic-vertex"
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._vertex_project = vertex_project
        self._vertex_region = vertex_region
        self._tokens = tokens
        if transport == "direct" and not api_key:
            raise ValueError("anthropic direct transport requires an API key")
        if transport == "vertex" and (not vertex_project or tokens is None):
            raise ValueError("anthropic vertex transport requires project and token source")

    # ------------------------------------------------------------------------------------
    @staticmethod
    def build_messages(req: ChatRequest) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for m in req.messages:
            if m.role == "tool":
                block = {
                    "type": "tool_result",
                    "tool_use_id": m.tool_call_id or "",
                    "content": m.text,
                    "is_error": m.is_error,
                }
                # all tool results for one assistant turn go in a single user message
                if out and out[-1]["role"] == "user" and _all_tool_results(out[-1]["content"]):
                    out[-1]["content"].append(block)
                else:
                    out.append({"role": "user", "content": [block]})
                continue
            if m.role == "assistant":
                raw = (m.provider_raw or {}).get("anthropic_content")
                if isinstance(raw, list) and raw:
                    out.append({"role": "assistant", "content": raw})
                    continue
                content: list[dict[str, Any]] = []
                if m.text:
                    content.append({"type": "text", "text": m.text})
                for tc in m.tool_calls:
                    content.append({"type": "tool_use", "id": tc.id, "name": tc.name, "input": tc.arguments})
                out.append({"role": "assistant", "content": content or [{"type": "text", "text": "."}]})
                continue
            ucontent: list[dict[str, Any]] = [
                {"type": "image", "source": {"type": "base64", "media_type": img.mime, "data": img.data_b64}}
                for img in m.images
            ]
            ucontent.append({"type": "text", "text": m.text or "."})
            out.append({"role": "user", "content": ucontent})
        return out

    def build_body(self, req: ChatRequest, model: str) -> dict[str, Any]:
        body: dict[str, Any] = {"max_tokens": req.max_tokens, "messages": self.build_messages(req)}
        if req.system:
            # Stable system prompt first, cache breakpoint on it (prompt caching).
            body["system"] = [{"type": "text", "text": req.system, "cache_control": {"type": "ephemeral"}}]
        if req.tools:
            tools = [
                {"name": t.name, "description": t.description, "input_schema": t.parameters, "strict": True}
                for t in req.tools
            ]
            tools[-1]["cache_control"] = {"type": "ephemeral"}
            body["tools"] = tools
            body["tool_choice"] = {"type": "auto"}
        output_config: dict[str, Any] = {"effort": req.effort}
        if req.json_schema is not None and not req.tools:
            output_config["format"] = {"type": "json_schema", "schema": req.json_schema}
        body["output_config"] = output_config
        if self.transport == "direct":
            body["model"] = model
        else:
            body["anthropic_version"] = VERTEX_ANTHROPIC_VERSION
        return body

    async def _request(self, body: dict[str, Any], model: str, timeout_s: float) -> dict[str, Any]:
        if self.transport == "direct":
            headers = {
                "x-api-key": self._api_key or "",
                "anthropic-version": ANTHROPIC_VERSION,
                "content-type": "application/json",
            }
            return await self._post_json(f"{self._base_url}/v1/messages", body, headers, timeout_s)
        assert self._tokens is not None
        try:
            tok = await self._tokens.token()
        except Exception as exc:
            raise ProviderError(self.name, ErrorKind.AUTH, f"credential error: {type(exc).__name__}") from exc
        region = self._vertex_region
        host = "aiplatform.googleapis.com" if region == "global" else f"{region}-aiplatform.googleapis.com"
        url = (
            f"https://{host}/v1/projects/{self._vertex_project}/locations/{region}"
            f"/publishers/anthropic/models/{model}:rawPredict"
        )
        return await self._post_json(
            url, body, {"Authorization": f"Bearer {tok}", "content-type": "application/json"}, timeout_s
        )

    async def chat(self, req: ChatRequest, opts: CallOptions) -> ChatResult:
        t0 = time.perf_counter()
        data = await self._request(self.build_body(req, opts.model), opts.model, opts.timeout_s)
        stop = str(data.get("stop_reason") or "")
        if stop == "refusal":
            raise ProviderError(self.name, ErrorKind.REFUSAL, "model refused")
        content = data.get("content")
        if not isinstance(content, list):
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "missing content")
        texts: list[str] = []
        calls: list[ToolCall] = []
        for block in content:
            btype = block.get("type")
            if btype == "text":
                texts.append(str(block.get("text", "")))
            elif btype == "tool_use":
                calls.append(
                    ToolCall(
                        id=str(block.get("id")),
                        name=str(block.get("name")),
                        arguments=parse_json_args(block.get("input")),
                    )
                )
        u = data.get("usage") or {}
        cache_read = int(u.get("cache_read_input_tokens", 0) or 0)
        # Normalise: Usage.input_tokens = all non-write input incl. cache reads.
        usage = Usage(
            input_tokens=int(u.get("input_tokens", 0)) + cache_read,
            output_tokens=int(u.get("output_tokens", 0)),
            cached_input_tokens=cache_read,
            cache_write_tokens=int(u.get("cache_creation_input_tokens", 0) or 0),
        )
        return ChatResult(
            text="".join(texts),
            tool_calls=calls,
            finish_reason="tool_calls" if calls else (stop or "end_turn"),
            usage=usage,
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
            provider_raw={"anthropic_content": content},
        )

    async def health(self) -> dict[str, Any]:
        return {"configured": True, "transport": self.transport}


def _all_tool_results(content: Any) -> bool:
    return (
        isinstance(content, list) and bool(content) and all(b.get("type") == "tool_result" for b in content)
    )
