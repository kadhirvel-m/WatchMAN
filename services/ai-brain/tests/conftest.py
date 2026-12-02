from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from ai_brain.app import Services, build_services
from ai_brain.bus.bus import Envelope, InMemoryBus
from ai_brain.config import Settings
from ai_brain.evals import fixtures as fx
from ai_brain.evals.run import event_to_payload
from ai_brain.media.media import MemoryMediaFetcher, MemoryStorage
from ai_brain.observability import Metrics, configure_logging
from ai_brain.repo.memory import InMemoryStore
from ai_brain.router.providers.fake import FakeProvider, RulesProvider

configure_logging("ERROR")

INTERNAL = "internal-token-0123456789"
ADMIN = "admin-token-0123456789abc"
JWT_SECRET = "jwt-secret-0123456789abcdef"
PEPPER = "pepper-0123456789abcdef"


@pytest.fixture
def now() -> datetime:
    return fx.NOW.astimezone(UTC)


@pytest.fixture
def settings() -> Settings:
    return Settings(
        env="test",
        enable_fake_provider=True,
        scheduler_enabled=False,
        internal_api_token=INTERNAL,
        admin_api_token=ADMIN,
        jwt_secret=JWT_SECRET,
        api_key_pepper=PEPPER,
        clip_wait_timeout_s=2,
    )


@pytest.fixture
def store() -> InMemoryStore:
    return fx.build_store()


@pytest.fixture
def bus() -> InMemoryBus:
    return InMemoryBus()


@pytest.fixture
def fake() -> FakeProvider:
    return FakeProvider()


@pytest.fixture
def media() -> MemoryMediaFetcher:
    return MemoryMediaFetcher()


@pytest.fixture
def storage() -> MemoryStorage:
    return MemoryStorage()


@pytest.fixture
async def svc(
    settings: Settings,
    store: InMemoryStore,
    bus: InMemoryBus,
    fake: FakeProvider,
    media: MemoryMediaFetcher,
    storage: MemoryStorage,
) -> Services:
    s = build_services(
        settings,
        store=store,
        bus=bus,
        providers={"fake": fake, "rules": RulesProvider()},
        metrics=Metrics(),
        media=media,
        storage=storage,
    )
    await s.clips.start()
    return s


@pytest.fixture
async def stream_gateway(bus: InMemoryBus) -> dict[str, Any]:
    """Fake stream-gateway answering clip requests; behaviour switchable per test."""
    state: dict[str, Any] = {"status": "ok", "respond": True, "requests": []}

    async def handler(env: Envelope) -> None:
        d = env.data
        state["requests"].append(d)
        if not state["respond"]:
            return
        await bus.publish(
            f"wm.cmd.clip.ready.{d['tenant_id']}",
            {
                "schema_version": 1,
                "request_id": d["request_id"],
                "tenant_id": d["tenant_id"],
                "camera_id": d["camera_id"],
                "status": state["status"],
                "storage_key": None
                if state["status"] == "failed"
                else f"{d['tenant_id']}/clips/{d['request_id']}.mp4",
                "duration_s": 30.0,
                "sha256": "a" * 64,
            },
        )

    await bus.subscribe("wm.cmd.clip.request.*.*", "fake-sg", handler)
    return state


@pytest.fixture
async def captioned(svc: Services, store: InMemoryStore, bus: InMemoryBus) -> None:
    await bus.subscribe("wm.event.detected.*", "ai-brain-caption", svc.captioner.handle)
    for e in list(store.events):
        await bus.publish(f"wm.event.detected.{e.tenant_id}", event_to_payload(e), msg_id=e.id)
