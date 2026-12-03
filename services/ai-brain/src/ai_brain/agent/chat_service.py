"""WhatsApp assistant: ``wm.chat.inbound.<tenant>`` -> agent -> ``wm.chat.outbound.<tenant>``.

Identity: the tenant comes from the NATS subject (set by the gateway after verifying the WhatsApp
signature) and must equal the payload tenant; the user is resolved from (tenant, phone) in the
database. Model output never influences either (A03).
"""

from __future__ import annotations

import re
import time
import uuid
from collections import OrderedDict, deque
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from ai_brain.agent.agent import Agent
from ai_brain.agent.clips import PendingClip
from ai_brain.bus.bus import Bus, Envelope, PermanentError
from ai_brain.contracts import ChatInbound, ChatOutbound, ClipReady, OutButton, OutPart
from ai_brain.controls.parser import parse_button, parse_control
from ai_brain.media.media import MediaFetcher, MediaTooLarge, MediaUnavailable, Storage, estimate_duration_s
from ai_brain.nlp.language import detect_language
from ai_brain.observability import Metrics, get_logger, mask_phone
from ai_brain.repo.models import Principal, Store
from ai_brain.router.router import AIRouter
from ai_brain.router.types import AllProvidersFailed, BudgetExceeded

log = get_logger(__name__)

TEXT = {
    "unregistered": {
        "en": "This number is not registered with WatchMAN. Please ask your shop owner to add you.",
        "ta": "இந்த எண் WatchMAN-இல் பதிவு செய்யப்படவில்லை. உங்கள் கடை உரிமையாளரிடம் சேர்க்கச் சொல்லுங்கள்.",
    },
    "rate_limited": {
        "en": "You're sending messages too quickly. Please wait a minute and try again.",
        "ta": "மிக வேகமாக செய்திகள் அனுப்புகிறீர்கள். ஒரு நிமிடம் கழித்து முயற்சிக்கவும்.",
    },
    "voice_too_long": {
        "en": "Your voice note is longer than 2 minutes. Please send a shorter one (under 2 minutes) or type.",
        "ta": "உங்கள் குரல் பதிவு 2 நிமிடங்களுக்கு மேல் உள்ளது. 2 நிமிடத்திற்குள் மீண்டும் அனுப்பவும் அல்லது தட்டச்சு செய்யவும்.",
    },
    "voice_unclear": {
        "en": "Sorry, I couldn't understand the voice note. Please resend it clearly or type your question.",
        "ta": "மன்னிக்கவும், குரல் பதிவு புரியவில்லை. தெளிவாக மீண்டும் அனுப்பவும் அல்லது தட்டச்சு செய்யவும்.",
    },
    "image": {
        "en": "I can't read photos yet. Please type or send a voice note.",
        "ta": "புகைப்படங்களை இன்னும் படிக்க முடியாது. தட்டச்சு செய்யவும் அல்லது குரல் பதிவு அனுப்பவும்.",
    },
    "error": {
        "en": "Sorry, something went wrong. Please try again in a minute.",
        "ta": "மன்னிக்கவும், ஏதோ தவறு நடந்தது. ஒரு நிமிடத்தில் மீண்டும் முயற்சிக்கவும்.",
    },
    "sos": {
        "en": "If anyone is in danger, call 112 now. Your SOS message was received by WatchMAN.",
        "ta": "யாருக்காவது ஆபத்து என்றால் உடனே 112 அழைக்கவும். உங்கள் SOS செய்தி WatchMAN-க்கு கிடைத்தது.",
    },
    "clip_ready": {"en": "Here is the clip you asked for.", "ta": "நீங்கள் கேட்ட காணொளி இதோ."},
}
_SOS = re.compile(r"^\s*(sos|உதவி|help me|emergency)\s*[!.]*\s*$", re.IGNORECASE)


def _reference_time(received_at: datetime | None) -> datetime:
    """'today' / 'this morning' are relative to when the user sent the message (the gateway's
    received_at), not to when a possibly backlogged consumer handles it. Future stamps (clock skew
    beyond 5 min) fall back to the local clock."""
    now = datetime.now(UTC)
    if received_at is None:
        return now
    ra = received_at if received_at.tzinfo else received_at.replace(tzinfo=UTC)
    return ra if ra <= now + timedelta(minutes=5) else now


