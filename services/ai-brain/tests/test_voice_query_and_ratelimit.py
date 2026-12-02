"""/v1/assistant/query voice notes (audio_storage_key -> storage -> STT) and the shared rate limiter."""

from __future__ import annotations

import asyncio
import os
import shutil
import socket
import subprocess
import time
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from ai_brain.agent.chat_service import RateLimiter
from ai_brain.app import Services, build_services, create_app
from ai_brain.bus.bus import InMemoryBus
from ai_brain.config import Settings
from ai_brain.evals import fixtures as fx
from ai_brain.media.media import MediaTooLarge, MediaUnavailable, MemoryStorage, SupabaseStorage
from ai_brain.observability import Metrics
from ai_brain.ratelimit import CounterContention, NatsKVCounter, SharedRateLimiter
from ai_brain.repo.memory import InMemoryStore
from ai_brain.router.providers.fake import FakeProvider, RulesProvider
from ai_brain.router.types import ErrorKind, ProviderError
from tests.conftest import INTERNAL

AUTH = {"authorization": f"Bearer {INTERNAL}"}
VOICE = b"TEXT:show open alerts" + b" " * 4000


@pytest.fixture
def voice_env(
    settings: Settings,
) -> Iterator[tuple[TestClient, Services, InMemoryStore, MemoryStorage, FakeProvider]]:
    store = fx.build_store()
    storage = MemoryStorage()
    fake = FakeProvider()
    svc = build_services(
        settings,
        store=store,
        bus=InMemoryBus(),
        providers={"fake": fake, "rules": RulesProvider()},
        metrics=Metrics(),
        storage=storage,
    )
    with TestClient(create_app(settings, svc)) as client:
        yield client, svc, store, storage, fake


def _q(store: InMemoryStore, **kw: Any) -> dict[str, Any]:
    return {"tenant_id": fx.TENANT_A, "user_id": fx.owner_a(store).user_id, "locale": "en", **kw}


