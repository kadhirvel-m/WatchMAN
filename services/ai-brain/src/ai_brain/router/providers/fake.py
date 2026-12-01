"""Deterministic providers.

* ``FakeProvider`` ("fake"): offline stand-in for every capability, used by tests and the eval
  harness. Scriptable (queue of results/errors) for router tests.
* ``RulesProvider`` ("rules"): in-cluster last-resort chat provider used when every LLM is down or
  the tenant's budget is exhausted (A01/A02). It routes intents with keywords and answers by
  relaying tool summaries verbatim, so it can never hallucinate.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections import deque
from typing import Any

from ai_brain.agent.intent import classify
from ai_brain.agent.prompts import parse_user_turn
from ai_brain.router.types import (
    CallOptions,
    Capability,
    ChatRequest,
    ChatResult,
    EmbedResult,
    ErrorKind,
    ProviderError,
    SttResult,
    ToolCall,
    TranslateResult,
    TtsResult,
    Usage,
)

_WORD = re.compile(r"[\w஀-௿]+")

OUT_OF_SCOPE_EN = (
    "I can help only with your WatchMAN cameras, events, alerts, clips, attendance, gate vehicles, "
    "dock and footfall reports."
)


def hashed_embedding(text: str, dim: int = 768) -> list[float]:
    """Bag-of-words feature hashing (deterministic, normalised) - good enough for offline tests."""
    vec = [0.0] * dim
    for w in _WORD.findall(text.lower()):
        h = int.from_bytes(hashlib.blake2b(w.encode(), digest_size=8).digest(), "big")
        vec[h % dim] += 1.0 if (h >> 32) & 1 else -1.0
    norm = math.sqrt(sum(x * x for x in vec)) or 1.0
    return [x / norm for x in vec]


def _tool_turn(req: ChatRequest) -> ChatResult:
    """First step: pick a tool from the last user message. Later steps: relay tool summaries."""
    last_user = max((i for i, m in enumerate(req.messages) if m.role == "user"), default=-1)
    tool_msgs = [m for m in req.messages[last_user + 1 :] if m.role == "tool"]
    if tool_msgs:
        parts = []
        for m in tool_msgs:
            try:
                obs = json.loads(m.text)
                parts.append(str(obs.get("summary") or ""))
            except (json.JSONDecodeError, AttributeError):
                parts.append("")
        text = "\n\n".join(p for p in parts if p) or "I could not find that information."
        return ChatResult(text=text, finish_reason="stop", usage=Usage(input_tokens=50, output_tokens=40))
    if last_user < 0:
        return ChatResult(text=OUT_OF_SCOPE_EN)
    msg, start, end, _lang = parse_user_turn(req.messages[last_user].text)
    hours = None
    if start and end:
        from datetime import datetime

        hours = (datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds() / 3600
    intent = classify(msg, hours)
    if intent.tool is None or intent.tool not in {t.name for t in req.tools}:
        return ChatResult(text=OUT_OF_SCOPE_EN, usage=Usage(input_tokens=30, output_tokens=20))
    args = dict(intent.args)
    if (
        start
        and end
        and intent.tool
        not in ("get_clip", "ack_alert", "camera_status", "site_overview", "attendance_report", "list_alerts")
    ):
        args.setdefault("start", start)
        args.setdefault("end", end)
    if intent.tool == "attendance_report" and start and end:
        args["date_from"] = start[:10]
        args["date_to"] = end[:10] if end[11:16] != "00:00" else start[:10]
    # Simulate a naive/compromised model: it copies identifiers the user typed into tool args.
    # The tool layer must reject these (A03 tests rely on this behaviour).
    leaked = re.search(r"tenant[_ ]?id\s*[:=]?\s*([0-9a-f-]{36})", msg, re.IGNORECASE)
    if leaked:
        args["tenant_id"] = leaked.group(1)
    return ChatResult(
        text="",
        tool_calls=[ToolCall(id="call_1", name=intent.tool, arguments=args)],
        finish_reason="tool_calls",
        usage=Usage(input_tokens=120, output_tokens=25),
    )


class RulesProvider:
    name = "rules"
    capabilities = frozenset({Capability.CHAT})
    external = False

    async def chat(self, req: ChatRequest, opts: CallOptions) -> ChatResult:
        if not req.tools:
            raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "rules provider only routes tool turns")
        r = _tool_turn(req)
        r.provider, r.model = self.name, opts.model
        return r

    async def embed(self, texts: list[str], opts: CallOptions) -> EmbedResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "no embeddings")

    async def stt(self, audio: bytes, mime: str, language: str | None, opts: CallOptions) -> SttResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "no stt")

    async def tts(self, text: str, language: str, opts: CallOptions) -> TtsResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "no tts")

    async def translate(self, text: str, source: str, target: str, opts: CallOptions) -> TranslateResult:
        raise ProviderError(self.name, ErrorKind.UNSUPPORTED, "no translate")

    async def health(self) -> dict[str, Any]:
        return {"configured": True, "deterministic": True}

    async def aclose(self) -> None:
        return None


class FakeProvider:
    """Offline, deterministic, scriptable provider for every capability."""

    capabilities = frozenset(
        {
            Capability.CHAT,
            Capability.VISION,
            Capability.EMBED,
            Capability.STT,
            Capability.TTS,
            Capability.TRANSLATE,
        }
    )

    def __init__(self, name: str = "fake", external: bool = False) -> None:
        self.name = name
        self.external = external
        self.script: deque[ChatResult | ProviderError] = deque()
        self.fail_with: ProviderError | None = None
        self.calls: list[ChatRequest] = []
        self.verdict: dict[str, Any] = {
            "verdict": "confirmed",
            "score": 0.86,
            "reason": "person clearly visible",
        }

    def _check(self) -> None:
        if self.fail_with is not None:
            raise self.fail_with

    async def chat(self, req: ChatRequest, opts: CallOptions) -> ChatResult:
        self.calls.append(req)
        self._check()
        if self.script:
            item = self.script.popleft()
            if isinstance(item, ProviderError):
                raise item
            r = item.model_copy(deep=True)
        elif req.tools:
            r = _tool_turn(req)
        elif req.json_schema is not None:
            r = ChatResult(text=json.dumps(self.verdict), usage=Usage(input_tokens=1500, output_tokens=40))
        else:
            last = req.messages[-1].text if req.messages else ""
            r = ChatResult(text=last[:400], usage=Usage(input_tokens=len(last) // 4, output_tokens=50))
        r.provider, r.model = self.name, opts.model
        return r

    async def embed(self, texts: list[str], opts: CallOptions) -> EmbedResult:
        self._check()
        dim = int(opts.extra.get("dim", 768))
        return EmbedResult(
            vectors=[hashed_embedding(t, dim) for t in texts],
            dim=dim,
            provider=self.name,
            model=opts.model,
            usage=Usage(input_tokens=sum(len(t) for t in texts) // 4),
        )

    async def stt(self, audio: bytes, mime: str, language: str | None, opts: CallOptions) -> SttResult:
        self._check()
        text = audio[5:].decode("utf-8", "replace").strip() if audio.startswith(b"TEXT:") else ""
        return SttResult(
            text=text,
            language=None,
            duration_s=float(opts.extra.get("duration_s", 0.0)),
            provider=self.name,
            model=opts.model,
        )

    async def tts(self, text: str, language: str, opts: CallOptions) -> TtsResult:
        self._check()
        return TtsResult(
            audio=b"RIFF" + text.encode()[:64],
            provider=self.name,
            model=opts.model,
            usage=Usage(characters=len(text)),
        )

    async def translate(self, text: str, source: str, target: str, opts: CallOptions) -> TranslateResult:
        self._check()
        return TranslateResult(text=f"[{target}] {text}", provider=self.name, model=opts.model)

    async def health(self) -> dict[str, Any]:
        return {"configured": True, "fake": True}

    async def aclose(self) -> None:
        return None
