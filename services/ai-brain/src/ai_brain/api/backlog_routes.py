"""Backlog endpoints (contracts/additions/ai-brain.md §4): prompt rules (BL-11), evidence narrative /
FIR draft (BL-08), talk-down audio (BL-13) and natural-language event search with appearance filters.

All are internal (``/v1/*`` -> internal bearer, R5). The gateway authenticates the end user and
passes ``tenant_id`` / ``user_id``; membership, site scope and permissions are re-loaded from the
database here (A03) – a body can never widen scope.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, model_validator

from ai_brain.agent.permissions import can
from ai_brain.api.routes import AssistantQuery, _AudioError, _svc, problem, transcribe_voice_note
from ai_brain.catalog_data import RULES
from ai_brain.evidence.narrative import NarrativeRequest, generate
from ai_brain.repo.models import EventQuery, Principal
from ai_brain.router.types import AllProvidersFailed, BudgetExceeded
from ai_brain.rules.compiler import CompilerConfig, CompileRequest, compile_rule
from ai_brain.talkdown.service import LIBRARY, TalkdownRejected, TalkdownRequest

COLOURS: dict[str, tuple[str, ...]] = {
    "red": ("red", "maroon", "சிவப்பு", "sivappu"),
    "blue": ("blue", "navy", "நீல", "neelam"),
    "green": ("green", "பச்சை", "pachai"),
    "yellow": ("yellow", "மஞ்சள்", "manjal"),
    "white": ("white", "வெள்ளை", "vellai"),
    "black": ("black", "கருப்பு", "karuppu"),
    "grey": ("grey", "gray", "சாம்பல்"),
    "orange": ("orange", "ஆரஞ்சு"),
    "pink": ("pink", "இளஞ்சிவப்பு"),
    "brown": ("brown", "பழுப்பு"),
    "purple": ("purple", "violet", "ஊதா"),
}
UPPER = r"shirt|t-?shirt|top|kurta|kurti|saree|sari|jacket|hoodie|sweater|uniform|blouse|சட்டை|புடவை|சேலை"
LOWER = r"pant|pants|jeans|trousers|lungi|veshti|dhoti|skirt|shorts|லுங்கி|வேட்டி|பேண்ட்"
CARRY = {
    "bag": r"\bbag\b|backpack|handbag|பை",
    "sack": r"sack|மூட்டை",
    "box": r"\bbox\b|carton|பெட்டி",
    "helmet": r"helmet|ஹெல்மெட்",
}
VEHICLES = {
    "car": r"\bcar\b|கார்",
    "motorcycle": r"bike|motorcycle|scooter|two[- ]wheeler|பைக்",
    "truck": r"truck|lorry|லாரி",
    "auto": r"\bauto\b|ஆட்டோ",
    "van": r"\bvan\b|tempo",
}


class Appearance(BaseModel):
    upper_color: str | None = Field(default=None, max_length=20)
    lower_color: str | None = Field(default=None, max_length=20)
    carrying: str | None = Field(default=None, max_length=20)
    headwear: str | None = Field(default=None, max_length=20)
    vehicle_type: str | None = Field(default=None, max_length=20)
    vehicle_color: str | None = Field(default=None, max_length=20)

    def active(self) -> dict[str, str]:
        return {k: v.lower() for k, v in self.model_dump().items() if v}


class SearchRequest(BaseModel):
    tenant_id: str = Field(min_length=1, max_length=64)
    user_id: str = Field(min_length=1, max_length=64)
    query: str = Field(default="", max_length=300)
    site_id: str | None = Field(default=None, max_length=64)
    camera_ids: list[str] = Field(default_factory=list, max_length=64)
    from_: datetime | None = Field(default=None, alias="from")
    to: datetime | None = None
    appearance: Appearance | None = None
    rule_prefixes: list[str] = Field(default_factory=list, max_length=10)
    limit: int = Field(default=20, ge=1, le=50)

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _something(self) -> SearchRequest:
        if (
            not self.query.strip()
            and not (self.appearance and self.appearance.active())
            and not self.rule_prefixes
        ):
            raise ValueError("query, appearance or rule_prefixes is required")
        return self


def appearance_from_text(q: str) -> dict[str, str]:
    """'red shirt with a bag', 'நீல சட்டை', 'white car' -> appearance filters."""
    low = q.lower()
    out: dict[str, str] = {}

    def colour_before(noun_rx: str) -> str | None:
        for name, words in COLOURS.items():
            for w in words:
                if re.search(rf"{re.escape(w)}\w*\s*(?:colou?r(?:ed)?\s*)?(?:{noun_rx})", low):
                    return name
        return None

    if c := colour_before(UPPER):
        out["upper_color"] = c
    if c := colour_before(LOWER):
        out["lower_color"] = c
    for k, rx in CARRY.items():
        if re.search(rx, low):
            if k == "helmet":
                out["headwear"] = "helmet"
            else:
                out["carrying"] = k
    for k, rx in VEHICLES.items():
        if re.search(rx, low):
            out["vehicle_type"] = k
            if c := colour_before(rx):
                out["vehicle_color"] = c
    return out


def _matches(attrs: dict[str, Any], want: dict[str, str]) -> bool:
    raw = attrs.get("appearance")
    app: dict[str, Any] = raw if isinstance(raw, dict) else attrs
    for k, v in want.items():
        got = app.get(k)
        if isinstance(got, list):
            if v not in [str(x).lower() for x in got]:
                return False
        elif str(got or "").lower() != v:
            return False
    return True


async def _principal(
    request: Request, tenant_id: str, user_id: str | None, perm: str
) -> Principal | JSONResponse:
    svc = _svc(request)
    if not user_id:
        return problem(422, "user_id is required")
    p = await svc.store.get_principal(tenant_id, user_id)
    if p is None:
        return problem(403, "User is not a member of this tenant")
    if not can(p, perm):
        svc.metrics.guardrail_blocks.labels("api_permission").inc()
        return problem(403, "Forbidden", f"permission {perm} required")
    return replace(p, channel="web")


def install_backlog_routes(app: FastAPI) -> None:
    @app.post("/v1/rules/compile")
    async def rules_compile(request: Request, body: CompileRequest) -> Any:
        svc = _svc(request)
        p = await _principal(request, body.tenant_id, body.user_id, "rule:write")
        if isinstance(p, JSONResponse):
            return p
        if body.site_id and not p.site_allowed(body.site_id):
            return problem(403, "Forbidden", "site outside the user's scope")
        prompt = body.prompt
        transcript = None
        if body.audio_storage_key:
            q = AssistantQuery(
                tenant_id=body.tenant_id,
                user_id=body.user_id,
                audio_storage_key=body.audio_storage_key,
                audio_mime=body.audio_mime,
                audio_duration_s=body.audio_duration_s,
                locale=None if body.language == "auto" else body.language,
            )
            try:
                transcript, _ = await transcribe_voice_note(
                    svc, p.tenant_id, q, request.headers.get("x-request-id") or uuid.uuid4().hex
                )
            except _AudioError as exc:
                return problem(exc.status, exc.title, exc.detail)
            prompt = transcript
        if not prompt or len(prompt.strip()) < 5:
            return problem(422, "Invalid request", "prompt (5-1000 chars) or audio_storage_key is required")
        cameras = body.camera_ids
        if cameras:
            allowed = {c.id for c in await svc.store.list_cameras(p.tenant_id, p.site_ids)}
            if any(c not in allowed for c in cameras):
                return problem(403, "Forbidden", "camera outside the user's scope")
        spent_today = await svc.prompt_spend.spent(p.tenant_id) if svc.prompt_spend else 0
        s = svc.settings
        res = compile_rule(
            prompt,
            language=body.language,
            camera_count=max(1, len(cameras)),
            committed_daily_cost_paise=max(body.committed_daily_cost_paise, spent_today),
            cfg=CompilerConfig(
                vlm_call_paise=s.prompt_rule_vlm_call_paise,
                daily_cap_paise=s.prompt_rule_vlm_daily_cap_paise,
                shadow_hours=s.prompt_rule_shadow_hours,
            ),
            transcript=transcript,
        )
        svc.metrics.rule_compiles.labels("ok" if res.ok else (res.rejected_reason or "rejected")).inc()
        out = res.body()
        out["daily_cap_paise"] = s.prompt_rule_vlm_daily_cap_paise
        out["spent_today_paise"] = spent_today
        return JSONResponse(out, status_code=200 if res.ok else 422)

    @app.post("/v1/evidence/narrative")
    async def evidence_narrative(request: Request, body: NarrativeRequest) -> Any:
        svc = _svc(request)
        p = await _principal(request, body.tenant_id, body.user_id, "evidence:create")
        if isinstance(p, JSONResponse):
            return p
        out = await generate(svc.store, p, body, datetime.now(UTC))
        if out is None:
            return problem(404, "No events found", "none of the event_ids exist in the user's scope")
        return out

    @app.get("/v1/talkdown/library")
    async def talkdown_library() -> Any:
        return {"messages": [{"key": k, "text": v} for k, v in LIBRARY.items()]}

    @app.post("/v1/talkdown/audio")
    async def talkdown_audio(request: Request, body: TalkdownRequest) -> Any:
        svc = _svc(request)
        if body.user_id:
            p = await _principal(request, body.tenant_id, body.user_id, "emergency:trigger")
            if isinstance(p, JSONResponse):
                return p
        if svc.talkdown is None:
            return problem(503, "Talk-down unavailable")
        try:
            clip = await svc.talkdown.render(body, request.headers.get("x-request-id"))
        except TalkdownRejected as exc:
            svc.metrics.talkdown.labels(exc.code).inc()
            status = 503 if exc.code == "storage_unavailable" else 422
            return problem(status, "Talk-down rejected", f"{exc.code}: {exc.detail}")
        except BudgetExceeded:
            svc.metrics.talkdown.labels("budget").inc()
            return problem(429, "AI budget exceeded")
        except AllProvidersFailed:
            svc.metrics.talkdown.labels("tts_unavailable").inc()
            return problem(503, "TTS unavailable", "text-to-speech providers are unavailable")
        svc.metrics.talkdown.labels("cached" if clip.cached else "rendered").inc()
        return {
            "storage_bucket": clip.bucket,
            "storage_key": clip.storage_key,
            "mime": clip.mime,
            "duration_s": clip.duration_s,
            "sha256": clip.sha256,
            "languages": clip.languages,
            "text": clip.text,
            "cached": clip.cached,
            "cost_paise": clip.cost_paise,
        }

    @app.post("/v1/search")
    async def search(request: Request, body: SearchRequest) -> Any:
        svc = _svc(request)
        p = await _principal(request, body.tenant_id, body.user_id, "event:read")
        if isinstance(p, JSONResponse):
            return p
        if body.site_id and not p.site_allowed(body.site_id):
            return problem(403, "Forbidden", "site outside the user's scope")
        end = body.to or datetime.now(UTC)
        start = body.from_ or end - timedelta(days=7)
        if end <= start or end - start > timedelta(days=90):
            return problem(422, "Invalid range", "from < to and at most 90 days")
        site_ids = frozenset({body.site_id}) if body.site_id else p.site_ids
        want = appearance_from_text(body.query)
        if body.appearance:
            want.update(body.appearance.active())
        cands = await svc.store.search_events(
            p.tenant_id,
            EventQuery(
                start=start,
                end=end,
                site_ids=site_ids,
                camera_ids=frozenset(body.camera_ids) or None,
                rule_prefixes=tuple(body.rule_prefixes),
                limit=500,
            ),
        )
        if want:
            cands = [e for e in cands if _matches(e.attributes or {}, want)]
        if body.query.strip() and cands:
            ranked = await svc.retriever.rank(
                p.tenant_id, site_ids, start, end, body.query, cands, body.limit
            )
            if want:
                ranked = [e for e in ranked if _matches(e.attributes or {}, want)]
        else:
            ranked = sorted(cands, key=lambda e: e.started_at, reverse=True)[: body.limit]
        results = []
        for e in ranked[: body.limit]:
            en, ta, _ = RULES.get(e.rule_id, (e.rule_id, e.rule_id, ""))
            app_attr = (
                e.attributes.get("appearance") if isinstance(e.attributes.get("appearance"), dict) else None
            )
            results.append(
                {
                    "event_id": e.id,
                    "ref": e.ref,
                    "at": e.started_at.isoformat(),
                    "site_id": e.site_id,
                    "camera_id": e.camera_id,
                    "rule_id": e.rule_id,
                    "rule_name": {"en": en, "ta": ta},
                    "severity": e.severity,
                    "caption": e.caption,
                    "snapshot_key": e.snapshot_key,
                    "appearance": app_attr,
                }
            )
        return {
            "results": results,
            "citations": [r["event_id"] for r in results],
            "applied_filters": {"appearance": want, "from": start.isoformat(), "to": end.isoformat()},
        }
