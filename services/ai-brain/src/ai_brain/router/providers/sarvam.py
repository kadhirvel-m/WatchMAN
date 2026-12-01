"""Sarvam AI: Tamil/English speech-to-text, text-to-speech and translation."""

from __future__ import annotations

import base64
import binascii
import time
from typing import Any

import httpx

from ai_brain.router.providers.base import HttpProvider, elapsed_ms
from ai_brain.router.types import (
    CallOptions,
    Capability,
    ErrorKind,
    ProviderError,
    SttResult,
    TranslateResult,
    TtsResult,
    Usage,
)

LANG_CODES = {"ta": "ta-IN", "en": "en-IN", "tanglish": "ta-IN"}
TTS_MAX_CHARS = 1500


class SarvamProvider(HttpProvider):
    name = "sarvam"
    capabilities = frozenset({Capability.STT, Capability.TTS, Capability.TRANSLATE})
    external = True

    def __init__(
        self, api_key: str, base_url: str = "https://api.sarvam.ai", client: httpx.AsyncClient | None = None
    ):
        super().__init__(client)
        self._key = api_key
        self._base = base_url.rstrip("/")

    def _h(self, json_body: bool = True) -> dict[str, str]:
        h = {"api-subscription-key": self._key}
        if json_body:
            h["Content-Type"] = "application/json"
        return h

    async def stt(self, audio: bytes, mime: str, language: str | None, opts: CallOptions) -> SttResult:
        t0 = time.perf_counter()
        ext = "ogg" if "ogg" in mime or "opus" in mime else (mime.split("/")[-1] or "wav")
        data = await self._post_json(
            f"{self._base}/speech-to-text",
            None,
            self._h(json_body=False),
            opts.timeout_s,
            files={"file": (f"voice.{ext}", audio, mime)},
            data={"model": opts.model, "language_code": LANG_CODES.get(language or "", "unknown")},
        )
        text = data.get("transcript")
        if not isinstance(text, str):
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "missing transcript")
        duration = float(opts.extra.get("duration_s", 0.0))
        lang = str(data.get("language_code") or "") or None
        return SttResult(
            text=text.strip(),
            language=lang,
            duration_s=duration,
            usage=Usage(audio_seconds=duration),
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
        )

    async def tts(self, text: str, language: str, opts: CallOptions) -> TtsResult:
        t0 = time.perf_counter()
        clipped = text[:TTS_MAX_CHARS]
        body: dict[str, Any] = {
            "text": clipped,
            "target_language_code": LANG_CODES.get(language, "en-IN"),
            "model": opts.model,
            "speaker": opts.extra.get("speaker", "anushka"),
        }
        data = await self._post_json(f"{self._base}/text-to-speech", body, self._h(), opts.timeout_s)
        audios = data.get("audios")
        if not isinstance(audios, list) or not audios:
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "missing audio")
        try:
            audio = base64.b64decode(audios[0], validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "bad audio encoding") from exc
        return TtsResult(
            audio=audio,
            mime="audio/wav",
            usage=Usage(characters=len(clipped)),
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
        )

    async def translate(self, text: str, source: str, target: str, opts: CallOptions) -> TranslateResult:
        t0 = time.perf_counter()
        body = {
            "input": text[:1000],
            "source_language_code": LANG_CODES.get(source, "auto"),
            "target_language_code": LANG_CODES.get(target, "en-IN"),
            "model": opts.model,
        }
        data = await self._post_json(f"{self._base}/translate", body, self._h(), opts.timeout_s)
        out = data.get("translated_text")
        if not isinstance(out, str):
            raise ProviderError(self.name, ErrorKind.INVALID_OUTPUT, "missing translation")
        return TranslateResult(
            text=out,
            usage=Usage(characters=len(text)),
            provider=self.name,
            model=opts.model,
            latency_ms=elapsed_ms(t0),
        )
