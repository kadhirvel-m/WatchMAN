"""Composition root: builds providers, router, agent, consumers and the FastAPI application."""

from __future__ import annotations

import asyncio
import contextlib
import os
import socket
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx
from fastapi import FastAPI

from ai_brain import __version__
from ai_brain.agent.agent import Agent, AgentConfig
from ai_brain.agent.chat_service import ChatService, RateLimiter, VoiceConfig
from ai_brain.agent.clips import ClipBroker
from ai_brain.auth import Authenticator
from ai_brain.bus.bus import Bus, Envelope, InMemoryBus, NatsBus
from ai_brain.config import Settings
from ai_brain.contracts import ConfigChanged, ServiceHealth, iso, utcnow
from ai_brain.controls.gateway import ActionClient, GatewayActionClient, UnavailableActionClient
from ai_brain.controls.service import ControlService
from ai_brain.mcp_server import McpGateway, default_ctx_factory
from ai_brain.media.media import HttpMediaFetcher, MediaFetcher, Storage, SupabaseStorage
from ai_brain.observability import Metrics, configure_logging, configure_tracing, get_logger
from ai_brain.rag.captioner import Captioner
from ai_brain.rag.retrieval import HybridRetriever
from ai_brain.ratelimit import NatsKVCounter, SharedRateLimiter
from ai_brain.repo.features import FeatureStore, InMemoryFeatureStore
from ai_brain.repo.memory import InMemoryStore
from ai_brain.repo.models import Store
from ai_brain.router.budget import BudgetManager
from ai_brain.router.policy import PolicyStore, default_policy
from ai_brain.router.providers.anthropic import AnthropicProvider
from ai_brain.router.providers.bedrock import BedrockProvider
from ai_brain.router.providers.fake import FakeProvider, RulesProvider
from ai_brain.router.providers.gcp_auth import GoogleTokenSource
from ai_brain.router.providers.openai_compat import OpenAICompatProvider
from ai_brain.router.providers.sarvam import SarvamProvider
from ai_brain.router.providers.sigv4 import AwsCredentials
from ai_brain.router.providers.vertex_gemini import VertexGeminiProvider
from ai_brain.router.router import AIRouter
from ai_brain.router.types import Provider
from ai_brain.rules.budget import PromptRuleSpend
from ai_brain.scheduler.duty import DutyPromptScheduler
from ai_brain.scheduler.reports import ReportScheduler, ScheduleConfig
from ai_brain.talkdown.service import TalkdownService
from ai_brain.verify.service import VerifyService

log = get_logger(__name__)


def _secret(v: Any) -> str | None:
    return v.get_secret_value() if v is not None else None


def build_providers(s: Settings, client: httpx.AsyncClient | None = None) -> dict[str, Provider]:
    """Register every provider whose credentials are configured. Missing creds = provider absent."""
    p: dict[str, Provider] = {}
    if s.vertex_project:
        tokens = GoogleTokenSource(s.google_application_credentials)
        p["vertex-gemini"] = VertexGeminiProvider(s.vertex_project, s.vertex_region, tokens, client)
        p["anthropic-vertex"] = AnthropicProvider(
            transport="vertex",
            vertex_project=s.vertex_project,
            vertex_region=s.anthropic_vertex_region,
            tokens=tokens,
            client=client,
        )
    if s.anthropic_api_key:
        p["anthropic"] = AnthropicProvider(
            api_key=_secret(s.anthropic_api_key), base_url=s.anthropic_base_url, client=client
        )
    if s.openai_api_key:
        p["openai"] = OpenAICompatProvider(
            name="openai",
            flavor="openai",
            base_url=s.openai_base_url,
            api_key=_secret(s.openai_api_key),
            client=client,
        )
    if s.azure_openai_endpoint and s.azure_openai_api_key:
        p["azure-openai"] = OpenAICompatProvider(
            name="azure-openai",
            flavor="azure",
            base_url=s.azure_openai_endpoint,
            api_key=_secret(s.azure_openai_api_key),
            api_version=s.azure_openai_api_version,
            client=client,
        )
    if s.aws_access_key_id and s.aws_secret_access_key:
        creds = AwsCredentials(
            _secret(s.aws_access_key_id) or "",
            _secret(s.aws_secret_access_key) or "",
            _secret(s.aws_session_token),
        )
        p["bedrock"] = BedrockProvider(s.aws_region, creds, client)
    if s.selfhosted_base_url:
        p["selfhosted"] = OpenAICompatProvider(
            name="selfhosted",
            flavor="selfhosted",
            base_url=s.selfhosted_base_url,
            api_key=_secret(s.selfhosted_api_key),
            external=False,
            embed_dim=s.selfhosted_embed_dim,
            client=client,
        )
    if s.sarvam_api_key:
        p["sarvam"] = SarvamProvider(_secret(s.sarvam_api_key) or "", s.sarvam_base_url, client)
    if s.enable_fake_provider:
        p["fake"] = FakeProvider()
    p["rules"] = RulesProvider()  # deterministic last resort for the assistant (never external)
    return p


