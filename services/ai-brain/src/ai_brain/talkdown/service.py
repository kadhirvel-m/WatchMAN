"""BL-13 talk-down audio: Tamil / English warning clips via the TTS provider chain (Sarvam first).

* Built-in library messages (reviewed wording, en + ta) or a short custom text from the owner.
  Custom text is screened: prompt-injection markers, abuse / threats, personal data (phone numbers)
  and length limits – the speaker is a public announcement, it must stay a calm warning.
* Rendered with ``AIRouter.tts`` (budgets, fallbacks, A01/A02), cached by content hash in the
  ``assistant`` bucket at ``<tenant>/assistant/talkdown/<sha16>.<ext>`` so a repeat trigger costs
  nothing. ``ta+en`` renders Tamil then English into one WAV (same PCM format) or two files.
* ``format=g711u`` additionally produces 8 kHz mu-law WAV for IP speakers / DVR alarm audio
  (ONVIF backchannel, SIP paging) that only accept G.711.

The gateway plays the stored clip on the site's deterrence outputs (``deterrence.trigger``); the
notifier triggers it after AI verification or a one-tap button (contracts/additions/notifier.md).
"""

from __future__ import annotations

import hashlib
import re
import struct
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from ai_brain.media.media import Storage
from ai_brain.nlp.injection import sanitize_user_text, screen
from ai_brain.router.router import AIRouter

Lang = Literal["en", "ta", "ta+en"]

LIBRARY: dict[str, dict[str, str]] = {
    "warning_recorded": {
        "en": "Attention. You are being recorded on camera. The owner has been alerted. Please leave the premises now.",
        "ta": "கவனிக்கவும். நீங்கள் கேமராவில் பதிவு செய்யப்படுகிறீர்கள். உரிமையாளருக்கு தகவல் அனுப்பப்பட்டுள்ளது. உடனே இந்த இடத்தை விட்டு வெளியேறவும்.",
    },
    "police_informed": {
        "en": "Warning. This area is under live monitoring. The police are being informed.",
        "ta": "எச்சரிக்கை. இந்த பகுதி நேரடி கண்காணிப்பில் உள்ளது. காவல்துறைக்கு தகவல் தெரிவிக்கப்படுகிறது.",
    },
    "shop_closed": {
        "en": "The shop is closed. Entry is not allowed at this time. You are on camera.",
        "ta": "கடை மூடப்பட்டுள்ளது. இந்த நேரத்தில் உள்ளே வர அனுமதி இல்லை. நீங்கள் கேமராவில் உள்ளீர்கள்.",
    },
    "move_away_vehicle": {
        "en": "Please move your vehicle. This is a no parking area under camera surveillance.",
        "ta": "தயவுசெய்து உங்கள் வாகனத்தை நகர்த்தவும். இது கேமரா கண்காணிப்பில் உள்ள வாகன நிறுத்த தடை பகுதி.",
    },
    "staff_coming": {
        "en": "Please wait. A staff member is coming to assist you.",
        "ta": "தயவுசெய்து காத்திருக்கவும். ஊழியர் ஒருவர் உங்களுக்கு உதவ வருகிறார்.",
    },
    "fire_evacuate": {
        "en": "Fire alert. Please leave the building calmly by the nearest exit.",
        "ta": "தீ எச்சரிக்கை. அருகிலுள்ள வழியாக அமைதியாக கட்டிடத்தை விட்டு வெளியேறவும்.",
    },
}
_ABUSE = re.compile(
    r"\b(?:kill|shoot|beat|stab|die|idiot|bastard|bloody|fuck\w*|shit|whore|thevdiya|punda\w*|otha\w*|naaye|poda)\b"
    r"|கொல்|சாவு|நாயே|பொறுக்கி|தேவடியா",
    re.I,
)
_PHONE = re.compile(r"(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}")


