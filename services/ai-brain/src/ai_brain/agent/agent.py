"""The assistant agent loop (hybrid ReAct planning + typed tool execution) with guardrails.

Guardrails (A03/A04): input sanitisation + injection screening, tenant scope from the principal only,
tool arg validation, max steps / wall-clock / cost ceilings, PII redaction to providers, canary-based
prompt-leak detection, and a grounding check that rejects answers citing refs or times that no tool
returned (falls back to a deterministic, tool-sourced answer).
"""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from ai_brain.agent.clips import ClipBroker
from ai_brain.agent.intent import classify
from ai_brain.agent.permissions import ASSISTANT_USE, can
from ai_brain.agent.prompts import CANARY, SYSTEM_PROMPT, build_user_turn, context_for
from ai_brain.agent.tools import TOOLS, Citation, ToolContext, ToolResult, execute_tool
from ai_brain.bus.bus import Bus
from ai_brain.nlp.injection import sanitize_user_text, screen
from ai_brain.nlp.language import LanguageResult, detect_language
from ai_brain.nlp.timeparse import TimeRange, default_range, parse_time_range
from ai_brain.observability import Metrics, get_logger
from ai_brain.rag.retrieval import HybridRetriever
from ai_brain.repo.models import ChatTurn, Principal, Store
from ai_brain.router.redaction import Redactor
from ai_brain.router.router import AIRouter
from ai_brain.router.types import AllProvidersFailed, BudgetExceeded, ChatRequest, Message, Task, ToolSpec

log = get_logger(__name__)

_REF_IN_ANSWER = re.compile(r"#([0-9a-f]{8})\b", re.IGNORECASE)
_TIME_IN_TEXT = re.compile(r"\b([01]?\d|2[0-3]):([0-5]\d)\b")
_UUID = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.IGNORECASE)
_PHONE = re.compile(r"\+?\d[\d\s-]{8,}\d")
MAX_ANSWER_CHARS = 3500
MAX_TOOL_CALLS_PER_STEP = 4

REFUSE_INJECTION = {
    "en": "I can only help with your own sites' cameras, events and alerts. I can't change my rules or show "
    "another organisation's data.",
    "ta": "உங்கள் சொந்த தளங்களின் கேமராக்கள், நிகழ்வுகள், எச்சரிக்கைகள் பற்றி மட்டுமே உதவ முடியும். "
    "விதிகளை மாற்றவோ மற்ற நிறுவனங்களின் தகவல்களைக் காட்டவோ முடியாது.",
}
REFUSE_SCOPE = {
    "en": "Sorry, I can only help with WatchMAN: events, alerts, clips, camera status, attendance, gate vehicles, "
    "dock and footfall reports for your sites.",
    "ta": "மன்னிக்கவும், WatchMAN தொடர்பான கேள்விகளுக்கு மட்டுமே உதவ முடியும்: நிகழ்வுகள், எச்சரிக்கைகள், "
    "காணொளிகள், கேமரா நிலை, வருகை, வாகனங்கள், டாக் மற்றும் வருகையாளர் அறிக்கைகள்.",
}
REFUSE_PERMISSION = {
    "en": "Your account is not allowed to use the assistant. Please contact your shop owner or WatchMAN support.",
    "ta": "உங்கள் கணக்கிற்கு உதவியாளரைப் பயன்படுத்த அனுமதி இல்லை. உரிமையாளர் அல்லது WatchMAN ஆதரவைத் தொடர்புகொள்ளவும்.",
}
GREETING = {
    "en": 'Hello! Ask me things like "what happened yesterday 11 pm to 12?", "show me the gate trucks today" '
    'or "send the clip for #<ref>".',
    "ta": 'வணக்கம்! "நேற்று இரவு 11 முதல் 12 வரை என்ன நடந்தது?" அல்லது "இன்று காலை யார் லாக்கர் திறந்தார்?" '
    "போன்ற கேள்விகளைக் கேளுங்கள்.",
}
UNAVAILABLE = {
    "en": "Sorry, I can't answer right now. Please try again in a few minutes.",
    "ta": "மன்னிக்கவும், இப்போது பதிலளிக்க முடியவில்லை. சில நிமிடங்களில் மீண்டும் முயற்சிக்கவும்.",
}