@dataclass
class Services:
    settings: Settings
    metrics: Metrics
    store: Store
    bus: Bus
    providers: dict[str, Provider]
    router: AIRouter
    policies: PolicyStore
    retriever: HybridRetriever
    clips: ClipBroker
    agent: Agent
    chat: ChatService
    verify: VerifyService
    captioner: Captioner
    scheduler: ReportScheduler
    auth: Authenticator
    mcp: McpGateway
    rate: RateLimiter
    storage: Storage | None = None
    features: FeatureStore = field(default_factory=InMemoryFeatureStore)
    actions: ActionClient = field(default_factory=UnavailableActionClient)
    controls: ControlService | None = None
    duty: DutyPromptScheduler | None = None
    talkdown: TalkdownService | None = None
    prompt_spend: PromptRuleSpend | None = None
    closers: list[Any] = field(default_factory=list)
    tasks: list[asyncio.Task[Any]] = field(default_factory=list)
    instance: str = field(default_factory=lambda: f"{socket.gethostname()}-{os.getpid()}")


def build_services(
    s: Settings,
    *,
    store: Store,
    bus: Bus,
    providers: dict[str, Provider],
    metrics: Metrics | None = None,
    media: MediaFetcher | None = None,
    storage: Storage | None = None,
    features: FeatureStore | None = None,
    actions: ActionClient | None = None,
) -> Services:
    metrics = metrics or Metrics()
    features = features or InMemoryFeatureStore()
    actions = actions or UnavailableActionClient()
    base = default_policy(
        providers.keys(),
        daily_budget_paise=s.tenant_daily_budget_paise,
        selfhosted_model=s.selfhosted_model,
        selfhosted_embed_model=s.selfhosted_embed_model,
        azure_deployment=s.azure_openai_deployment,
        bedrock_model=s.bedrock_model,
    )
    policies = PolicyStore(store, base)

    async def budget_warn(tenant_id: str, spent: int, limit: int) -> None:
        h = ServiceHealth(
            instance="budget",
            status="degraded",
            tenant_id=tenant_id,
            at=iso(utcnow()),
            checks={
                "ai_budget": {
                    "status": "degraded",
                    "detail": f"A02: tenant AI spend {spent} of {limit} paise ({round(100 * spent / max(limit, 1))}%)",
                }
            },
        )
        await bus.publish("wm.health.service.ai-brain", h.model_dump(exclude_none=True))
        metrics.budget_events.labels("warning").inc()

    budget = BudgetManager(store, s.default_timezone, s.budget_warn_ratio, on_warn=budget_warn)
    router = AIRouter(providers, policies, budget, store, metrics, usd_inr=s.usd_inr)
    retriever = HybridRetriever(router, store)
    clips = ClipBroker(bus, timeout_s=s.clip_wait_timeout_s, max_seconds=s.clip_max_seconds)
    agent = Agent(
        router,
        store,
        metrics,
        AgentConfig(
            max_steps=s.agent_max_steps,
            max_cost_paise=s.agent_max_cost_paise,
            timeout_s=s.agent_timeout_s,
            history_turns=s.history_turns,
        ),
        bus=bus,
        clips=clips,
        retriever=retriever,
    )
    rate = _rate_limiter(s, bus, metrics)
    chat = ChatService(
        store,
        agent,
        router,
        bus,
        metrics,
        rate,
        VoiceConfig(
            s.voice_max_seconds, s.voice_max_bytes, s.tts_reply_for_voice, s.storage_bucket_assistant
        ),
        media=media,
        storage=storage,
        history_turns=s.history_turns,
    )
    clips.on_late = chat.deliver_late_clip
    prompt_spend = PromptRuleSpend(features, s.prompt_rule_vlm_daily_cap_paise, s.default_timezone)
    verify = VerifyService(
        router,
        metrics,
        max_frames=s.verify_max_frames,
        max_frame_bytes=s.verify_max_frame_bytes,
        default_budget_ms=s.verify_latency_budget_ms,
        prompt_budget=prompt_spend,
    )
    controls = ControlService(store, features, actions, bus, metrics) if s.controls_enabled else None
    duty = DutyPromptScheduler(features, bus, actions, metrics)
    if controls is not None:
        controls.duty_handler = duty.handle_button
        chat.controls = controls
    captioner = Captioner(store, router, retriever, metrics, s.default_timezone)
    scheduler = ReportScheduler(
        store,
        bus,
        metrics,
        ScheduleConfig(s.daily_summary_hhmm, s.weekly_report_hhmm, s.weekly_report_weekday),
        storage=storage,
        bucket=s.storage_bucket_assistant,
        charts=s.report_charts,
    )
    auth = Authenticator(
        store,
        _secret(s.internal_api_token),
        _secret(s.admin_api_token),
        _secret(s.jwt_secret),
        s.jwt_audience,
        _secret(s.api_key_pepper),
    )
    mcp = McpGateway(
        auth,
        default_ctx_factory(store, bus=bus, clips=clips, retriever=retriever, metrics=metrics),
        RateLimiter(30, 2000),
    )
    return Services(
        s,
        metrics,
        store,
        bus,
        providers,
        router,
        policies,
        retriever,
        clips,
        agent,
        chat,
        verify,
        captioner,
        scheduler,
        auth,
        mcp,
        rate,
        storage=storage,
        features=features,
        actions=actions,
        controls=controls,
        duty=duty,
        talkdown=TalkdownService(router, storage, s.storage_bucket_assistant),
        prompt_spend=prompt_spend,
    )