class TalkdownRequest(BaseModel):
    tenant_id: str = Field(min_length=1, max_length=64)
    user_id: str | None = Field(default=None, max_length=64)
    message_key: str | None = Field(default=None, max_length=40)
    custom_text: dict[str, str] | None = Field(default=None, description="{en?, ta?} each <= 200 chars")
    language: Lang = "ta+en"
    format: Literal["wav", "g711u"] = "wav"

    @model_validator(mode="after")
    def _one(self) -> TalkdownRequest:
        if (self.message_key is None) == (self.custom_text is None):
            raise ValueError("exactly one of message_key or custom_text is required")
        if self.message_key is not None and self.message_key not in LIBRARY:
            raise ValueError("unknown message_key")
        if self.custom_text is not None:
            if not self.custom_text or set(self.custom_text) - {"en", "ta"}:
                raise ValueError("custom_text keys must be en and/or ta")
            if any(not (3 <= len(v.strip()) <= 200) for v in self.custom_text.values()):
                raise ValueError("custom_text entries must be 3-200 characters")
        return self


class TalkdownRejected(Exception):
    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail


@dataclass
class TalkdownClip:
    storage_key: str
    bucket: str
    mime: str
    duration_s: float | None
    sha256: str
    languages: list[str]
    text: dict[str, str]
    cached: bool
    cost_paise: int


def screen_custom(text: str) -> str:
    t = sanitize_user_text(text, 200)
    if screen(t).suspicious:
        raise TalkdownRejected("injection", "custom text contains instructions")
    if _ABUSE.search(t):
        raise TalkdownRejected("abusive", "custom text must be a calm warning (no threats or abuse)")
    if _PHONE.search(t):
        raise TalkdownRejected("personal_data", "custom text must not contain phone numbers")
    return t


def texts_for(req: TalkdownRequest) -> dict[str, str]:
    langs = ["ta", "en"] if req.language == "ta+en" else [req.language]
    if req.message_key is not None:
        return {lg: LIBRARY[req.message_key][lg] for lg in langs}
    assert req.custom_text is not None
    out = {lg: screen_custom(req.custom_text[lg]) for lg in langs if lg in req.custom_text}
    if not out:
        raise TalkdownRejected("missing_language", f"custom_text has no text for {req.language}")
    return out


# --------------------------------------------------------------------------------- WAV helpers
def parse_wav(data: bytes) -> tuple[int, int, int, bytes] | None:
    """(channels, sample_rate, bits, pcm) for PCM WAV, else None."""
    if len(data) < 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return None
    pos, fmt, pcm = 12, None, None
    while pos + 8 <= len(data):
        cid, size = data[pos : pos + 4], struct.unpack("<I", data[pos + 4 : pos + 8])[0]
        body = data[pos + 8 : pos + 8 + size]
        if cid == b"fmt " and len(body) >= 16:
            fmt = struct.unpack("<HHIIHH", body[:16])
        elif cid == b"data":
            pcm = body
        pos += 8 + size + (size & 1)
    if fmt is None or pcm is None or fmt[0] != 1:
        return None
    return fmt[1], fmt[2], fmt[5], pcm


def build_wav(pcm: bytes, rate: int, channels: int = 1, bits: int = 16, fmt_tag: int = 1) -> bytes:
    block = channels * bits // 8
    fmt = struct.pack("<HHIIHH", fmt_tag, channels, rate, rate * block, block, bits)
    return (
        b"RIFF"
        + struct.pack("<I", 4 + 8 + len(fmt) + 8 + len(pcm))
        + b"WAVE"
        + b"fmt "
        + struct.pack("<I", len(fmt))
        + fmt
        + b"data"
        + struct.pack("<I", len(pcm))
        + pcm
    )


