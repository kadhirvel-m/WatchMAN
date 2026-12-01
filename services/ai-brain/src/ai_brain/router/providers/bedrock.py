"""AWS Bedrock via the Converse API (Claude ``anthropic.*`` models and others), SigV4-signed."""

from __future__ import annotations

import json
import time
from typing import Any
from urllib.parse import quote

import httpx

from ai_brain.router.providers.base import HttpProvider, elapsed_ms, parse_json_args
from ai_brain.router.providers.sigv4 import AwsCredentials, sign_request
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


class BedrockProvider(HttpProvider):
    name = "bedrock"
    capabilities = frozenset({Capability.CHAT, Capability.VISION})
    external = True

    def __init__(self, region: str, creds: AwsCredentials, client: httpx.AsyncClient | None = None) -> None:
        super().__init__(client)
        self.region = region
        self._creds = creds

    @staticmethod
    def build_body(req: ChatRequest) -> dict[str, Any]:
        msgs: list[dict[str, Any]] = []
        for m in req.messages:
            if m.role == "tool":
                block = {
                    "toolResult": {
                        "toolUseId": m.tool_call_id or "",
                        "content": [{"text": m.text}],
                        "status": "error" if m.is_error else "success",
                    }
                }
                if (
                    msgs
                    and msgs[-1]["role"] == "user"
                    and all("toolResult" in b for b in msgs[-1]["content"])
                ):
                    msgs[-1]["content"].append(block)
                else:
                    msgs.append({"role": "user", "content": [block]})
                continue
            content: list[dict[str, Any]] = []
            if m.text:
                content.append({"text": m.text})
            for img in m.images:
                fmt = img.mime.split("/")[-1].replace("jpg", "jpeg")
                content.append({"image": {"format": fmt, "source": {"bytes": img.data_b64}}})
            for tc in m.tool_calls:
                content.append({"toolUse": {"toolUseId": tc.id, "name": tc.name, "input": tc.arguments}})
            msgs.append({"role": m.role, "content": content or [{"text": "."}]})
        body: dict[str, Any] = {"messages": msgs, "inferenceConfig": {"maxTokens": req.max_tokens}}
        if req.system:
            body["system"] = [{"text": req.system}]
        if req.tools:
            body["toolConfig"] = {
                "tools": [
                    {
                        "toolSpec": {
                            "name": t.name,
                            "description": t.description,
                            "inputSchema": {"json": t.parameters},
                        }
                    }
                    for t in req.tools
                ],
                "toolChoice": {"auto": {}},
            }
        elif req.json_schema is not None:
            body["system"] = [
                *(body.get("system") or []),
                {
                    "text": "Reply with ONLY a JSON object matching this schema: "
                    + json.dumps(req.json_schema)
                },
            ]
        return body

    async def chat(self, req: ChatRequest, opts: CallOptions) -> ChatResult:
        t0 = time.perf_counter()
        url = (
            f"https://bedrock-runtime.{self.region}.amazonaws.com/model/{quote(opts.model, safe='')}/converse"
        )
        payload = json.dumps(self.build_body(req), ensure_ascii=False).encode()
        headers = sign_request(
            method="POST",
            url=url,
            headers={"content-type": "application/json"},
            body=payload,
            creds=self._creds,
            region=self.region,
            service="bedrock",
        )
        data = await self._post_json(url, None, headers, opts.timeout_s, content=payload)
        msg = ((data.get("output") or {}).get("message")) or {}
        texts: list[str] = []
        calls: list[ToolCall] = []
        for block in msg.get("content") or []:
            if "text" in block:
                texts.append(str(block["text"]))
            elif "toolUse" in block:
                tu = block["toolUse"]
                calls.append(
                    ToolCall(
                        id=str(tu.get("toolUseId")),
                        name=str(tu.get("name")),
                        arguments=parse_json_args(tu.get("input")),
                    )
                )
        stop = str(data.get("stopReason") or "end_turn")
        if stop in ("guardrail_intervened", "content_filtered") and not texts and not calls:
            raise ProviderError(self.name, ErrorKind.REFUSAL, stop)
        u = data.get("usage") or {}
        return ChatResult(
            text="".join(texts),
            tool_calls=calls,
            finish_reason="tool_calls" if calls else stop,
            usage=Usage(
                input_tokens=int(u.get("inputTokens", 0)),
                output_tokens=int(u.get("outputTokens", 0)),
                cached_input_tokens=int(u.get("cacheReadInputTokens", 0) or 0),
            ),
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
        )

    async def health(self) -> dict[str, Any]:
        return {"configured": True, "region": self.region}
