"""OpenAI Chat Completions-compatible providers: OpenAI, Azure OpenAI, self-hosted vLLM / Ollama (Qwen-VL)."""

from __future__ import annotations

import json
import time
from typing import Any, Literal

import httpx

from ai_brain.router.providers.base import HttpProvider, elapsed_ms, parse_json_args
from ai_brain.router.types import (
    CallOptions,
    Capability,
    ChatRequest,
    ChatResult,
    EmbedResult,
    ErrorKind,
    ProviderError,
    ToolCall,
    Usage,
)


class OpenAICompatProvider(HttpProvider):
    def __init__(
        self,
        *,
        name: str,
        flavor: Literal["openai", "azure", "selfhosted"],
        base_url: str,
        api_key: str | None,
        api_version: str | None = None,
        external: bool = True,
        embed_dim: int = 768,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        super().__init__(client)
        self.name = name
        self.flavor = flavor
        self.external = external
        self._base = base_url.rstrip("/")
        self._key = api_key
        self._api_version = api_version
        self._embed_dim = embed_dim
        self.capabilities = frozenset({Capability.CHAT, Capability.VISION, Capability.EMBED})

    def _url(self, model: str, path: str) -> str:
        if self.flavor == "azure":
            # On Azure the "model" is the deployment name.
            return f"{self._base}/openai/deployments/{model}/{path}?api-version={self._api_version}"
        return f"{self._base}/{path}"

    def _headers(self) -> dict[str, str]:
        h = {"Content-Type": "application/json"}
        if self._key:
            if self.flavor == "azure":
                h["api-key"] = self._key
            else:
                h["Authorization"] = f"Bearer {self._key}"
        return h

    @staticmethod
    def build_messages(req: ChatRequest) -> list[dict[str, Any]]:
        msgs: list[dict[str, Any]] = []
        if req.system:
            msgs.append({"role": "system", "content": req.system})
        for m in req.messages:
            if m.role == "tool":
                msgs.append({"role": "tool", "tool_call_id": m.tool_call_id or "", "content": m.text})
            elif m.role == "assistant":
                entry: dict[str, Any] = {"role": "assistant", "content": m.text or None}
                if m.tool_calls:
                    entry["tool_calls"] = [
                        {
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.name,
                                "arguments": json.dumps(tc.arguments, ensure_ascii=False),
                            },
                        }
                        for tc in m.tool_calls
                    ]
                msgs.append(entry)
            elif m.images:
                parts: list[dict[str, Any]] = [{"type": "text", "text": m.text}]
                parts += [
                    {"type": "image_url", "image_url": {"url": f"data:{i.mime};base64,{i.data_b64}"}}
                    for i in m.images
                ]
                msgs.append({"role": "user", "content": parts})
            else:
                msgs.append({"role": "user", "content": m.text})
        return msgs

    def build_body(self, req: ChatRequest, model: str) -> dict[str, Any]:
        body: dict[str, Any] = {"messages": self.build_messages(req), "max_tokens": req.max_tokens}
        if self.flavor != "azure":
            body["model"] = model
        if self.flavor == "selfhosted":
            body["temperature"] = 0.1
        if req.tools:
            body["tools"] = [
                {
                    "type": "function",
                    "function": {"name": t.name, "description": t.description, "parameters": t.parameters},
                }
                for t in req.tools
            ]
            body["tool_choice"] = "auto"
        elif req.json_schema is not None:
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "result", "schema": req.json_schema, "strict": False},
            }
        return body

    async def chat(self, req: ChatRequest, opts: CallOptions) -> ChatResult:
        t0 = time.perf_counter()
        data = await self._post_json(
            self._url(opts.model, "chat/completions"),
            self.build_body(req, opts.model),
            self._headers(),
            opts.timeout_s,
        )
        choices = data.get("choices") or []
        if not choices:
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "no choices")
        msg = choices[0].get("message") or {}
        if msg.get("refusal"):
            raise ProviderError(self.name, ErrorKind.REFUSAL, "model refused")
        calls = [
            ToolCall(
                id=str(tc.get("id") or f"call_{i}"),
                name=str((tc.get("function") or {}).get("name", "")),
                arguments=parse_json_args((tc.get("function") or {}).get("arguments")),
            )
            for i, tc in enumerate(msg.get("tool_calls") or [])
        ]
        u = data.get("usage") or {}
        details = u.get("prompt_tokens_details") or {}
        usage = Usage(
            input_tokens=int(u.get("prompt_tokens", 0)),
            output_tokens=int(u.get("completion_tokens", 0)),
            cached_input_tokens=int(details.get("cached_tokens", 0) or 0),
        )
        return ChatResult(
            text=str(msg.get("content") or ""),
            tool_calls=calls,
            finish_reason=str(choices[0].get("finish_reason") or "stop"),
            usage=usage,
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
        )

    async def embed(self, texts: list[str], opts: CallOptions) -> EmbedResult:
        t0 = time.perf_counter()
        body: dict[str, Any] = {"input": texts}
        if self.flavor != "azure":
            body["model"] = opts.model
        dim = int(opts.extra.get("dim", self._embed_dim))
        if self.flavor in ("openai", "azure"):
            body["dimensions"] = dim
        data = await self._post_json(
            self._url(opts.model, "embeddings"), body, self._headers(), opts.timeout_s
        )
        rows = sorted(data.get("data") or [], key=lambda r: int(r.get("index", 0)))
        vectors = [[float(x) for x in r.get("embedding") or []] for r in rows]
        if len(vectors) != len(texts) or any(len(v) != dim for v in vectors):
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "embedding shape mismatch")
        u = data.get("usage") or {}
        return EmbedResult(
            vectors=vectors,
            dim=dim,
            usage=Usage(input_tokens=int(u.get("prompt_tokens", 0))),
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
        )

    async def health(self) -> dict[str, Any]:
        return {"configured": True, "flavor": self.flavor}
