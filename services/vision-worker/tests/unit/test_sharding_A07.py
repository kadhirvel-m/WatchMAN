"""Camera sharding (consistent hashing) and rebalancing when a worker dies (A07)."""

from __future__ import annotations

from collections import Counter

from vision_worker.config import derive_worker_index
from vision_worker.sharding import (
    HashRing,
    Membership,
    fnv1a32,
    shard_key,
    stream_gateway_shard,
    stream_gateway_url,
)

CAMS = [f"cam-{i:04d}" for i in range(2000)]


def test_worker_index_from_statefulset_hostname():
    assert derive_worker_index("vision-worker-3") == 3
    assert derive_worker_index("vision-worker-12") == 12
    assert derive_worker_index("laptop") == 0


def test_ring_balances_load():
    ring = HashRing(range(4))
    counts = Counter(ring.owner(c) for c in CAMS)
    assert set(counts) == {0, 1, 2, 3}
    assert max(counts.values()) / min(counts.values()) < 1.35


def test_each_camera_owned_by_exactly_one_worker():
    members = [Membership(i, 3) for i in range(3)]
    for c in CAMS[:300]:
        assert sum(m.owns(c) for m in members) == 1


def test_A07_worker_loss_moves_only_its_cameras():
    before = HashRing([0, 1, 2, 3])
    after = HashRing([0, 1, 3])
    moved = [c for c in CAMS if before.owner(c) != after.owner(c)]
    assert all(before.owner(c) == 2 for c in moved)
    assert 0.15 < len(moved) / len(CAMS) < 0.35


def test_A07_dynamic_membership_expires_dead_worker_and_readmits():
    m = Membership(0, None, ttl_s=20)
    m.heartbeat(1, now=100.0)
    assert m.heartbeat(2, now=100.0) in (True, False)
    assert m.members == [0, 1, 2]
    owned_before = sum(m.owns(c) for c in CAMS)
    m.heartbeat(1, now=115.0)
    assert m.expire(now=125.0) is True  # worker 2 silent for 25 s
    assert m.members == [0, 1]
    assert sum(m.owns(c) for c in CAMS) > owned_before
    assert m.heartbeat(2, now=126.0) is True
    assert m.members == [0, 1, 2]


def test_static_membership_ignores_heartbeats():
    m = Membership(1, 3)
    assert m.heartbeat(7) is False and m.members == [0, 1, 2]


def test_R9_shard_key_is_camera_even_for_gate_cameras():
    # the gate visit ledger moved to the gateway, so gate cameras no longer co-locate per site
    assert shard_key("c1", "s1", ["logistics.gate.plate_seen"]) == "camera:c1"
    assert shard_key("c3", "s1", ["jewellery.security.after_hours_intrusion"]) == "camera:c3"


def test_R9_fnv1a_reference_vectors_match_stream_gateway():
    assert fnv1a32(b"") == 0x811C9DC5
    assert fnv1a32(b"a") == 0xE40C292C
    assert fnv1a32(b"foobar") == 0xBF9CF968
    # same vector as stream-gateway src/shard.rs::test_R9_owner_matches_python_reference
    cam = "3f2b8c1e-9a4d-4e6b-8f00-0123456789ab"
    assert fnv1a32(cam.encode()) == 0x5BE27270
    assert stream_gateway_shard(cam, 4) == 0
    assert stream_gateway_shard(cam.upper(), 4) == 0  # canonical lowercase


def test_R9_stream_gateway_url_addresses_owning_shard():
    cam = "3f2b8c1e-9a4d-4e6b-8f00-0123456789ab"
    hl = "stream-gateway-headless.watchman.svc.cluster.local"
    n = stream_gateway_shard(cam, 3)
    assert stream_gateway_url(cam, base_url="http://sg:8090", shards=3, headless=hl) == (
        f"http://stream-gateway-{n}.{hl}:8090"
    )
    # single shard / no headless service (compose) -> the plain service URL
    assert stream_gateway_url(cam, base_url="http://sg:8090/", shards=1, headless=hl) == "http://sg:8090"
    assert stream_gateway_url(cam, base_url="http://sg:8090", shards=3, headless=None) == "http://sg:8090"
    # ownership is a partition across shards
    owners = {stream_gateway_shard(f"00000000-0000-4000-8000-{i:012x}", 3) for i in range(200)}
    assert owners == {0, 1, 2}
