"""Shared plumbing for HTTP providers: client, error classification, schema helpers."""

from __future__ import annotations

import json
import time
from typing import Any

import httpx

from ai_brain.router.types import (
    CallOptions,
    Capability,
    ChatRequest,
    ChatResult,
    EmbedResult,
    ErrorKind,
    ProviderError,
    SttResult,
    TranslateResult,
    TtsResult,
)

MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def classify_status(status: int) -> ErrorKind:
    if status in (401, 403):
        return ErrorKind.AUTH
    if status == 429:
        return ErrorKind.RATE_LIMIT
    if status in (408, 409, 425) or status >= 500:
        return ErrorKind.RETRYABLE
    return ErrorKind.BAD_REQUEST


class HttpProvider:
    name: str = "base"
    capabilities: frozenset[Capability] = frozenset()
    external: bool = True

    def __init__(self, client: httpx.AsyncClient | None = None) -> None:
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(30.0, connect=5.0),
            limits=httpx.Limits(max_connections=50, max_keepalive_connections=20),
            follow_redirects=False,  # never forward credentials across redirects
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _post_json(
        self,
        url: str,
        body: dict[str, Any] | None,
        headers: dict[str, str],
        timeout_s: float,
        *,
        content: bytes | None = None,
        files: dict[str, Any] | None = None,
        data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        try:
            if files is not None:
                resp = await self._client.post(
                    url, files=files, data=data, headers=headers, timeout=timeout_s
                )
            elif content is not None:
                resp = await self._client.post(url, content=content, headers=headers, timeout=timeout_s)
            else:
                resp = await self._client.post(url, json=body, headers=headers, timeout=timeout_s)
        except httpx.TimeoutException as exc:
            raise ProviderError(self.name, ErrorKind.TIMEOUT, "request timed out") from exc
        except httpx.HTTPError as exc:
            raise ProviderError(
                self.name, ErrorKind.RETRYABLE, f"transport error: {type(exc).__name__}"
            ) from exc
        if len(resp.content) > MAX_RESPONSE_BYTES:
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "response too large")
        if resp.status_code >= 400:
            # Never echo the body verbatim (may contain prompt fragments); keep a short code.
            snippet = _error_code(resp)
            raise ProviderError(self.name, classify_status(resp.status_code), snippet, resp.status_code)
        try:
            parsed = resp.json()
        except (json.JSONDecodeError, ValueError) as exc:
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "non-JSON response") from exc
        if not isinstance(parsed, dict):
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "unexpected response shape")
        return parsed

    # Default "unsupported" implementations -------------------------------------------------
    async def chat(self, req: ChatRequest, opts: CallOptions) -> ChatResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "chat not supported")

    async def embed(self, texts: list[str], opts: CallOptions) -> EmbedResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "embed not supported")

    async def stt(self, audio: bytes, mime: str, language: str | None, opts: CallOptions) -> SttResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "stt not supported")

    async def tts(self, text: str, language: str, opts: CallOptions) -> TtsResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "tts not supported")

    async def translate(self, text: str, source: str, target: str, opts: CallOptions) -> TranslateResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "translate not supported")

    async def health(self) -> dict[str, Any]:
        return {"configured": True}


def _error_code(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        return f"http {resp.status_code}"
    err = body.get("error") if isinstance(body, dict) else None
    if isinstance(err, dict):
        code = err.get("type") or err.get("code") or err.get("status")
        return f"http {resp.status_code} {code}"[:120]
    return f"http {resp.status_code}"


def elapsed_ms(t0: float) -> int:
    return int((time.perf_counter() - t0) * 1000)


def parse_json_args(raw: Any) -> dict[str, Any]:
    """Tool-call arguments may arrive as a JSON string or object; never string-match them."""
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            val = json.loads(raw)
        except json.JSONDecodeError:
            return {"__invalid_json__": raw[:200]}
        return val if isinstance(val, dict) else {"__invalid_json__": raw[:200]}
    return {}


_GEMINI_DROP = {"additionalProperties", "$schema", "title", "default", "examples", "$defs", "const"}


def to_gemini_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """Convert a JSON schema to the OpenAPI subset Gemini function declarations accept."""

    def conv(node: Any) -> Any:
        if isinstance(node, dict):
            out: dict[str, Any] = {}
            for k, v in node.items():
                if k in _GEMINI_DROP:
                    continue
                if k == "anyOf" and isinstance(v, list):
                    non_null = [x for x in v if not (isinstance(x, dict) and x.get("type") == "null")]
                    if len(non_null) == 1:
                        out.update(conv(non_null[0]))
                        out["nullable"] = True
                        continue
                    out["anyOf"] = [conv(x) for x in non_null]
                    continue
                out[k] = conv(v)
            return out
        if isinstance(node, list):
            return [conv(x) for x in node]
        return node

    result = conv(schema)
    assert isinstance(result, dict)
    return result
