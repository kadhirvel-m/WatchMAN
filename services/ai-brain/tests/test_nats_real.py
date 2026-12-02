"""R1 against a real nats-server (skipped unless NATS_SERVER_BIN / ``nats-server`` is available):
binding to a bootstrap-created pull durable (no durable creation by the service), in-progress acks for
slow handlers, and per-replica fan-out through ordered consumers on WM_CTRL."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import socket
import subprocess
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest

from ai_brain.bus.bus import Envelope, NatsBus, durable_config
from ai_brain.observability import Metrics

BIN = os.environ.get("NATS_SERVER_BIN") or shutil.which("nats-server")
pytestmark = pytest.mark.skipif(not BIN, reason="nats-server binary not installed")


def _port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.fixture
async def server(tmp_path: Path) -> AsyncIterator[str]:
    port = _port()
    assert BIN
    proc = subprocess.Popen(  # noqa: S603, ASYNC220 - trusted local test binary, started once
        [BIN, "-js", "-sd", str(tmp_path / "js"), "-a", "127.0.0.1", "-p", str(port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(50):
        with contextlib.suppress(OSError), socket.create_connection(("127.0.0.1", port), 0.2):
            break
        await asyncio.sleep(0.1)
    try:
        yield f"nats://127.0.0.1:{port}"
    finally:
        proc.terminate()
        proc.wait(5)


async def _wait(pred: Any, within_s: float = 8.0) -> bool:
    end = asyncio.get_running_loop().time() + within_s
    while asyncio.get_running_loop().time() < end:
        if pred():
            return True
        await asyncio.sleep(0.05)
    return False


async def test_R1_binds_bootstrap_durable_and_keeps_slow_handler_alive(server: str) -> None:
    import nats
    from nats.js.api import StreamConfig

    admin = await nats.connect(server)
    js = admin.jetstream()
    await js.add_stream(StreamConfig(name="WM_EVENTS", subjects=["wm.event.>"]))
    # the infra bootstrap's definition (ack_wait is normalised to backoff[0] = 5 s by the server)
    await js.add_consumer("WM_EVENTS", durable_config("wm.event.detected.>", "ai-brain-events"))

    seen: list[int] = []

    async def slow(env: Envelope) -> None:
        seen.append(env.attempt)
        await asyncio.sleep(7)  # longer than the effective ack wait: in-progress acks must cover it

    bus = NatsBus(server, Metrics())
    await bus.connect()
    await bus.subscribe("wm.event.detected.>", "ai-brain-events", slow)
    await js.publish("wm.event.detected.t1", json.dumps({"tenant_id": "t1"}).encode())
    assert await _wait(lambda: bool(seen))
    await asyncio.sleep(8)
    assert seen == [1], f"redelivered while in progress: {seen}"
    info = await js.consumer_info("WM_EVENTS", "ai-brain-events")
    assert info.num_ack_pending == 0 and info.delivered.consumer_seq == 1
    await bus.close()
    await admin.close()


async def test_R1_missing_durable_fails_loudly_instead_of_creating_it(server: str) -> None:
    import nats
    from nats.js.api import StreamConfig

    admin = await nats.connect(server)
    js = admin.jetstream()
    await js.add_stream(StreamConfig(name="WM_CHAT", subjects=["wm.chat.>"]))
    bus = NatsBus(server, Metrics())
    await bus.connect()

    async def h(env: Envelope) -> None:
        return None

    with pytest.raises(Exception):  # noqa: B017 - nats NotFoundError
        await bus.subscribe("wm.chat.inbound.>", "ai-brain-chat-inbound", h)
    assert [c.name for c in await js.consumers_info("WM_CHAT")] == []
    # dev auto-create builds the identical definition
    dev = NatsBus(server, Metrics(), auto_create=True)
    await dev.connect()
    await dev.subscribe("wm.chat.inbound.>", "ai-brain-chat-inbound", h)
    info = await js.consumer_info("WM_CHAT", "ai-brain-chat-inbound")
    assert info.config.max_deliver == 8 and info.config.filter_subject == "wm.chat.inbound.>"
    for b in (bus, dev):
        await b.close()
    await admin.close()


async def test_R1_ctrl_fanout_reaches_every_replica(server: str) -> None:
    import nats
    from nats.js.api import StreamConfig

    admin = await nats.connect(server)
    js = admin.jetstream()
    await js.add_stream(
        StreamConfig(
            name="WM_CTRL",
            subjects=["wm.cmd.config.changed.>", "wm.cmd.emergency.>", "wm.cmd.clip.ready.>"],
            max_age=86400,
        )
    )
    got: dict[int, list[str]] = {0: [], 1: []}
    buses = []
    for i in (0, 1):
        b = NatsBus(server, Metrics(), name=f"ai-brain-{i}")
        await b.connect()

        async def h(env: Envelope, i: int = i) -> None:
            got[i].append(env.data["request_id"])

        await b.subscribe("wm.cmd.clip.ready.*", "ai-brain-clip-ready", h, ephemeral=True)
        buses.append(b)
    await js.publish("wm.cmd.clip.ready.t1", json.dumps({"request_id": "r1"}).encode())
    assert await _wait(lambda: got[0] == ["r1"] and got[1] == ["r1"]), got
    for b in buses:
        await b.close()
    await admin.close()
