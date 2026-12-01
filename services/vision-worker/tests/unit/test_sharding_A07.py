"""Camera sharding (consistent hashing) and rebalancing when a worker dies (A07)."""

from __future__ import annotations

from collections import Counter

from vision_worker.config import derive_worker_index
from vision_worker.sharding import HashRing, Membership, shard_key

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


def test_gate_cameras_shard_by_site_so_ledger_is_colocated():
    assert shard_key("c1", "s1", ["logistics.gate.vehicle_movement"]) == "site:s1"
    assert shard_key("c2", "s1", ["logistics.gate.detention"]) == "site:s1"
    assert shard_key("c3", "s1", ["jewellery.security.after_hours_intrusion"]) == "camera:c3"