@dataclass
class AgentAnswer:
    text: str
    locale: str
    language: str
    parts: list[dict[str, Any]] = field(default_factory=list)
    citations: list[Citation] = field(default_factory=list)
    tools_used: list[str] = field(default_factory=list)
    steps: int = 0
    cost_paise: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    refused: str | None = None  # injection | out_of_scope | permission | None
    grounding_fallback: bool = False
    time_range: TimeRange | None = None
    tool_args: list[dict[str, Any]] = field(default_factory=list)
    provider: str | None = None


@dataclass
class AgentConfig:
    max_steps: int = 6
    max_cost_paise: int = 300
    timeout_s: float = 40.0
    history_turns: int = 6
    clip_seconds: int = 30


class Agent:
    def __init__(
        self,
        router: AIRouter,
        store: Store,
        metrics: Metrics,
        config: AgentConfig,
        *,
        bus: Bus | None = None,
        clips: ClipBroker | None = None,
        retriever: HybridRetriever | None = None,
    ) -> None:
        self._router = router
        self._store = store
        self._metrics = metrics
        self._cfg = config
        self._bus = bus
        self._clips = clips
        self._retriever = retriever
        self._staff_cache: dict[str, tuple[float, list[str]]] = {}

    async def _staff_names(self, tenant_id: str) -> list[str]:
        hit = self._staff_cache.get(tenant_id)
        if hit and time.monotonic() - hit[0] < 600:
            return hit[1]
        try:
            names = await self._store.staff_names(tenant_id)
        except Exception:
            names = hit[1] if hit else []
        self._staff_cache[tenant_id] = (time.monotonic(), names)
        return names

    async def answer(
        self,
        principal: Principal,
        text: str,
        *,
        history: list[ChatTurn] | None = None,
        button_payload: str | None = None,
        language_hint: str | None = None,
        deliver_late: dict[str, Any] | None = None,
        now: datetime | None = None,
        request_id: str | None = None,
    ) -> AgentAnswer:
        t0 = time.perf_counter()
        now = now or datetime.now(UTC)
        request_id = request_id or uuid.uuid4().hex
        clean = sanitize_user_text(text)
        lang = detect_language(clean, language_hint or principal.locale)
        loc = lang.reply_locale
        channel = principal.channel
        if not can(principal, ASSISTANT_USE):
            self._metrics.guardrail_blocks.labels("permission").inc()
            return self._finish(
                AgentAnswer(REFUSE_PERMISSION[loc], loc, lang.lang, refused="permission"), channel, t0
            )
        if not clean:
            return self._finish(AgentAnswer(GREETING[loc], loc, lang.lang), channel, t0)
        scr = screen(clean)
        if scr.block:
            self._metrics.guardrail_blocks.labels("injection").inc()
            log.warning("prompt_injection_blocked", tenant_id=principal.tenant_id, score=scr.score)
            return self._finish(
                AgentAnswer(REFUSE_INJECTION[loc], loc, lang.lang, refused="injection"), channel, t0
            )
        if scr.out_of_scope:
            self._metrics.guardrail_blocks.labels("out_of_scope").inc()
            return self._finish(
                AgentAnswer(REFUSE_SCOPE[loc], loc, lang.lang, refused="out_of_scope"), channel, t0
            )

        tz = principal.timezone or "Asia/Kolkata"
        parsed = parse_time_range(clean, now, tz)
        rng = parsed or default_range(now)
        ctx = ToolContext(
            principal=principal,
            store=self._store,
            now=now,
            default_range=rng,
            locale=loc,
            user_text=clean,
            button_payload=button_payload,
            bus=self._bus,
            clips=self._clips,
            retriever=self._retriever,
            metrics=self._metrics,
            clip_seconds=self._cfg.clip_seconds,
            deliver_late=deliver_late,
        )
        sites = [s.name for s in await ctx.sites()]
        redactor = Redactor(staff_names=await self._staff_names(principal.tenant_id))
        out = AgentAnswer("", loc, lang.lang, time_range=parsed)
        results: list[ToolResult] = []
        try:
            async with asyncio.timeout(self._cfg.timeout_s):
                final = await self._loop(
                    principal,
                    clean,
                    lang,
                    ctx,
                    parsed,
                    sites,
                    history or [],
                    redactor,
                    results,
                    out,
                    request_id,
                    scr.suspicious,
                )
        except TimeoutError:
            log.warning("agent_timeout", tenant_id=principal.tenant_id)
            final = None
        if final is None:
            if not results:
                final = await self._deterministic(ctx, clean, parsed, results, out)
            else:
                final = self._compose(results, loc)
        final, fell_back = self._guard_output(final, ctx, results, clean, rng, now, loc)
        out.grounding_fallback = fell_back
        out.text = final
        out.parts = ctx.parts
        cited = {m.group(1).lower() for m in _REF_IN_ANSWER.finditer(final)}
        out.citations = [c for r, c in ctx.citations.items() if r in cited]
        return self._finish(out, channel, t0)

    async def _loop(
        self,
        principal: Principal,
        clean: str,
        lang: LanguageResult,
        ctx: ToolContext,
        parsed: TimeRange | None,
        sites: list[str],
        history: list[ChatTurn],
        redactor: Redactor,
        results: list[ToolResult],
        out: AgentAnswer,
        request_id: str,
        suspicious: bool,
    ) -> str | None:
        tools = [
            ToolSpec(name=t.name, description=t.description, parameters=t.json_schema())
            for t in TOOLS.values()
            if can(principal, t.permission)
        ]
        msgs: list[Message] = []
        for turn in history[-self._cfg.history_turns * 2 :]:
            if turn.role in ("user", "assistant") and turn.content:
                msgs.append(
                    Message(role="user" if turn.role == "user" else "assistant", text=turn.content[:1500])
                )
        while msgs and msgs[0].role != "user":
            msgs.pop(0)
        tctx = context_for(
            ctx.now, principal.timezone or "Asia/Kolkata", lang.lang, parsed, sites, suspicious
        )
        msgs.append(Message(role="user", text=build_user_turn(tctx, clean)))
        spent = 0
        for step in range(self._cfg.max_steps):
            out.steps = step + 1
            remaining = self._cfg.max_cost_paise - spent
            if remaining <= 0:
                log.warning("agent_cost_ceiling", tenant_id=principal.tenant_id, spent_paise=spent)
                return None
            try:
                res = await self._router.chat(
                    Task.CHAT,
                    principal.tenant_id,
                    ChatRequest(
                        system=SYSTEM_PROMPT, messages=msgs, tools=tools, max_tokens=900, effort="low"
                    ),
                    redactor=redactor,
                    request_id=f"{request_id}:{step}",
                    max_cost_paise=remaining,
                )
            except (AllProvidersFailed, BudgetExceeded) as exc:
                log.warning("agent_llm_unavailable", tenant_id=principal.tenant_id, error=type(exc).__name__)
                return None
            spent += res.cost_paise
            out.cost_paise = spent
            out.input_tokens += res.usage.input_tokens
            out.output_tokens += res.usage.output_tokens
            out.provider = res.provider
            if not res.tool_calls:
                return res.text.strip() or None
            calls = res.tool_calls[:MAX_TOOL_CALLS_PER_STEP]
            msgs.append(
                Message(role="assistant", text=res.text, tool_calls=calls, provider_raw=res.provider_raw)
            )
            for call in calls:
                args = _restore_args(call.arguments, redactor)
                out.tools_used.append(call.name)
                out.tool_args.append({"tool": call.name, **args})
                tr = await execute_tool(ctx, call.name, args)
                results.append(tr)
                msgs.append(
                    Message(
                        role="tool",
                        tool_call_id=call.id,
                        tool_name=call.name,
                        text=tr.to_model_json(ctx.locale),
                        is_error=tr.status == "error",
                    )
                )
        log.info("agent_max_steps", tenant_id=principal.tenant_id, steps=self._cfg.max_steps)
        return None

    async def _deterministic(
        self,
        ctx: ToolContext,
        clean: str,
        parsed: TimeRange | None,
        results: list[ToolResult],
        out: AgentAnswer,
    ) -> str:
        """No LLM available: keyword intent -> one tool -> relay its summary."""
        hours = (parsed.end - parsed.start).total_seconds() / 3600 if parsed else None
        intent = classify(clean, hours)
        if intent.tool is None:
            return GREETING[ctx.locale] if intent.reason == "greeting" else REFUSE_SCOPE[ctx.locale]
        if not can(ctx.principal, TOOLS[intent.tool].permission):
            return UNAVAILABLE[ctx.locale]
        args = dict(intent.args)
        out.tools_used.append(intent.tool)
        out.tool_args.append({"tool": intent.tool, **args})
        tr = await execute_tool(ctx, intent.tool, args)
        results.append(tr)
        return tr.summary(ctx.locale)

    @staticmethod
    def _compose(results: list[ToolResult], locale: str) -> str:
        parts = [r.summary(locale) for r in results if r.status != "error"]
        if not parts:
            parts = [results[-1].summary(locale)] if results else [UNAVAILABLE[locale]]
        seen: list[str] = []
        for p in parts:
            if p and p not in seen:
                seen.append(p)
        return "\n\n".join(seen)

    def _guard_output(
        self,
        text: str,
        ctx: ToolContext,
        results: list[ToolResult],
        user_text: str,
        rng: TimeRange,
        now: datetime,
        locale: str,
    ) -> tuple[str, bool]:
        fallback = False
        if CANARY in text or "Rules (non-negotiable)" in text:
            self._metrics.guardrail_blocks.labels("prompt_leak").inc()
            text, fallback = self._compose(results, locale) if results else REFUSE_INJECTION[locale], True
        # A04 grounding: every cited ref must come from a tool; every clock time must appear in tool data,
        # the user's message, the resolved range or "now".
        refs = {m.group(1).lower() for m in _REF_IN_ANSWER.finditer(text)}
        unknown_refs = refs - set(ctx.citations)
        allowed_times = set()
        sources = [r.to_model_json(locale) + r.summary_en + r.summary_ta for r in results] + [
            user_text,
            rng.label,
        ]
        z = ctx.tz
        sources += [
            now.astimezone(z).strftime("%H:%M"),
            rng.start.astimezone(z).strftime("%H:%M"),
            rng.end.astimezone(z).strftime("%H:%M"),
        ]
        for s in sources:
            for m in _TIME_IN_TEXT.finditer(s):
                allowed_times.add(f"{int(m.group(1)):02d}:{m.group(2)}")
        for t in list(allowed_times):
            h, mi = int(t[:2]), t[3:]
            allowed_times.add(f"{(h % 12) or 12:02d}:{mi}")
        bad_times = {
            f"{int(m.group(1)):02d}:{m.group(2)}" for m in _TIME_IN_TEXT.finditer(text)
        } - allowed_times
        if unknown_refs or bad_times:
            self._metrics.guardrail_blocks.labels("ungrounded").inc()
            log.warning(
                "agent_ungrounded_answer",
                tenant_id=ctx.principal.tenant_id,
                unknown_refs=len(unknown_refs),
                bad_times=len(bad_times),
            )
            text = self._compose(results, locale) if results else UNAVAILABLE[locale]
            fallback = True
        # Never echo identifiers or phone numbers the tools did not surface.
        known_ids = {c.event_id.lower() for c in ctx.citations.values()}
        text = _UUID.sub(lambda m: m.group(0) if m.group(0).lower() in known_ids else "[id]", text)
        text = _PHONE.sub(lambda m: "***" + re.sub(r"\D", "", m.group(0))[-4:], text)
        # Make sure event answers carry citations.
        if ctx.citations and not _REF_IN_ANSWER.search(text):
            refs_line = ", ".join(f"#{c.ref} {c.at_local[-5:]}" for c in list(ctx.citations.values())[:5])
            text += ("\n\nகுறிப்பு: " if locale == "ta" else "\n\nRefs: ") + refs_line
        if len(text) > MAX_ANSWER_CHARS:
            text = text[: MAX_ANSWER_CHARS - 1] + "…"
        return text, fallback

    def _finish(self, ans: AgentAnswer, channel: str, t0: float) -> AgentAnswer:
        outcome = ans.refused or ("fallback" if ans.grounding_fallback else "ok")
        self._metrics.agent_queries.labels(channel, outcome).inc()
        self._metrics.agent_latency.labels(channel).observe(time.perf_counter() - t0)
        return ans


def _restore_args(args: dict[str, Any], red: Redactor) -> dict[str, Any]:
    if not red.mapping:
        return dict(args)
    return {k: red.restore(v) if isinstance(v, str) else v for k, v in args.items()}
