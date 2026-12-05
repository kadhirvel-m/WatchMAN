"""HTTP API (contracts §3): verify, assistant query, provider admin, health, metrics, MCP mount."""

from __future__ import annotations

import re
import time
import uuid
from dataclasses import replace
from typing import Any, Literal

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel, Field, model_validator
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.routing import Match, Route

from ai_brain.app import Services, readiness
from ai_brain.media.media import MediaTooLarge, MediaUnavailable, estimate_duration_s
from ai_brain.observability import get_logger
from ai_brain.repo.models import Principal
from ai_brain.router.types import AllProvidersFailed, BudgetExceeded, Capability, Task
from ai_brain.verify.service import VerifyRequest, VerifyResponse

log = get_logger("ai_brain.api")

MAX_BODY_VERIFY = 20 * 1024 * 1024
MAX_BODY_DEFAULT = 256 * 1024


def _svc(request: Request) -> Services:
    svc: Services = request.app.state.svc
    return svc


def problem(status: int, title: str, detail: str | None = None) -> JSONResponse:
    body: dict[str, Any] = {"type": "about:blank", "title": title, "status": status}
    if detail:
        body["detail"] = detail
    return JSONResponse(body, status_code=status, media_type="application/problem+json")


class BodyLimit(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        limit = MAX_BODY_VERIFY if request.url.path == "/v1/verify" else MAX_BODY_DEFAULT
        cl = request.headers.get("content-length")
        if cl is not None and (not cl.isdigit() or int(cl) > limit):
            return problem(413, "Payload too large")
        return await call_next(request)


# R5: every /v1/* endpoint requires the internal service bearer; the provider-admin endpoints also
# accept the (separate) admin token. /mcp keeps its own auth (JWT / API key / support token).
ADMIN_PATHS = ("/v1/providers", "/v1/usage/")


class InternalAuth(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        path = request.url.path
        if path.startswith("/v1/"):
            svc = _svc(request)
            auth = request.headers.get("authorization")
            ok = svc.auth.is_internal(auth) or (path.startswith(ADMIN_PATHS) and svc.auth.is_admin(auth))
            if not ok:
                resp = problem(401, "Unauthorized", "internal bearer token required")
                resp.headers["WWW-Authenticate"] = "Bearer"
                return resp
        return await call_next(request)


def _route_template(request: Request) -> str:
    """Route template (never the raw path: ids would explode label cardinality)."""
    route = request.scope.get("route")
    if getattr(route, "path", None):
        return str(route.path)  # type: ignore[union-attr]
    for r in request.app.router.routes:  # rejected before routing (401/413): resolve here
        match, _ = r.matches(request.scope)
        if match is Match.FULL:
            return str(getattr(r, "path", "unmatched"))
    return "unmatched"


class HttpMetrics(BaseHTTPMiddleware):
    """R8: wm_ai_brain_http_requests_total{route,method,status} + duration (route = template)."""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        t0 = time.perf_counter()
        status = 500
        try:
            resp = await call_next(request)
            status = resp.status_code
            return resp
        finally:
            tmpl = _route_template(request)
            m = _svc(request).metrics
            m.http_requests.labels(tmpl, request.method, str(status)).inc()
            m.http_latency.labels(tmpl, request.method).observe(time.perf_counter() - t0)


AUDIO_MIMES = frozenset(
    {
        "audio/ogg",
        "audio/opus",
        "audio/mpeg",
        "audio/mp3",
        "audio/mp4",
        "audio/m4a",
        "audio/x-m4a",
        "audio/aac",
        "audio/amr",
        "audio/wav",
        "audio/x-wav",
        "audio/wave",
        "audio/webm",
        "audio/3gpp",
    }
)
_KEY_RE = re.compile(r"^[0-9a-fA-F-]{36}/[A-Za-z0-9._/-]{1,400}$")


class AssistantQuery(BaseModel):
    """Contract §3: text, or a voice note the gateway stored in the ``assistant`` bucket."""

    tenant_id: str | None = None
    user_id: str | None = None
    text: str | None = Field(default=None, min_length=1, max_length=2000)
    locale: Literal["en", "ta"] | None = None
    channel: Literal["web", "mobile"] = "web"
    conversation_id: str | None = Field(default=None, max_length=64)
    site_id: str | None = Field(default=None, max_length=64)
    audio_storage_key: str | None = Field(default=None, max_length=512)
    audio_mime: str | None = Field(default=None, max_length=100)
    audio_duration_s: float | None = Field(default=None, ge=0, le=3600)

    @model_validator(mode="after")
    def _text_or_audio(self) -> AssistantQuery:
        if not self.text and not self.audio_storage_key:
            raise ValueError("text or audio_storage_key is required")
        if self.audio_storage_key is not None:
            k = self.audio_storage_key
            if not _KEY_RE.fullmatch(k) or ".." in k or "//" in k:
                raise ValueError("audio_storage_key must be <tenant_id>/<path>")
        if self.audio_mime is not None:
            self.audio_mime = self.audio_mime.split(";")[0].strip().lower()
            if self.audio_mime not in AUDIO_MIMES:
                raise ValueError("unsupported audio_mime")
        return self


class _AudioError(Exception):
    def __init__(self, status: int, title: str, detail: str) -> None:
        super().__init__(detail)
        self.status, self.title, self.detail = status, title, detail


async def transcribe_voice_note(
    svc: Services, tenant_id: str, body: AssistantQuery, request_id: str
) -> tuple[str, float]:
    """Downloads the stored voice note (tenant-prefixed key, byte cap) and runs STT through the router."""
    key = body.audio_storage_key or ""
    if not key.lower().startswith(tenant_id.lower() + "/"):
        # tenant isolation: never read another tenant's object, even with the service role
        raise _AudioError(403, "Forbidden", "audio_storage_key belongs to another tenant")
    if svc.storage is None:
        raise _AudioError(503, "Storage unavailable", "voice notes need storage to be configured")
    max_s = svc.settings.voice_max_seconds
    if body.audio_duration_s is not None and body.audio_duration_s > max_s:
        svc.metrics.guardrail_blocks.labels("voice_too_long").inc()
        raise _AudioError(413, "Voice note too long", f"voice notes are limited to {int(max_s)} s")
    try:
        data, stored_mime = await svc.storage.download(
            svc.settings.storage_bucket_assistant, key, svc.settings.voice_max_bytes
        )
    except MediaTooLarge as exc:
        svc.metrics.guardrail_blocks.labels("voice_too_long").inc()
        raise _AudioError(413, "Voice note too large", "voice note exceeds the size limit") from exc
    except MediaUnavailable as exc:
        raise _AudioError(404, "Voice note not found", "audio_storage_key could not be read") from exc
    mime = body.audio_mime or stored_mime
    if mime not in AUDIO_MIMES:
        mime = "audio/ogg" if data.startswith(b"OggS") else mime
    duration = estimate_duration_s(data, mime, body.audio_duration_s)
    if duration > max_s:
        svc.metrics.guardrail_blocks.labels("voice_too_long").inc()
        raise _AudioError(413, "Voice note too long", f"voice notes are limited to {int(max_s)} s")
    if duration < 0.3 or len(data) < 200:
        raise _AudioError(422, "Voice note unclear", "the voice note is empty or too short")
    language = body.locale  # hint only; Sarvam auto-detects Tamil/English when None
    try:
        stt = await svc.router.stt(tenant_id, data, mime, language, duration, request_id=request_id)
    except BudgetExceeded as exc:
        raise _AudioError(429, "AI budget exceeded", "the tenant's daily AI budget is exhausted") from exc
    except AllProvidersFailed as exc:
        raise _AudioError(
            503, "Transcription unavailable", "speech-to-text providers are unavailable"
        ) from exc
    text = stt.text.strip()
    if len(text) < 2:
        raise _AudioError(422, "Voice note unclear", "no speech recognised in the voice note")
    return text[:2000], duration


class ProviderTest(BaseModel):
    provider: str = Field(max_length=40)
    capability: Capability = Capability.CHAT
    model: str | None = Field(default=None, max_length=120)


class SwitchDefault(BaseModel):
    task: Task
    provider: str = Field(max_length=40)
    model: str = Field(min_length=1, max_length=120)
    tenant_id: str | None = None
    timeout_s: float | None = Field(default=None, gt=0, le=120)


def install_routes(app: FastAPI) -> None:
    app.add_middleware(BodyLimit)
    app.add_middleware(InternalAuth)
    app.add_middleware(HttpMetrics)  # outermost: counts 401/413 too

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        locs = [".".join(str(x) for x in e.get("loc", ())) for e in exc.errors()][:8]
        return problem(422, "Invalid request", f"invalid fields: {', '.join(locs)}")

    @app.exception_handler(HTTPException)
    async def _http(_: Request, exc: HTTPException) -> JSONResponse:
        return problem(exc.status_code, str(exc.detail))

    from ai_brain.api.backlog_routes import install_backlog_routes

    install_backlog_routes(app)

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz")
    async def readyz(request: Request) -> JSONResponse:
        ready, checks = await readiness(_svc(request))
        return JSONResponse({"ready": ready, "checks": checks}, status_code=200 if ready else 503)

    @app.get("/metrics")
    async def metrics(request: Request) -> Response:
        return Response(generate_latest(_svc(request).metrics.registry), media_type=CONTENT_TYPE_LATEST)

    @app.post("/v1/verify", response_model=VerifyResponse)
    async def verify(
        request: Request, body: VerifyRequest, authorization: str | None = Header(default=None)
    ) -> Any:
        svc = _svc(request)
        if not svc.auth.is_internal(authorization):
            return problem(401, "Unauthorized")
        try:
            return await svc.verify.verify(body, request_id=request.headers.get("x-request-id"))
        except ValueError as exc:
            # Exception text stays server-side; the client gets a fixed description of the limits.
            log.info("verify_invalid_frames", error=type(exc).__name__, reason=str(exc)[:200])
            s = svc.settings
            return problem(
                422,
                "Invalid frames",
                f"frames must be base64 JPEGs: at most {s.verify_max_frames} frames "
                f"of {s.verify_max_frame_bytes} bytes each",
            )

    @app.post("/v1/assistant/query")
    async def assistant_query(
        request: Request,
        body: AssistantQuery,
        authorization: str | None = Header(default=None),
    ) -> Any:
        svc = _svc(request)
        principal: Principal | None
        if not svc.auth.is_internal(authorization):  # defence in depth (InternalAuth runs first)
            return problem(401, "Unauthorized")
        # R5/R7: the gateway (POST /assistant/query) authenticated the end user; tenant/user come from
        # its verified session. Membership and permissions are re-loaded from the database here.
        if not body.tenant_id or not body.user_id:
            return problem(422, "tenant_id and user_id are required for service calls")
        principal = await svc.store.get_principal(body.tenant_id, body.user_id)
        if principal is None:
            return problem(403, "User is not a member of this tenant")
        principal = replace(principal, channel=body.channel)
        if not await svc.rate.allow_async(f"{principal.tenant_id}:{principal.user_id}"):
            return problem(429, "Too many requests")
        rid = request.headers.get("x-request-id") or uuid.uuid4().hex
        transcript: str | None = None
        if body.audio_storage_key:
            try:
                transcript, _ = await transcribe_voice_note(svc, principal.tenant_id, body, rid)
            except _AudioError as exc:
                return problem(exc.status, exc.title, exc.detail)
        question = transcript or body.text or ""
        conv = await svc.store.get_or_create_conversation(
            principal.tenant_id, principal.user_id, None, body.channel, body.locale or principal.locale
        )
        history = await svc.store.recent_chat_turns(principal.tenant_id, conv, svc.settings.history_turns * 2)
        ans = await svc.agent.answer(
            principal, question, history=history, language_hint=body.locale, request_id=rid
        )
        await svc.store.append_chat_message(
            principal.tenant_id, conv, "user", question[:2000], locale=ans.locale
        )
        await svc.store.append_chat_message(
            principal.tenant_id,
            conv,
            "assistant",
            ans.text,
            cited_event_ids=[c.event_id for c in ans.citations],
            locale=ans.locale,
            input_tokens=ans.input_tokens,
            output_tokens=ans.output_tokens,
            parts=ans.parts,
        )
        return {
            "answer": ans.text,
            "parts": ans.parts,
            "locale": ans.locale,
            "language": ans.language,
            "citations": [{"event_id": c.event_id, "ref": c.ref, "at": c.at_local} for c in ans.citations],
            "refused": ans.refused,
            "cost_paise": ans.cost_paise,
            "conversation_id": conv,
            "transcript": transcript,
        }

    def _admin(request: Request, authorization: str | None) -> Services:
        svc = _svc(request)
        if not svc.auth.is_admin(authorization):
            raise HTTPException(401, "Unauthorized")
        return svc

    @app.get("/v1/providers")
    async def providers(
        request: Request, authorization: str | None = Header(default=None), tenant_id: str | None = None
    ) -> Any:
        svc = _admin(request, authorization)
        pol = await svc.policies.get(tenant_id)
        return {
            "providers": svc.router.provider_health(),
            "policy": {t.value: [f"{e.provider}:{e.model}" for e in tp.chain] for t, tp in pol.tasks.items()},
            "daily_budget_paise": pol.daily_budget_paise,
        }

    @app.post("/v1/providers/test")
    async def provider_test(
        request: Request, body: ProviderTest, authorization: str | None = Header(default=None)
    ) -> Any:
        # The gateway proxies POST /admin/ai-providers/{provider}/test for WatchMAN staff (RBAC,
        # audit) with the internal bearer; the separate admin token keeps working for ops tooling.
        # A test is read-only (it changes no policy), so the internal token is sufficient here.
        svc = _svc(request)
        if not (svc.auth.is_internal(authorization) or svc.auth.is_admin(authorization)):
            raise HTTPException(401, "Unauthorized")
        return await svc.router.test_provider(body.provider, body.capability, body.model)

    @app.post("/v1/providers/default")
    async def provider_default(
        request: Request, body: SwitchDefault, authorization: str | None = Header(default=None)
    ) -> Any:
        svc = _admin(request, authorization)
        if body.provider not in svc.providers:
            return problem(422, "Unknown or unconfigured provider")
        pol = await svc.policies.set_default(
            body.task, body.provider, body.model, body.tenant_id, body.timeout_s
        )
        return {
            "task": body.task.value,
            "tenant_id": body.tenant_id,
            "chain": [f"{e.provider}:{e.model}" for e in pol.for_task(body.task).chain],
        }

    @app.get("/v1/usage/{tenant_id}")
    async def usage(
        request: Request, tenant_id: str, authorization: str | None = Header(default=None)
    ) -> Any:
        svc = _admin(request, authorization)
        pol = await svc.policies.get(tenant_id)
        spent = await svc.router.budget.spent(tenant_id)
        return {
            "tenant_id": tenant_id,
            "spent_today_paise": spent,
            "daily_budget_paise": pol.daily_budget_paise,
        }

    app.router.routes.append(Route("/mcp", endpoint=_McpMount(app), methods=["GET", "POST", "DELETE"]))


class _McpMount:
    """Resolves the MCP ASGI app lazily (services are created in the lifespan)."""

    def __init__(self, app: FastAPI) -> None:
        self._app = app
        self._asgi: Any = None

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if self._asgi is None:
            self._asgi = self._app.state.svc.mcp.asgi()
        if scope.get("type") == "http":
            scope = dict(scope)
            scope["path"] = "/mcp"
            scope["root_path"] = ""
            scope["raw_path"] = b"/mcp"
        await self._asgi(scope, receive, send)