def _rate_limiter(s: Settings, bus: Bus, metrics: Metrics) -> RateLimiter:
    """Per-user limiter: shared across replicas via JetStream KV when configured (local fallback)."""
    if s.rate_limit_backend == "nats":
        js = getattr(bus, "jetstream", None)
        if js is not None:
            return SharedRateLimiter(
                s.user_rate_per_min,
                s.user_rate_per_day,
                store=NatsKVCounter(js, s.rate_limit_kv_bucket, auto_create=s.nats_auto_create),
                on_fallback=lambda reason: metrics.rate_limit_fallbacks.labels(reason).inc(),
            )
        log.warning("rate_limit_backend_nats_without_nats_using_local")
    return RateLimiter(s.user_rate_per_min, s.user_rate_per_day)


PLATFORM_TENANT_ID = "00000000-0000-0000-0000-000000000000"


async def start_consumers(svc: Services) -> None:
    bus = svc.bus

    async def on_config(env: Envelope) -> None:
        try:
            cc = ConfigChanged.model_validate(env.data)
        except Exception:
            return
        platform = (
            env.subject.endswith(".global")
            or env.data.get("scope") == "platform"
            or cc.tenant_id == PLATFORM_TENANT_ID
        )
        if platform:
            # v1.2.1: platform-wide change (model rollout / global AI provider config) on
            # wm.cmd.config.changed.global with the nil tenant id: reload every tenant's policy,
            # never treat the nil UUID as a tenant.
            if cc.kind in ("ai_policy", "models", "subscription"):
                svc.policies.invalidate(None)
                log.info("ai_policy_reloaded_platform", kind=cc.kind)
            return
        if cc.kind in ("ai_policy", "subscription"):
            svc.policies.invalidate(cc.tenant_id)
            log.info("ai_policy_reloaded", tenant_id=cc.tenant_id)

    # R1: durables are created by infra/nats bootstrap (names must match infra/nats/consumers).
    await bus.subscribe("wm.event.detected.>", "ai-brain-events", svc.captioner.handle)
    await bus.subscribe("wm.chat.inbound.>", "ai-brain-chat-inbound", svc.chat.handle)
    # Per-replica fan-out via an ephemeral ordered consumer on WM_CTRL.
    await bus.subscribe("wm.cmd.config.changed.*", "ai-brain-config", on_config, ephemeral=True)
    await svc.clips.start()


async def _health_publisher(svc: Services, interval_s: float = 30.0) -> None:
    while True:
        try:
            ready, checks = await readiness(svc)
            h = ServiceHealth(
                instance=svc.instance,
                version=__version__,
                status="ok" if ready else "degraded",
                checks=checks,
                at=iso(utcnow()),
            )
            await svc.bus.publish("wm.health.service.ai-brain", h.model_dump(exclude_none=True))
        except Exception as exc:
            log.debug("health_publish_failed", error=type(exc).__name__)
        await asyncio.sleep(interval_s)


