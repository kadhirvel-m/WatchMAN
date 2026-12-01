"""Bounded local disk spool for NATS publishes while the bus is down (P04).

- One file per message, written atomically (tmp + fsync + rename), FIFO by name.
- Two lanes: ``priority`` (severity >= high, clip requests for them) and ``normal``. When the byte
  budget is exhausted the oldest *normal* messages are evicted first; priority messages are only
  evicted when nothing else is left (and every eviction is counted in metrics).
- Replay keeps the original ``Nats-Msg-Id`` so JetStream de-duplicates if a publish was in fact
  acknowledged before the failure (A06 / idempotency).
"""

from __future__ import annotations

import base64
import contextlib
import json
import os
import threading
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

import structlog

from vision_worker import metrics as m

log = structlog.get_logger(__name__)

LANES = ("priority", "normal")


@dataclass(frozen=True)
class SpooledMessage:
    path: Path
    subject: str
    data: bytes
    headers: dict[str, str]
    lane: str


class DiskSpool:
    def __init__(self, root: Path, max_bytes: int) -> None:
        self.root = root
        self.max_bytes = max_bytes
        self._lock = threading.Lock()
        self._seq = 0
        for lane in LANES:
            (root / lane).mkdir(parents=True, exist_ok=True)
            for tmp in (root / lane).glob("*.tmp"):  # torn writes from a crash
                tmp.unlink(missing_ok=True)
        self._bytes = sum(p.stat().st_size for lane in LANES for p in (root / lane).glob("*.msg"))
        m.SPOOL_BYTES.set(self._bytes)

    @property
    def size_bytes(self) -> int:
        return self._bytes

    def __len__(self) -> int:
        return sum(1 for lane in LANES for _ in (self.root / lane).glob("*.msg"))

    def put(self, subject: str, data: bytes, headers: dict[str, str], priority: bool) -> None:
        rec = json.dumps(
            {"subject": subject, "headers": headers, "data": base64.b64encode(data).decode()},
            separators=(",", ":"),
        ).encode()
        if len(rec) > self.max_bytes:
            raise ValueError("message larger than spool budget")
        lane = "priority" if priority else "normal"
        with self._lock:
            self._make_room(len(rec))
            self._seq += 1
            name = f"{time.time_ns():020d}-{os.getpid()}-{self._seq:08d}"
            tmp = self.root / lane / f"{name}.tmp"
            final = self.root / lane / f"{name}.msg"
            with tmp.open("wb") as f:
                f.write(rec)
                f.flush()
                os.fsync(f.fileno())
            tmp.replace(final)
            self._bytes += len(rec)
            m.SPOOL_BYTES.set(self._bytes)

    def _make_room(self, need: int) -> None:
        while self._bytes + need > self.max_bytes:
            victim = self._oldest("normal") or self._oldest("priority")
            if victim is None:
                return
            size = victim.stat().st_size
            victim.unlink(missing_ok=True)
            self._bytes -= size
            lane = victim.parent.name
            m.SPOOL_EVICTED.labels(lane=lane).inc()
            log.warning("spool_evicted", lane=lane, bytes=size)

    def _oldest(self, lane: str) -> Path | None:
        files = sorted((self.root / lane).glob("*.msg"))
        return files[0] if files else None

    def pending(self, limit: int = 500) -> list[SpooledMessage]:
        """Oldest first, priority lane before normal lane."""
        out: list[SpooledMessage] = []
        for lane in LANES:
            for p in sorted((self.root / lane).glob("*.msg")):
                if len(out) >= limit:
                    return out
                try:
                    rec = json.loads(p.read_bytes())
                    out.append(
                        SpooledMessage(
                            p,
                            rec["subject"],
                            base64.b64decode(rec["data"]),
                            dict(rec.get("headers") or {}),
                            lane,
                        )
                    )
                except (OSError, ValueError, KeyError):
                    log.error("spool_corrupt_record", file=p.name)
                    self._remove(p)
        return out

    def _remove(self, p: Path) -> None:
        with self._lock:
            with contextlib.suppress(FileNotFoundError):
                size = p.stat().st_size
                p.unlink()
                self._bytes -= size
            m.SPOOL_BYTES.set(max(self._bytes, 0))

    def ack(self, msg: SpooledMessage) -> None:
        self._remove(msg.path)

    async def replay(self, publish: Callable[[str, bytes, dict[str, str]], Awaitable[None]]) -> int:
        """Replay in order; stops at the first failure (bus still unhealthy). Returns count sent."""
        sent = 0
        while True:
            batch = self.pending()
            if not batch:
                return sent
            for msg in batch:
                await publish(msg.subject, msg.data, msg.headers)
                self.ack(msg)
                sent += 1
                m.SPOOL_REPLAYED.inc()