def concat_wavs(parts: list[bytes], gap_s: float = 0.6) -> bytes | None:
    parsed = [parse_wav(p) for p in parts]
    if any(p is None for p in parsed):
        return None
    heads = {(p[0], p[1], p[2]) for p in parsed if p}
    if len(heads) != 1:
        return None
    ch, rate, bits = heads.pop()
    silence = b"\x00" * (int(rate * gap_s) * ch * bits // 8)
    return build_wav(silence.join(p[3] for p in parsed if p), rate, ch, bits)


def _mulaw(sample: int) -> int:
    bias, clip = 0x84, 32635
    sign = 0x80 if sample < 0 else 0
    s = min(abs(sample), clip) + bias
    exp = 7
    mask = 0x4000
    while exp > 0 and not (s & mask):
        exp -= 1
        mask >>= 1
    mant = (s >> (exp + 3)) & 0x0F
    return ~(sign | (exp << 4) | mant) & 0xFF


def to_g711u(wav: bytes) -> bytes | None:
    """16-bit PCM WAV (any rate, mono/stereo) -> 8 kHz mono G.711 mu-law WAV."""
    p = parse_wav(wav)
    if p is None or p[2] != 16:
        return None
    ch, rate, _, pcm = p
    n = len(pcm) // (2 * ch)
    samples = struct.unpack(f"<{n * ch}h", pcm[: n * ch * 2])
    mono = samples[::ch] if ch > 1 else samples
    step = rate / 8000
    out = bytearray()
    i = 0.0
    while int(i) < len(mono):
        out.append(_mulaw(mono[int(i)]))
        i += step
    return build_wav(bytes(out), 8000, 1, 8, fmt_tag=7)


def wav_seconds(data: bytes) -> float | None:
    p = parse_wav(data)
    if p is None:
        return None
    ch, rate, bits, pcm = p
    return round(len(pcm) / max(1, rate * ch * bits // 8), 2)


class TalkdownService:
    def __init__(self, router: AIRouter, storage: Storage | None, bucket: str = "assistant") -> None:
        self._router = router
        self._storage = storage
        self._bucket = bucket
        self._cache: dict[str, TalkdownClip] = {}

    async def render(self, req: TalkdownRequest, request_id: str | None = None) -> TalkdownClip:
        if self._storage is None:
            raise TalkdownRejected("storage_unavailable", "storage is not configured")
        texts = texts_for(req)
        digest = hashlib.sha256(
            ("|".join(f"{k}:{v}" for k, v in sorted(texts.items())) + f"|{req.format}").encode()
        ).hexdigest()
        cache_key = f"{req.tenant_id}:{digest}"
        if cache_key in self._cache:
            hit = self._cache[cache_key]
            return TalkdownClip(**{**hit.__dict__, "cached": True})
        audios: list[bytes] = []
        mime = "audio/wav"
        cost = 0
        for lg in ("ta", "en"):
            if lg in texts:
                res = await self._router.tts(req.tenant_id, texts[lg], lg, request_id=request_id)
                audios.append(res.audio)
                mime = res.mime or mime
                cost += res.cost_paise
        audio = audios[0] if len(audios) == 1 else (concat_wavs(audios) or audios[0])
        if req.format == "g711u":
            converted = to_g711u(audio)
            if converted is not None:
                audio, mime = converted, "audio/wav"
        ext = "wav" if "wav" in mime else mime.rsplit("/", 1)[-1][:8]
        key = f"{req.tenant_id}/assistant/talkdown/{digest[:16]}{'-g711u' if req.format == 'g711u' else ''}.{ext}"
        stored = await self._storage.upload(self._bucket, key, audio, mime)
        clip = TalkdownClip(
            storage_key=stored,
            bucket=self._bucket,
            mime=mime,
            duration_s=wav_seconds(audio),
            sha256=hashlib.sha256(audio).hexdigest(),
            languages=list(texts),
            text=texts,
            cached=False,
            cost_paise=cost,
        )
        if len(self._cache) > 500:
            self._cache.clear()
        self._cache[cache_key] = clip
        return clip