@dataclass
class RateLimiter:
    per_min: int
    per_day: int
    clock: Callable[[], float] = time.monotonic
    _hits: dict[str, deque[float]] = field(default_factory=dict)

    def allow(self, key: str) -> bool:
        now = self.clock()
        q = self._hits.setdefault(key, deque())
        while q and now - q[0] > 86400:
            q.popleft()
        last_min = sum(1 for t in q if now - t <= 60)
        if last_min >= self.per_min or len(q) >= self.per_day:
            return False
        q.append(now)
        return True

    async def allow_async(self, key: str) -> bool:
        """Async entry point (overridden by the cluster-wide SharedRateLimiter)."""
        return self.allow(key)


@dataclass
class VoiceConfig:
    max_seconds: float = 120.0
    max_bytes: int = 5_000_000
    tts_reply: bool = True
    bucket: str = "assistant"


class _LRU:
    def __init__(self, size: int = 5000) -> None:
        self._d: OrderedDict[str, None] = OrderedDict()
        self._size = size

    def add(self, k: str) -> None:
        self._d[k] = None
        self._d.move_to_end(k)
        while len(self._d) > self._size:
            self._d.popitem(last=False)

    def __contains__(self, k: object) -> bool:
        return k in self._d


class ChatService:
    def __init__(
        self,
        store: Store,
        agent: Agent,
        router: AIRouter,
        bus: Bus,
        metrics: Metrics,
        rate: RateLimiter,
        voice: VoiceConfig,
        media: MediaFetcher | None = None,
        storage: Storage | None = None,
        history_turns: int = 6,
        controls: Any | None = None,
    ) -> None:
        self._store = store
        self._agent = agent
        self._router = router
        self._bus = bus
        self._metrics = metrics
        self._rate = rate
        self._voice = voice
        self._media = media
        self._storage = storage
        self._history = history_turns
        self.controls = controls  # ControlService (BL-04); optional so older wiring keeps working
        self._done = _LRU()
        self._notified_unregistered = _LRU()

    # ------------------------------------------------------------------------------ bus entry
    async def handle(self, env: Envelope) -> None:
        try:
            msg = ChatInbound.model_validate(env.data)
        except ValidationError as exc:
            raise PermanentError(f"invalid chat.inbound ({exc.error_count()} errors)") from exc
        if env.subject.rsplit(".", 1)[-1] != msg.tenant_id:
            raise PermanentError("subject tenant does not match payload tenant")
        await self.process(msg)

    async def process(self, msg: ChatInbound) -> ChatOutbound | None:
        key = f"{msg.tenant_id}:{msg.wa_message_id}"
        if key in self._done or await self._store.inbound_seen(msg.tenant_id, f"reply:{msg.wa_message_id}"):
            return None  # idempotent on redelivery
        hint_loc = "ta" if (msg.locale_hint or "").startswith("ta") else "en"
        principal = await self._store.resolve_user_by_phone(msg.tenant_id, msg.phone_e164)
        if principal is None:
            log.info("chat_unregistered_number", tenant_id=msg.tenant_id, phone=mask_phone(msg.phone_e164))
            self._metrics.agent_queries.labels("whatsapp", "unregistered").inc()
            day_key = f"{msg.tenant_id}:{msg.phone_e164}:{time.strftime('%Y%m%d')}"
            self._done.add(key)
            if day_key in self._notified_unregistered:
                return None
            self._notified_unregistered.add(day_key)
            return await self._send(
                msg, None, [OutPart(type="text", text=TEXT["unregistered"][hint_loc])], hint_loc
            )
        principal = replace(principal, channel="whatsapp")
        profile_loc = "ta" if (principal.locale or hint_loc) == "ta" else "en"
        typed = (msg.text or "").strip()
        loc = detect_reply_locale(typed, profile_loc) if typed else profile_loc
        if not await self._rate.allow_async(f"{msg.tenant_id}:{principal.user_id}"):
            self._metrics.guardrail_blocks.labels("rate_limit").inc()
            self._done.add(key)
            return await self._send(
                msg, principal, [OutPart(type="text", text=TEXT["rate_limited"][loc])], loc
            )

        conv_id = await self._store.get_or_create_conversation(
            msg.tenant_id, principal.user_id, msg.phone_e164, "whatsapp", loc
        )
        history = await self._store.recent_chat_turns(msg.tenant_id, conv_id, self._history * 2)
        try:
            text, was_voice, early = await self._extract_text(msg, principal, loc)
        except Exception:
            log.exception("chat_extract_failed", tenant_id=msg.tenant_id)
            text, was_voice, early = None, msg.type == "audio", TEXT["voice_unclear"][loc]
        if not await self._store.inbound_seen(msg.tenant_id, msg.wa_message_id):
            await self._store.append_chat_message(
                msg.tenant_id,
                conv_id,
                "user",
                text or f"[{msg.type}]",
                msg_type=_msg_type(msg.type),
                wa_message_id=msg.wa_message_id,
                locale=loc,
            )
        if early is not None:
            out = await self._send(msg, principal, [OutPart(type="text", text=early)], loc)
            await self._store_reply(msg, conv_id, early, loc, [], None)
            return out
        assert text is not None
        if _SOS.match(text):
            out = await self._send(msg, principal, [OutPart(type="text", text=TEXT["sos"][loc])], loc)
            await self._store_reply(msg, conv_id, TEXT["sos"][loc], loc, [], None)
            log.warning("chat_sos_keyword", tenant_id=msg.tenant_id, user_id=principal.user_id)
            return out
        handled = await self._try_controls(msg, principal, text, conv_id, loc)
        if handled is not None:
            return handled
        try:
            ans = await self._agent.answer(
                principal,
                text,
                history=history,
                button_payload=msg.button_payload or msg.interactive_id,
                language_hint=msg.locale_hint or principal.locale,
                request_id=msg.message_id,
                now=_reference_time(msg.received_at),
                deliver_late={
                    "phone_e164": msg.phone_e164,
                    "reply_to": msg.message_id,
                    "user_id": principal.user_id,
                },
            )
        except Exception:
            log.exception("agent_failed", tenant_id=msg.tenant_id)
            out = await self._send(msg, principal, [OutPart(type="text", text=TEXT["error"][loc])], loc)
            await self._store_reply(msg, conv_id, TEXT["error"][loc], loc, [], None)
            return out
        out_loc = "ta" if ans.locale == "ta" else "en"
        parts = [OutPart(type="text", text=chunk) for chunk in _chunks(ans.text, 4000)][:4]
        for p in ans.parts[:5]:
            parts.append(OutPart(type=p["type"], storage_key=p["storage_key"], caption=p.get("caption")))
        if was_voice and self._voice.tts_reply and self._storage is not None and not ans.refused:
            audio = await self._tts(msg, principal, ans.text, ans.language)
            if audio:
                key, mime, dur = audio
                parts.append(
                    OutPart(
                        type="audio",
                        storage_key=key,
                        storage_bucket="assistant",
                        mime=mime[:64],
                        duration_s=dur,
                    )
                )
        out = await self._send(msg, principal, parts[:10], out_loc)
        await self._store_reply(
            msg,
            conv_id,
            ans.text,
            out_loc,
            [c.event_id for c in ans.citations],
            ans,
            parts=[p.model_dump(exclude_none=True) for p in parts],
        )
        return out

    # ------------------------------------------------------------------------------ controls
    async def _try_controls(
        self, msg: ChatInbound, principal: Principal, text: str, conv_id: str, loc: str
    ) -> ChatOutbound | None:
        """BL-04: alert buttons and arm/disarm/snooze/... commands are deterministic (no LLM).

        Order: button payload -> pending yes/no confirmation -> typed control command. Anything not
        recognised (or a question) falls through to the agent.
        """
        if self.controls is None:
            return None
        reply = None
        try:
            raw = (msg.button_payload or msg.interactive_id or "").strip()
            btn = parse_button(raw) if raw and msg.type in ("button", "interactive") else None
            if btn is not None:
                reply = await self.controls.handle_button(principal, btn, conv_id, loc)
            elif msg.type in ("text", "audio"):
                tz = ZoneInfo(principal.timezone or "Asia/Kolkata")
                intent = parse_control(text, _reference_time(msg.received_at).astimezone(tz))
                if intent is not None:
                    reply = await self.controls.handle_intent(principal, intent, conv_id, loc)
        except Exception:
            log.exception("control_failed", tenant_id=msg.tenant_id)
            reply = None
            self._metrics.control_actions.labels("unknown", "error").inc()
        if reply is None:
            return None
        out = await self._send(
            msg,
            principal,
            [OutPart(type="text", text=reply.text[:4000])],
            loc,
            buttons=reply.buttons or None,
            kind=reply.kind,
        )
        await self._store_reply(msg, conv_id, reply.text, loc, [], None)
        return out

    # ------------------------------------------------------------------------------ helpers
    async def _extract_text(
        self, msg: ChatInbound, principal: Principal, loc: str
    ) -> tuple[str | None, bool, str | None]:
        if msg.type == "interactive" and (msg.interactive_id or msg.button_payload):
            # R4: list/button replies carry the selected row/button id
            return _button_to_text((msg.interactive_id or msg.button_payload or "").strip()), False, None
        if msg.type in ("text", "interactive"):
            t = (msg.text or msg.button_payload or "").strip()
            return t, False, None if t else TEXT["voice_unclear"][loc]
        if msg.type == "button":
            payload = (msg.button_payload or msg.text or "").strip()
            return _button_to_text(payload), False, None
        if msg.type == "image":
            return None, False, TEXT["image"][loc]
        # audio (A10): bounded download, 2-minute limit, never crash
        if not msg.audio_media_id or self._media is None:
            return None, True, TEXT["voice_unclear"][loc]
        if msg.audio_duration_s is not None and msg.audio_duration_s > self._voice.max_seconds:
            self._metrics.guardrail_blocks.labels("voice_too_long").inc()
            return None, True, TEXT["voice_too_long"][loc]
        try:
            data, mime = await self._media.fetch(msg.tenant_id, msg.audio_media_id, self._voice.max_bytes)
        except MediaTooLarge:
            self._metrics.guardrail_blocks.labels("voice_too_long").inc()
            return None, True, TEXT["voice_too_long"][loc]
        except MediaUnavailable:
            return None, True, TEXT["voice_unclear"][loc]
        duration = estimate_duration_s(data, msg.audio_mime or mime, msg.audio_duration_s)
        if duration > self._voice.max_seconds:
            self._metrics.guardrail_blocks.labels("voice_too_long").inc()
            return None, True, TEXT["voice_too_long"][loc]
        if duration < 0.3 or len(data) < 200:
            return None, True, TEXT["voice_unclear"][loc]
        try:
            stt = await self._router.stt(
                msg.tenant_id, data, msg.audio_mime or mime, None, duration, request_id=msg.message_id
            )
        except (AllProvidersFailed, BudgetExceeded):
            return None, True, TEXT["voice_unclear"][loc]
        text = stt.text.strip()
        if len(text) < 2:
            return None, True, TEXT["voice_unclear"][loc]
        return text, True, None

    async def _tts(
        self, msg: ChatInbound, principal: Principal, text: str, language: str
    ) -> tuple[str, str, float | None] | None:
        assert self._storage is not None
        spoken = re.sub(r"\[#?[0-9a-f]{8}[^\]]*\]|#[0-9a-f]{8}", "", text)[:900]
        lang = "ta" if language in ("ta", "tanglish") else "en"
        try:
            res = await self._router.tts(msg.tenant_id, spoken, lang, request_id=msg.message_id)
            key = f"{msg.tenant_id}/assistant/{uuid.uuid4().hex}.wav"
            stored = await self._storage.upload(self._voice.bucket, key, res.audio, res.mime)
            return stored, res.mime, wav_duration_s(res.audio)
        except Exception as exc:  # TTS is best-effort; text reply already covers the answer
            log.warning("tts_reply_failed", tenant_id=msg.tenant_id, error=type(exc).__name__)
            return None

    async def _send(
        self,
        msg: ChatInbound,
        principal: Principal | None,
        parts: list[OutPart],
        loc: str,
        *,
        buttons: list[OutButton] | None = None,
        kind: str | None = None,
    ) -> ChatOutbound:
        out = ChatOutbound(
            buttons=buttons,
            kind=kind,  # type: ignore[arg-type]
            context_wa_message_id=msg.wa_message_id if buttons else None,
            reply_to=msg.message_id,
            tenant_id=msg.tenant_id,
            user_id=principal.user_id if principal else None,
            phone_e164=msg.phone_e164,
            parts=parts,
            locale="ta" if loc == "ta" else "en",
        )
        await self._bus.publish(f"wm.chat.outbound.{msg.tenant_id}", out.payload(), msg_id=out.message_id)
        self._done.add(f"{msg.tenant_id}:{msg.wa_message_id}")
        return out

    async def _store_reply(
        self,
        msg: ChatInbound,
        conv_id: str,
        text: str,
        loc: str,
        cited: list[str],
        ans: Any,
        parts: list[dict[str, Any]] | None = None,
    ) -> None:
        try:
            await self._store.append_chat_message(
                msg.tenant_id,
                conv_id,
                "assistant",
                text,
                wa_message_id=f"reply:{msg.wa_message_id}",
                cited_event_ids=cited,
                locale=loc,
                input_tokens=getattr(ans, "input_tokens", None),
                output_tokens=getattr(ans, "output_tokens", None),
                parts=parts,
                tool_calls=getattr(ans, "tool_args", None) or None,
            )
        except Exception as exc:  # reply already sent; history is best-effort
            log.warning("chat_reply_persist_failed", tenant_id=msg.tenant_id, error=type(exc).__name__)

    async def deliver_late_clip(self, pending: PendingClip, ready: ClipReady) -> None:
        ctx = pending.deliver_late or {}
        phone = ctx.get("phone_e164")
        if not phone:
            return
        if ready.status == "failed" or not ready.storage_key:
            parts = [OutPart(type="text", text="The requested clip is not available for that time.")]
        else:
            parts = [
                OutPart(type="video", storage_key=ready.storage_key, caption=pending.caption[:1024] or None)
            ]
        out = ChatOutbound(
            reply_to=ctx.get("reply_to"),
            tenant_id=pending.tenant_id,
            user_id=ctx.get("user_id"),
            phone_e164=phone,
            parts=parts,
            locale="en",
        )
        await self._bus.publish(f"wm.chat.outbound.{pending.tenant_id}", out.payload(), msg_id=out.message_id)


