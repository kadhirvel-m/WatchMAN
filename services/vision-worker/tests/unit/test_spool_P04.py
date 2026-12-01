"""P04: NATS down => bounded local disk spool; replay on reconnect; priority lane survives eviction."""

from __future__ import annotations

import pytest

from vision_worker.bus import BusUnavailable, InMemoryBus
from vision_worker.spool import DiskSpool


def test_P04_put_and_replay_in_order_with_headers(tmp_path):
    sp = DiskSpool(tmp_path, 1 << 20)
    for i in range(5):
        sp.put(f"wm.event.detected.t{i}", b'{"i":%d}' % i, {"Nats-Msg-Id": f"id{i}"}, priority=False)
    sp.put("wm.event.detected.crit", b"{}", {"Nats-Msg-Id": "crit"}, priority=True)
    got = []

    async def pub(subject, data, headers):
        got.append((subject, headers["Nats-Msg-Id"]))

    import asyncio

    n = asyncio.run(sp.replay(pub))
    assert n == 6
    assert got[0] == ("wm.event.detected.crit", "crit")  # priority lane first
    assert [g[1] for g in got[1:]] == [f"id{i}" for i in range(5)]
    assert len(sp) == 0 and sp.size_bytes == 0


async def test_P04_replay_stops_on_failure_and_keeps_rest(tmp_path):
    sp = DiskSpool(tmp_path, 1 << 20)
    for i in range(3):
        sp.put("s", b"x", {"Nats-Msg-Id": str(i)}, priority=False)
    calls = {"n": 0}

    async def flaky(subject, data, headers):
        calls["n"] += 1
        if calls["n"] == 2:
            raise BusUnavailable("down again")

    with pytest.raises(BusUnavailable):
        await sp.replay(flaky)
    assert len(sp) == 2


def test_P04_bounded_evicts_normal_before_priority(tmp_path):
    sp = DiskSpool(tmp_path, 4000)
    sp.put("crit", b"c" * 500, {}, priority=True)
    for i in range(20):
        sp.put("normal", b"n" * 500, {"i": str(i)}, priority=False)
    assert sp.size_bytes <= 4000
    msgs = sp.pending()
    assert msgs[0].subject == "crit"
    assert msgs[-1].headers["i"] == "19"  # newest kept, oldest normal evicted


def test_P04_survives_restart_and_cleans_torn_writes(tmp_path):
    sp = DiskSpool(tmp_path, 1 << 20)
    sp.put("s", b"x", {}, priority=False)
    (tmp_path / "normal" / "000-torn.tmp").write_bytes(b"partial")
    (tmp_path / "normal" / "000-corrupt.msg").write_bytes(b"not json")
    sp2 = DiskSpool(tmp_path, 1 << 20)
    assert not list((tmp_path / "normal").glob("*.tmp"))
    msgs = sp2.pending()
    assert [m.subject for m in msgs] == ["s"]  # corrupt record dropped with an error log


async def test_P04_in_memory_bus_dedupes_replayed_msg_id():
    bus = InMemoryBus()
    await bus.publish("a", b"1", {"Nats-Msg-Id": "x"})
    await bus.publish("a", b"1", {"Nats-Msg-Id": "x"})
    assert len(bus.published) == 1