async def readiness(svc: Services) -> tuple[bool, dict[str, Any]]:
    """Checks shaped as health.service ``checks``: {name: {status, detail?}}."""
    checks: dict[str, Any] = {}
    try:
        await asyncio.wait_for(svc.store.ping(), timeout=3)
        checks["db"] = {"status": "ok"}
    except Exception as exc:
        checks["db"] = {"status": "down", "detail": type(exc).__name__}
    checks["bus"] = {"status": "ok" if svc.bus.connected else "down"}
    healthy = [
        p["provider"] for p in svc.router.provider_health() if p["healthy"] and p["provider"] != "rules"
    ]
    checks["ai_providers"] = {
        "status": "ok" if healthy else "degraded",
        "detail": ("healthy: " + ", ".join(healthy)) if healthy else "only deterministic fallback available",
    }
    ready = checks["db"]["status"] == "ok" and checks["bus"]["status"] == "ok"
    return ready, checks


def create_app(settings: Settings | None = None, services: Services | None = None) -> FastAPI:
    from ai_brain.api.routes import install_routes
    from ai_brain.config import get_settings

    s = settings or (services.settings if services else get_settings())
    configure_logging(s.log_level)

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        svc = services
        if svc is None:
            svc = await _production_services(s)
        app.state.svc = svc
        configure_tracing(s.otel_exporter_otlp_endpoint)
        await start_consumers(svc)
        if s.scheduler_enabled:
            svc.tasks.append(asyncio.create_task(svc.scheduler.run(), name="report-scheduler"))
            if s.duty_scheduler_enabled and svc.duty is not None:
                svc.tasks.append(asyncio.create_task(svc.duty.run(), name="duty-scheduler"))
        svc.tasks.append(asyncio.create_task(_health_publisher(svc), name="health-publisher"))
        log.info("ai_brain_started", providers=sorted(svc.providers), env=s.env)
        async with svc.mcp.run():
            try:
                yield
            finally:
                svc.scheduler.stop()
                if svc.duty is not None:
                    svc.duty.stop()
                for t in svc.tasks:
                    t.cancel()
                await asyncio.gather(*svc.tasks, return_exceptions=True)
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(svc.bus.close(), timeout=s.shutdown_grace_s)
                for p in svc.providers.values():
                    with contextlib.suppress(Exception):
                        await p.aclose()
                for c in svc.closers:
                    with contextlib.suppress(Exception):
                        await c()
                log.info("ai_brain_stopped")

    app = FastAPI(
        title="WatchMAN ai-brain", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None
    )
    if services is not None:
        app.state.svc = services
    install_routes(app)
    return app


async def _production_services(s: Settings) -> Services:
    metrics = Metrics()
    closers: list[Any] = []
    store: Store
    features: FeatureStore
    if s.database_url is not None:
        from ai_brain.repo.features import PgFeatureStore
        from ai_brain.repo.postgres import PgStore

        pg = await PgStore.connect(s.database_url.get_secret_value(), s.db_pool_min, s.db_pool_max)
        closers.append(pg.close)
        store = pg
        features = PgFeatureStore(pg._pool)
    else:
        log.warning("no_database_configured_using_memory_store")
        store = InMemoryStore()
        features = InMemoryFeatureStore()
    bus: Bus
    if s.nats_url:
        nb = NatsBus(s.nats_url, metrics, auto_create=s.nats_auto_create)
        await nb.connect()
        bus = nb
    else:
        log.warning("no_nats_configured_using_memory_bus")
        bus = InMemoryBus(metrics)
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(30.0, connect=5.0),
        follow_redirects=False,
        limits=httpx.Limits(max_connections=100, max_keepalive_connections=20),
    )
    closers.append(client.aclose)
    providers = build_providers(s, client)
    # R4: GET <gateway>/internal/v1/whatsapp/media/{media_id}, Bearer WM_MEDIA_FETCH_TOKEN + X-WM-Tenant-Id
    media: MediaFetcher | None = HttpMediaFetcher(s.media_url_template, _secret(s.media_fetch_token))
    if s.media_fetch_token is None:
        log.warning("media_fetch_token_missing_voice_notes_will_fail_auth")
    storage = (
        SupabaseStorage(s.supabase_url, _secret(s.supabase_service_role_key) or "")
        if s.supabase_url and s.supabase_service_role_key
        else None
    )
    actions = GatewayActionClient(
        s.gateway_url,
        _secret(s.gateway_action_token) or _secret(s.internal_api_token),
        client,
        s.gateway_action_timeout_s,
    )
    svc = build_services(
        s,
        store=store,
        bus=bus,
        providers=providers,
        metrics=metrics,
        media=media,
        storage=storage,
        features=features,
        actions=actions,
    )
    svc.closers.extend(closers)
    return svc


def now_utc() -> datetime:
    return datetime.now(UTC)
