"""R1 against a real nats-server (skipped when the binary is not installed): config/emergency fan-out
through ephemeral ordered consumers on WM_CTRL, and the core-NATS fallback when the stream is absent.

Set NATS_SERVER_BIN or put ``nats-server`` on PATH.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import shutil
import socket
import subprocess
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from vision_worker.bus import NatsBus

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
    proc = subprocess.Popen(
        [BIN, "-js", "-sd", str(tmp_path / "js"), "-a", "127.0.0.1", "-p", str(port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    url = f"nats://127.0.0.1:{port}"
    for _ in range(50):
        with contextlib.suppress(OSError), socket.create_connection(("127.0.0.1", port), 0.2):
            break
        await asyncio.sleep(0.1)
    try:
        yield url
    finally:
        proc.terminate()
        proc.wait(5)


async def _wait(pred, timeout: float = 5.0) -> bool:  # type: ignore[no-untyped-def]
    end = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < end:
        if pred():
            return True
        await asyncio.sleep(0.05)
    return False


async def test_R1_ordered_consumer_on_WM_CTRL_fans_out_to_every_replica(server: str) -> None:
    import nats
    from nats.js.api import RetentionPolicy, StreamConfig

    admin = await nats.connect(server)
    js = admin.jetstream()
    await js.add_stream(
        StreamConfig(
            name="WM_CTRL",
            subjects=["wm.cmd.config.changed.>", "wm.cmd.emergency.>", "wm.cmd.clip.ready.>"],
            retention=RetentionPolicy.LIMITS,
            max_age=86400,
        )
    )
    # a message from before the replicas start must NOT be replayed (DeliverNew)
    await js.publish("wm.cmd.emergency.global", b'{"old":true}')

    got: dict[int, list[bytes]] = {0: [], 1: []}
    buses = []
    for i in (0, 1):
        bus = NatsBus([server], f"vw-{i}")
        await bus.connect()

        async def h(subject: str, data: bytes, headers: dict[str, str], i: int = i) -> None:
            got[i].append(data)

        await bus.subscribe("wm.cmd.emergency.*", h, stream="WM_CTRL")
        buses.append(bus)
    await js.publish("wm.cmd.emergency.global", b'{"action":"pause_analysis"}')
    assert await _wait(lambda: all(got[i] for i in (0, 1))), got
    assert got[0] == got[1] == [b'{"action":"pause_analysis"}']
    info = await js.stream_info("WM_CTRL")
    assert info.state.consumer_count == 2  # one ephemeral ordered consumer per replica
    for b in buses:
        await b.close()
    await admin.close()


async def test_R1_falls_back_to_core_subscription_without_WM_CTRL(server: str) -> None:
    import nats

    got: list[bytes] = []
    bus = NatsBus([server], "vw-0", publish_timeout_s=0.5)
    await bus.connect()

    async def h(subject: str, data: bytes, headers: dict[str, str]) -> None:
        got.append(data)

    await bus.subscribe("wm.cmd.config.changed.*", h, stream="WM_CTRL")
    nc = await nats.connect(server)
    await nc.publish("wm.cmd.config.changed.t1", b"{}")
    await nc.flush()
    assert await _wait(lambda: bool(got))
    await nc.close()
    await bus.close()