def test_voice_note_is_downloaded_transcribed_and_answered(voice_env: Any) -> None:
    client, _, store, storage, _ = voice_env
    key = f"{fx.TENANT_A}/assistant/uploads/v1.ogg"
    storage.objects[f"assistant/{key}"] = (VOICE, "audio/ogg")
    r = client.post(
        "/v1/assistant/query",
        headers=AUTH,
        json=_q(store, audio_storage_key=key, audio_mime="audio/ogg; codecs=opus", audio_duration_s=4.5),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["transcript"] == "show open alerts"
    assert "alert" in body["answer"].lower()
    assert body["conversation_id"]


def test_voice_note_rejects_other_tenants_key_and_bad_input(voice_env: Any) -> None:
    client, _, store, storage, _ = voice_env
    foreign = f"{fx.TENANT_C}/assistant/uploads/x.ogg"
    storage.objects[f"assistant/{foreign}"] = (VOICE, "audio/ogg")
    r = client.post("/v1/assistant/query", headers=AUTH, json=_q(store, audio_storage_key=foreign))
    assert r.status_code == 403
    for bad in (
        {"audio_storage_key": f"{fx.TENANT_A}/../{fx.TENANT_C}/x.ogg"},
        {"audio_storage_key": "/etc/passwd"},
        {"audio_storage_key": f"{fx.TENANT_A}/a.ogg", "audio_mime": "application/x-sh"},
        {},  # neither text nor audio
    ):
        assert client.post("/v1/assistant/query", headers=AUTH, json=_q(store, **bad)).status_code == 422, bad
    r = client.post(
        "/v1/assistant/query", headers=AUTH, json=_q(store, audio_storage_key=f"{fx.TENANT_A}/missing.ogg")
    )
    assert r.status_code == 404


def test_A10_voice_note_limits(voice_env: Any) -> None:
    client, svc, store, storage, _ = voice_env
    key = f"{fx.TENANT_A}/assistant/uploads/long.ogg"
    storage.objects[f"assistant/{key}"] = (VOICE, "audio/ogg")
    r = client.post(
        "/v1/assistant/query", headers=AUTH, json=_q(store, audio_storage_key=key, audio_duration_s=121)
    )
    assert r.status_code == 413
    big = f"{fx.TENANT_A}/assistant/uploads/big.ogg"
    storage.objects[f"assistant/{big}"] = (b"\x00" * (svc.settings.voice_max_bytes + 1), "audio/ogg")
    assert (
        client.post("/v1/assistant/query", headers=AUTH, json=_q(store, audio_storage_key=big)).status_code
        == 413
    )
    tiny = f"{fx.TENANT_A}/assistant/uploads/tiny.ogg"
    storage.objects[f"assistant/{tiny}"] = (b"OggS", "audio/ogg")
    assert (
        client.post("/v1/assistant/query", headers=AUTH, json=_q(store, audio_storage_key=tiny)).status_code
        == 422
    )
    silent = f"{fx.TENANT_A}/assistant/uploads/silent.ogg"
    storage.objects[f"assistant/{silent}"] = (b"\x01" * 4000, "audio/ogg")
    assert (
        client.post("/v1/assistant/query", headers=AUTH, json=_q(store, audio_storage_key=silent)).status_code
        == 422
    )


def test_voice_note_stt_outage_is_503(voice_env: Any) -> None:
    client, _, store, storage, fake = voice_env
    key = f"{fx.TENANT_A}/assistant/uploads/v2.ogg"
    storage.objects[f"assistant/{key}"] = (VOICE, "audio/ogg")
    fake.fail_with = ProviderError("fake", ErrorKind.AUTH, "down")
    r = client.post("/v1/assistant/query", headers=AUTH, json=_q(store, audio_storage_key=key))
    assert r.status_code == 503


def test_voice_note_without_storage_is_503(settings: Settings) -> None:
    store = fx.build_store()
    svc = build_services(
        settings, store=store, bus=InMemoryBus(), providers={"fake": FakeProvider(), "rules": RulesProvider()}
    )
    with TestClient(create_app(settings, svc)) as client:
        r = client.post(
            "/v1/assistant/query", headers=AUTH, json=_q(store, audio_storage_key=f"{fx.TENANT_A}/a/b.ogg")
        )
        assert r.status_code == 503


@respx.mock
async def test_supabase_storage_download_streams_with_cap() -> None:
    base = "https://sb.example"
    route = respx.get(f"{base}/storage/v1/object/authenticated/assistant/t/a%20b.ogg").mock(
        return_value=httpx.Response(200, content=b"OggS" + b"x" * 100, headers={"content-type": "audio/ogg"})
    )
    st = SupabaseStorage(base, "svc-key")
    data, mime = await st.download("assistant", "t/a b.ogg", 1000)
    assert mime == "audio/ogg" and data.startswith(b"OggS")
    assert route.calls[0].request.headers["authorization"] == "Bearer svc-key"
    with pytest.raises(MediaTooLarge):
        await st.download("assistant", "t/a b.ogg", 10)
    respx.get(f"{base}/storage/v1/object/authenticated/assistant/t/none.ogg").mock(
        return_value=httpx.Response(400)
    )
    with pytest.raises(MediaUnavailable):
        await st.download("assistant", "t/none.ogg", 1000)
    await st.aclose()


# --------------------------------------------------------------------------- shared rate limiter


class MemoryCounters:
    """In-memory CounterStore shared by several limiter instances (= replicas)."""

    def __init__(self) -> None:
        self.v: dict[str, int] = {}
        self.fail = False

    async def incr_below(self, key: str, limit: int) -> bool:
        if self.fail:
            raise ConnectionError("nats down")
        n = self.v.get(key, 0)
        if n >= limit:
            return False
        self.v[key] = n + 1
        return True


class SlowCounters(MemoryCounters):
    async def incr_below(self, key: str, limit: int) -> bool:
        await asyncio.sleep(1)
        return True


async def test_shared_limit_spans_replicas() -> None:
    shared = MemoryCounters()
    a = SharedRateLimiter(3, 100, store=shared)
    b = SharedRateLimiter(3, 100, store=shared)
    results = [await (a if i % 2 else b).allow_async("t:u") for i in range(5)]
    assert results == [True, True, True, False, False]  # 3/min across both replicas, not 3 each
    assert await a.allow_async("t:other")  # keys are independent
    # local-only limiters would have allowed 6
    la, lb = RateLimiter(3, 100), RateLimiter(3, 100)
    assert sum([await (la if i % 2 else lb).allow_async("k") for i in range(6)]) == 6


async def test_shared_limit_day_window() -> None:
    shared = MemoryCounters()
    clock = [1_000_000.0]
    lim = SharedRateLimiter(100, 2, store=shared, wall=lambda: clock[0])
    assert await lim.allow_async("k") and await lim.allow_async("k")
    clock[0] += 120  # next minute, same day
    assert not await lim.allow_async("k")
    clock[0] += 86400
    assert await lim.allow_async("k")


async def test_shared_limit_falls_back_to_local_and_recovers() -> None:
    shared = MemoryCounters()
    fallbacks: list[str] = []
    mono = [0.0]
    lim = SharedRateLimiter(
        2, 100, store=shared, on_fallback=fallbacks.append, clock=lambda: mono[0], cooldown_s=10
    )
    shared.fail = True
    assert await lim.allow_async("k") and await lim.allow_async("k")
    assert not await lim.allow_async("k")  # local limit still enforced while NATS is down
    assert fallbacks == ["ConnectionError"]  # cool-down: shared store not retried on every call
    shared.fail = False
    mono[0] = 61.0  # cool-down and the local minute window have passed
    assert await lim.allow_async("k2")
    assert shared.v, "shared store used again after the cool-down"


async def test_shared_limit_timeout_falls_back() -> None:
    lim = SharedRateLimiter(1, 10, store=SlowCounters(), timeout_s=0.05)
    t0 = time.perf_counter()
    assert await lim.allow_async("k")
    assert time.perf_counter() - t0 < 0.5


class FakeEntry:
    def __init__(self, value: bytes, revision: int) -> None:
        self.value, self.revision = value, revision


class FakeKV:
    """Mimics nats-py KeyValue CAS semantics, with injectable races."""

    def __init__(self) -> None:
        self.data: dict[str, FakeEntry] = {}
        self.rev = 0
        self.race_updates = 0

    async def get(self, key: str) -> FakeEntry:
        from nats.js.errors import KeyNotFoundError

        if key not in self.data:
            raise KeyNotFoundError
        return self.data[key]

    async def create(self, key: str, value: bytes) -> int:
        from nats.js.errors import KeyWrongLastSequenceError

        if key in self.data:
            raise KeyWrongLastSequenceError
        self.rev += 1
        self.data[key] = FakeEntry(value, self.rev)
        return self.rev

    async def update(self, key: str, value: bytes, last: int) -> int:
        from nats.js.errors import KeyWrongLastSequenceError

        if self.race_updates > 0:  # another replica wrote in between
            self.race_updates -= 1
            cur = self.data[key]
            self.rev += 1
            self.data[key] = FakeEntry(str(int(cur.value) + 1).encode(), self.rev)
            raise KeyWrongLastSequenceError
        if self.data[key].revision != last:
            raise KeyWrongLastSequenceError
        self.rev += 1
        self.data[key] = FakeEntry(value, self.rev)
        return self.rev


class FakeJS:
    def __init__(self, kv: FakeKV | None) -> None:
        self.kv = kv

    async def key_value(self, bucket: str) -> FakeKV:
        if self.kv is None:
            raise RuntimeError("bucket not found")
        return self.kv


async def test_nats_kv_counter_cas() -> None:
    kv = FakeKV()
    c = NatsKVCounter(FakeJS(kv), "WM_RATELIMIT")
    assert await c.incr_below("rl.x", 3)
    kv.race_updates = 1  # lost race is retried against the new revision
    assert await c.incr_below("rl.x", 3)
    assert int(kv.data["rl.x"].value) == 3  # 1 + racing writer + ours
    assert not await c.incr_below("rl.x", 3)
    kv.race_updates = 100
    kv.data["rl.y"] = FakeEntry(b"0", 1)
    with pytest.raises(CounterContention):
        await c.incr_below("rl.y", 1000)
    missing = SharedRateLimiter(1, 10, store=NatsKVCounter(FakeJS(None)))
    assert await missing.allow_async("k")  # bucket missing -> local fallback


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.fixture
def nats_url(tmp_path: Any) -> Iterator[str]:
    url = os.environ.get("WM_TEST_NATS_URL")
    proc = None
    if not url:
        binary = shutil.which("nats-server")
        if binary is None:
            pytest.skip("no nats-server binary and WM_TEST_NATS_URL unset")
        port = _free_port()
        proc = subprocess.Popen([binary, "-js", "-a", "127.0.0.1", "-p", str(port), "-sd", str(tmp_path)])  # noqa: S603
        url = f"nats://127.0.0.1:{port}"
        for _ in range(50):
            with socket.socket() as s:
                if s.connect_ex(("127.0.0.1", port)) == 0:
                    break
            time.sleep(0.1)
    yield url
    if proc is not None:
        proc.terminate()
        proc.wait(5)


async def test_nats_kv_shared_limit_against_real_server(nats_url: str) -> None:
    import nats

    ncs = [await nats.connect(nats_url) for _ in range(2)]
    try:
        limiters = [
            SharedRateLimiter(
                5, 100, store=NatsKVCounter(nc.jetstream(), "WM_RATELIMIT_TEST", auto_create=True)
            )
            for nc in ncs
        ]
        results = await asyncio.gather(*[limiters[i % 2].allow_async("tenant:user") for i in range(12)])
        assert sum(results) == 5
    finally:
        for nc in ncs:
            await nc.close()
