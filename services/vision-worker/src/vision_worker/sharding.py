"""Camera sharding across worker replicas with a consistent-hash ring.

- Members are worker ordinals (StatefulSet ``vision-worker-<n>``).
- ``static`` membership: ring of ``range(worker_count)``; a crashed pod's cameras wait for k8s to
  restart it (seconds) under the same ordinal.
- ``dynamic`` membership: workers heartbeat on ``wm.health.service.vision-worker``; members not
  heard from within ``ttl`` leave the ring and their cameras move to survivors (A07). Consistent
  hashing keeps the movement minimal (~1/N of cameras) when a member joins or leaves.
- Shard key is the camera id. (Contract v1.1 R9 moved the gate entry/exit ledger to the gateway, so
  no site-level state forces co-location any more.)

stream-gateway addressing (contract v1.1 R9): the stream-gateway StatefulSet owns camera
``fnv1a32(camera_id) % N``; :func:`stream_gateway_url` returns
``http://stream-gateway-<n>.<headless>:<port>`` for that shard. The function is byte-identical to
stream-gateway's ``shard.rs`` and to the NATS ``partition()`` subject transform on ``WM_CMD``.
"""

from __future__ import annotations

import bisect
import hashlib
import time
from collections.abc import Iterable


def _h(key: str) -> int:
    return int.from_bytes(hashlib.blake2b(key.encode(), digest_size=8).digest(), "big")


class HashRing:
    def __init__(self, members: Iterable[int], vnodes: int = 128) -> None:
        self.members = sorted(set(members))
        self._ring: list[tuple[int, int]] = sorted(
            (_h(f"worker-{m}#{v}"), m) for m in self.members for v in range(vnodes)
        )
        self._keys = [k for k, _ in self._ring]

    def owner(self, key: str) -> int | None:
        if not self._ring:
            return None
        i = bisect.bisect(self._keys, _h(key)) % len(self._ring)
        return self._ring[i][1]


class Membership:
    def __init__(self, me: int, static_count: int | None, ttl_s: float = 20.0) -> None:
        self.me = me
        self.static_count = static_count
        self.ttl_s = ttl_s
        self._seen: dict[int, float] = {me: time.monotonic()}
        self._ring = HashRing(range(static_count) if static_count else [me])

    @property
    def dynamic(self) -> bool:
        return self.static_count is None

    def heartbeat(self, member: int, now: float | None = None) -> bool:
        """Record a heartbeat; returns True if the ring changed."""
        if not self.dynamic:
            return False
        self._seen[member] = time.monotonic() if now is None else now
        return self._rebuild(now)

    def expire(self, now: float | None = None) -> bool:
        if not self.dynamic:
            return False
        return self._rebuild(now)

    def _rebuild(self, now: float | None) -> bool:
        now = time.monotonic() if now is None else now
        self._seen[self.me] = now
        live = sorted(m for m, t in self._seen.items() if now - t <= self.ttl_s)
        for m in [m for m in self._seen if m not in live]:
            del self._seen[m]
        if live != self._ring.members:
            self._ring = HashRing(live)
            return True
        return False

    @property
    def members(self) -> list[int]:
        return list(self._ring.members)

    def owns(self, shard_key: str) -> bool:
        return self._ring.owner(shard_key) == self.me


def shard_key(camera_id: str, site_id: str, rule_ids: Iterable[str]) -> str:
    """Vision-worker ring key (``site_id``/``rule_ids`` kept for call-site compatibility)."""
    del site_id, rule_ids
    return f"camera:{camera_id}"


_FNV_OFFSET = 0x811C9DC5
_FNV_PRIME = 0x01000193


def fnv1a32(data: bytes) -> int:
    h = _FNV_OFFSET
    for b in data:
        h = ((h ^ b) * _FNV_PRIME) & 0xFFFFFFFF
    return h


def stream_gateway_shard(camera_id: str, shards: int) -> int:
    """Owning stream-gateway ordinal for a camera (canonical lowercase UUID string)."""
    return fnv1a32(camera_id.strip().lower().encode()) % max(1, shards)


def stream_gateway_url(
    camera_id: str, *, base_url: str, shards: int, headless: str | None, port: int = 8090
) -> str:
    """Base URL of the stream-gateway replica that owns ``camera_id``.

    With one shard (or no headless service configured, e.g. compose) this is ``base_url``.
    """
    if shards <= 1 or not headless:
        return base_url.rstrip("/")
    n = stream_gateway_shard(camera_id, shards)
    return f"http://stream-gateway-{n}.{headless.strip('.')}:{port}"
