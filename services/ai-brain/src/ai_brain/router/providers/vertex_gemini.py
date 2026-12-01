"""Google Gemini on Vertex AI (default provider, region asia-south1, service-account auth)."""

from __future__ import annotations

import time
from typing import Any

import httpx

from ai_brain.router.providers.base import HttpProvider, elapsed_ms, parse_json_args, to_gemini_schema
from ai_brain.router.providers.gcp_auth import TokenSource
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


class VertexGeminiProvider(HttpProvider):
    name = "vertex-gemini"
    capabilities = frozenset({Capability.CHAT, Capability.VISION, Capability.EMBED})
    external = True

    def __init__(
        self, project: str, region: str, tokens: TokenSource, client: httpx.AsyncClient | None = None
    ) -> None:
        super().__init__(client)
        self.project = project
        self.region = region
        self._tokens = tokens

    def _base(self, model: str) -> str:
        host = (
            "aiplatform.googleapis.com"
            if self.region == "global"
            else f"{self.region}-aiplatform.googleapis.com"
        )
        return f"https://{host}/v1/projects/{self.project}/locations/{self.region}/publishers/google/models/{model}"

    async def _headers(self) -> dict[str, str]:
        try:
            tok = await self._tokens.token()
        except Exception as exc:  # credential failure is an auth failure, not a crash
            raise ProviderError(self.name, ErrorKind.AUTH, f"credential error: {type(exc).__name__}") from exc
        return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}

    @staticmethod
    def build_body(req: ChatRequest) -> dict[str, Any]:
        contents: list[dict[str, Any]] = []
        for m in req.messages:
            if m.role == "tool":
                contents.append(
                    {
                        "role": "user",
                        "parts": [
                            {
                                "functionResponse": {
                                    "name": m.tool_name or "tool",
                                    "response": {"content": m.text, "is_error": m.is_error},
                                }
                            }
                        ],
                    }
                )
                continue
            parts: list[dict[str, Any]] = []
            if m.text:
                parts.append({"text": m.text})
            for img in m.images:
                parts.append({"inlineData": {"mimeType": img.mime, "data": img.data_b64}})
            for tc in m.tool_calls:
                parts.append({"functionCall": {"name": tc.name, "args": tc.arguments}})
            if not parts:
                parts.append({"text": ""})
            contents.append({"role": "model" if m.role == "assistant" else "user", "parts": parts})
        # Gemini requires consecutive function responses grouped into one user turn.
        merged: list[dict[str, Any]] = []
        for c in contents:
            if (
                merged
                and c["role"] == "user"
                and merged[-1]["role"] == "user"
                and all("functionResponse" in p for p in c["parts"])
                and all("functionResponse" in p for p in merged[-1]["parts"])
            ):
                merged[-1]["parts"].extend(c["parts"])
            else:
                merged.append(c)
        body: dict[str, Any] = {
            "contents": merged,
            "generationConfig": {"maxOutputTokens": req.max_tokens, "temperature": 0.1},
        }
        if req.system:
            body["systemInstruction"] = {"parts": [{"text": req.system}]}
        if req.tools:
            body["tools"] = [
                {
                    "functionDeclarations": [
                        {
                            "name": t.name,
                            "description": t.description,
                            "parameters": to_gemini_schema(t.parameters),
                        }
                        for t in req.tools
                    ]
                }
            ]
            body["toolConfig"] = {"functionCallingConfig": {"mode": "AUTO"}}
        if req.json_schema is not None and not req.tools:
            body["generationConfig"]["responseMimeType"] = "application/json"
            body["generationConfig"]["responseSchema"] = to_gemini_schema(req.json_schema)
        body["safetySettings"] = [
            {"category": c, "threshold": "BLOCK_ONLY_HIGH"}
            for c in (
                "HARM_CATEGORY_HARASSMENT",
                "HARM_CATEGORY_HATE_SPEECH",
                "HARM_CATEGORY_SEXUALLY_EXPLICIT",
                "HARM_CATEGORY_DANGEROUS_CONTENT",
            )
        ]
        return body

    async def chat(self, req: ChatRequest, opts: CallOptions) -> ChatResult:
        t0 = time.perf_counter()
        data = await self._post_json(
            f"{self._base(opts.model)}:generateContent",
            self.build_body(req),
            await self._headers(),
            opts.timeout_s,
        )
        cands = data.get("candidates") or []
        if not cands:
            block = (data.get("promptFeedback") or {}).get("blockReason")
            raise ProviderError(
                self.name, ErrorKind.REFUSAL if block else ErrorKind.INVALID_OUTPUT, str(block)
            )
        cand = cands[0]
        texts: list[str] = []
        calls: list[ToolCall] = []
        for i, p in enumerate((cand.get("content") or {}).get("parts") or []):
            if "text" in p and not p.get("thought"):
                texts.append(str(p["text"]))
            elif "functionCall" in p:
                fc = p["functionCall"]
                calls.append(
                    ToolCall(
                        id=f"call_{i}",
                        name=str(fc.get("name", "")),
                        arguments=parse_json_args(fc.get("args")),
                    )
                )
        finish = str(cand.get("finishReason", "STOP")).lower()
        if finish == "safety" and not texts and not calls:
            raise ProviderError(self.name, ErrorKind.REFUSAL, "safety block")
        um = data.get("usageMetadata") or {}
        usage = Usage(
            input_tokens=int(um.get("promptTokenCount", 0)),
            output_tokens=int(um.get("candidatesTokenCount", 0)) + int(um.get("thoughtsTokenCount", 0)),
            cached_input_tokens=int(um.get("cachedContentTokenCount", 0)),
        )
        return ChatResult(
            text="".join(texts),
            tool_calls=calls,
            finish_reason="tool_calls" if calls else finish,
            usage=usage,
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
        )

    async def embed(self, texts: list[str], opts: CallOptions) -> EmbedResult:
        t0 = time.perf_counter()
        body = {
            "instances": [
                {"content": t, "task_type": opts.extra.get("task_type", "RETRIEVAL_DOCUMENT")} for t in texts
            ],
            "parameters": {"outputDimensionality": int(opts.extra.get("dim", 768))},
        }
        data = await self._post_json(
            f"{self._base(opts.model)}:predict", body, await self._headers(), opts.timeout_s
        )
        preds = data.get("predictions") or []
        vectors: list[list[float]] = []
        chars = 0
        for p in preds:
            vals = ((p or {}).get("embeddings") or {}).get("values")
            if not isinstance(vals, list):
                raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "missing embedding values")
            vectors.append([float(x) for x in vals])
        if len(vectors) != len(texts):
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "embedding count mismatch")
        chars = sum(len(t) for t in texts)
        return EmbedResult(
            vectors=vectors,
            dim=len(vectors[0]) if vectors else 0,
            usage=Usage(characters=chars, input_tokens=chars // 4),
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
        )

    async def health(self) -> dict[str, Any]:
        return {"configured": True, "project": self.project, "region": self.region}
