"""Provider-neutral request/response types for the AI router."""

from __future__ import annotations

import enum
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, runtime_checkable

from pydantic import BaseModel, Field


class Capability(enum.StrEnum):
    CHAT = "chat"
    VISION = "vision"
    EMBED = "embed"
    STT = "stt"
    TTS = "tts"
    TRANSLATE = "translate"


class Task(enum.StrEnum):
    """Logical tasks; each has its own policy (fallback chain, timeouts, cost caps)."""

    VERIFY = "verify"
    CHAT = "chat"
    CAPTION = "caption"
    EMBED = "embed"
    STT = "stt"
    TTS = "tts"
    TRANSLATE = "translate"
    SUMMARY = "summary"


TASK_CAPABILITY: dict[Task, Capability] = {
    Task.VERIFY: Capability.VISION,
    Task.CHAT: Capability.CHAT,
    Task.CAPTION: Capability.CHAT,
    Task.SUMMARY: Capability.CHAT,
    Task.EMBED: Capability.EMBED,
    Task.STT: Capability.STT,
    Task.TTS: Capability.TTS,
    Task.TRANSLATE: Capability.TRANSLATE,
}


class ImagePart(BaseModel):
    mime: str = "image/jpeg"
    data_b64: str


class ToolCall(BaseModel):
    id: str
    name: str
    arguments: dict[str, Any] = Field(default_factory=dict)


class Message(BaseModel):
    role: Literal["user", "assistant", "tool"]
    text: str = ""
    images: list[ImagePart] = Field(default_factory=list)
    tool_calls: list[ToolCall] = Field(default_factory=list)
    tool_call_id: str | None = None
    tool_name: str | None = None
    is_error: bool = False
    # Opaque provider-native assistant content (e.g. Anthropic thinking blocks) replayed
    # unchanged to the same provider; ignored by other providers.
    provider_raw: dict[str, Any] | None = None


class ToolSpec(BaseModel):
    name: str
    description: str
    parameters: dict[str, Any]


class ChatRequest(BaseModel):
    system: str = ""
    messages: list[Message]
    tools: list[ToolSpec] = Field(default_factory=list)
    max_tokens: int = Field(default=1024, ge=1, le=64_000)
    json_schema: dict[str, Any] | None = None  # request strict JSON output
    effort: Literal["low", "medium", "high"] = "low"


class Usage(BaseModel):
    input_tokens: int = 0
    output_tokens: int = 0
    cached_input_tokens: int = 0
    cache_write_tokens: int = 0
    audio_seconds: float = 0.0
    characters: int = 0


class ChatResult(BaseModel):
    text: str = ""
    tool_calls: list[ToolCall] = Field(default_factory=list)
    finish_reason: str = "stop"
    usage: Usage = Field(default_factory=Usage)
    provider: str = ""
    model: str = ""
    latency_ms: int = 0
    cost_paise: int = 0
    provider_raw: dict[str, Any] | None = None
    cached: bool = False


class EmbedResult(BaseModel):
    vectors: list[list[float]]
    dim: int
    usage: Usage = Field(default_factory=Usage)
    provider: str = ""
    model: str = ""
    latency_ms: int = 0
    cost_paise: int = 0
    cached: bool = False


class SttResult(BaseModel):
    text: str
    language: str | None = None
    duration_s: float = 0.0
    usage: Usage = Field(default_factory=Usage)
    provider: str = ""
    model: str = ""
    latency_ms: int = 0
    cost_paise: int = 0


class TtsResult(BaseModel):
    audio: bytes
    mime: str = "audio/wav"
    usage: Usage = Field(default_factory=Usage)
    provider: str = ""
    model: str = ""
    latency_ms: int = 0
    cost_paise: int = 0


class TranslateResult(BaseModel):
    text: str
    usage: Usage = Field(default_factory=Usage)
    provider: str = ""
    model: str = ""
    latency_ms: int = 0
    cost_paise: int = 0


class ErrorKind(enum.StrEnum):
    RETRYABLE = "retryable"  # 5xx, network
    RATE_LIMIT = "rate_limit"  # 429 / quota
    TIMEOUT = "timeout"
    AUTH = "auth"  # 401/403 - do not retry, open breaker long
    BAD_REQUEST = "bad_request"  # 400/404/422 - do not retry on same provider
    UNSUPPORTED = "unsupported"
    INVALID_OUTPUT = "invalid_output"
    REFUSAL = "refusal"


class ProviderError(Exception):
    def __init__(self, provider: str, kind: ErrorKind, message: str, status: int | None = None) -> None:
        super().__init__(f"{provider}: {kind.value}: {message}")
        self.provider = provider
        self.kind = kind
        self.status = status
        self.message = message

    @property
    def retryable(self) -> bool:
        return self.kind in (ErrorKind.RETRYABLE, ErrorKind.TIMEOUT, ErrorKind.RATE_LIMIT)


class AllProvidersFailed(Exception):
    def __init__(self, task: str, errors: list[str]) -> None:
        super().__init__(f"all providers failed for task={task}: {'; '.join(errors)[:500]}")
        self.task = task
        self.errors = errors


class BudgetExceeded(Exception):
    def __init__(self, tenant_id: str, spent: int, limit: int) -> None:
        super().__init__(f"tenant daily AI budget exceeded ({spent}/{limit} paise)")
        self.tenant_id = tenant_id
        self.spent = spent
        self.limit = limit


@dataclass(frozen=True)
class CallOptions:
    model: str
    timeout_s: float
    extra: dict[str, Any] = field(default_factory=dict)


@runtime_checkable
class Provider(Protocol):
    """A provider adapter. Only implements the capabilities it lists."""

    name: str
    capabilities: frozenset[Capability]
    external: bool  # data leaves the WatchMAN cluster -> PII redaction mandatory

    async def chat(self, req: ChatRequest, opts: CallOptions) -> ChatResult: ...

    async def embed(self, texts: list[str], opts: CallOptions) -> EmbedResult: ...

    async def stt(self, audio: bytes, mime: str, language: str | None, opts: CallOptions) -> SttResult: ...

    async def tts(self, text: str, language: str, opts: CallOptions) -> TtsResult: ...

    async def translate(self, text: str, source: str, target: str, opts: CallOptions) -> TranslateResult: ...

    async def health(self) -> dict[str, Any]: ...

    async def aclose(self) -> None: ...