def _chunks(text: str, n: int) -> list[str]:
    text = text.strip() or "…"
    return [text[i : i + n] for i in range(0, len(text), n)]


def _msg_type(t: str) -> str:
    return {"interactive": "button"}.get(t, t)


def _button_to_text(payload: str) -> str:
    # Alert buttons arrive as "<action>:<alert_id>" (gateway also handles these directly).
    m = re.match(r"^(ack|false_alarm|real_incident|resolve):([0-9a-f-]{8,36})$", payload)
    if m:
        verb = {
            "ack": "ack",
            "false_alarm": "mark false alarm",
            "real_incident": "mark real incident",
            "resolve": "resolve",
        }[m.group(1)]
        return f"{verb} alert #{m.group(2).replace('-', '')[-8:]}"
    return payload[:256]


def wav_duration_s(data: bytes) -> float | None:
    """Duration of a PCM WAV from its header (``None`` if not a RIFF/WAVE file)."""
    if len(data) < 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return None
    byte_rate = int.from_bytes(data[28:32], "little")
    if byte_rate <= 0:
        return None
    idx = data.find(b"data", 12)
    size = int.from_bytes(data[idx + 4 : idx + 8], "little") if idx >= 0 else len(data) - 44
    return round(min(size, len(data)) / byte_rate, 3)


def detect_reply_locale(text: str, hint: str | None) -> str:
    return detect_language(text, hint).reply_locale
