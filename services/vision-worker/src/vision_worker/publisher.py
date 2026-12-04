"""Builds contract-conformant ``event.detected`` payloads and publishes them (plus clip requests and
snapshots) with a disk-spool fallback when NATS is down (P04)."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import time
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import httpx
import structlog
from pydantic import BaseModel, ConfigDict, Field

from vision_worker import metrics as m
from vision_worker.bus import Bus, BusUnavailable
from vision_worker.domain import Candidate, Severity, iso_ms, xyxy_to_xywh
from vision_worker.spool import DiskSpool
from vision_worker.verification import VerificationResult

log = structlog.get_logger(__name__)

SCHEMA_VERSION = 1
CLIP_MAX_S = 120.0
# Info-level rules that still need evidence clips (spec: "safe opening log with clip").
CLIP_ALWAYS = frozenset({"jewellery.security.safe_opening"})


def uuid7() -> str:
    """RFC 9562 UUIDv7 (time-ordered) — contracts §0 mandates v7 for events."""
    ms = time.time_ns() // 1_000_000
    rand = int.from_bytes(os.urandom(10), "big")
    value = (ms & ((1 << 48) - 1)) << 80
    value |= 0x7 << 76
    value |= ((rand >> 62) & 0xFFF) << 64
    value |= 0x2 << 62
    value |= rand & ((1 << 62) - 1)
    return str(uuid.UUID(int=value))


# ------------------------------------------------------------------------------ wire models
class WireObject(BaseModel):
    model_config = ConfigDict(extra="forbid")
    track_id: str
    class_: str = Field(alias="class")
    bbox: list[float] = Field(min_length=4, max_length=4)
    score: float = Field(ge=0, le=1)


class WireVerification(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["verified", "rejected", "skipped", "pending", "unverified"]
    provider: str | None = None
    model: str | None = None
    score: float | None = Field(default=None, ge=0, le=1)
    reason: str | None = None


class EventDetected(BaseModel):
    """Mirror of contracts §1 ``event.detected`` (used for self-validation before publish)."""

    model_config = ConfigDict(extra="forbid")
    schema_version: Literal[1]
    event_id: str
    tenant_id: str
    site_id: str
    camera_id: str
    rule_id: str = Field(pattern=r"^[a-z0-9_]+(\.[a-z0-9_]+){2,}$")
    pack: str
    severity: Literal["info", "low", "medium", "high", "critical"]
    started_at: str
    ended_at: str | None
    detected_at: str
    confidence: float = Field(ge=0, le=1)
    verification: WireVerification
    zone_ids: list[str]
    objects: list[WireObject]
    attributes: dict[str, Any]
    snapshot_key: str | None
    clip_request_id: str | None
    trace_id: str


class SchemaValidator:
    """Validates against contracts/schemas/event.detected.json when present (owned by another agent)."""

    def __init__(self, path: Path | None) -> None:
        self._validator: Any = None
        if path is not None and path.is_file():
            import jsonschema

            schema = json.loads(path.read_text(encoding="utf-8"))
            cls = jsonschema.validators.validator_for(schema)
            cls.check_schema(schema)
            self._validator = cls(schema, format_checker=jsonschema.FormatChecker())
            log.info("event_schema_loaded", path=str(path))
        else:
            log.warning("event_schema_missing_using_builtin_model", path=str(path))

    def errors(self, payload: dict[str, Any]) -> list[str]:
        errs: list[str] = []
        try:
            EventDetected.model_validate(payload)
        except Exception as e:  # pydantic ValidationError
            errs.append(str(e))
        if self._validator is not None:
            errs.extend(
                f"{'/'.join(map(str, e.path))}: {e.message}" for e in self._validator.iter_errors(payload)
            )
        return errs


def build_event(
    cand: Candidate,
    *,
    event_id: str,
    tenant_id: str,
    site_id: str,
    camera_id: str,
    verification: VerificationResult,
    snapshot_key: str | None,
    clip_request_id: str | None,
    trace_id: str,
) -> dict[str, Any]:
    return {
        "schema_version": SCHEMA_VERSION,
        "event_id": event_id,
        "tenant_id": tenant_id,
        "site_id": site_id,
        "camera_id": camera_id,
        "rule_id": cand.rule_id,
        "pack": cand.pack,
        "severity": cand.severity.value,
        "started_at": iso_ms(cand.started_at),
        "ended_at": iso_ms(cand.ended_at) if cand.ended_at else None,
        "detected_at": iso_ms(cand.detected_at),
        "confidence": round(float(cand.confidence), 4),
        "verification": verification.to_wire(),
        "zone_ids": list(cand.zone_ids),
        "objects": [
            {
                "track_id": t.track_id,
                "class": t.cls,
                "bbox": xyxy_to_xywh(t.bbox),
                "score": round(float(t.score), 4),
            }
            for t in cand.objects[:50]
        ],
        "attributes": _jsonable(cand.attributes),
        "snapshot_key": snapshot_key,
        "clip_request_id": clip_request_id,
        "trace_id": trace_id,
    }


def _jsonable(v: Any) -> Any:
    if isinstance(v, dict):
        return {str(k): _jsonable(x) for k, x in v.items()}
    if isinstance(v, list | tuple | set | frozenset):
        return [_jsonable(x) for x in v]
    if isinstance(v, float):
        return round(v, 4)
    if isinstance(v, str | int | bool) or v is None:
        return v
    if isinstance(v, datetime):
        return iso_ms(v)
    if hasattr(v, "item"):
        return _jsonable(v.item())
    return str(v)


def clip_window(cand: Candidate, pre_s: float, post_s: float) -> tuple[datetime, datetime]:
    end_ref = max(cand.detected_at, cand.ended_at or cand.detected_at)
    to = end_ref + timedelta(seconds=post_s)
    frm = cand.started_at - timedelta(seconds=pre_s)
    if (to - frm).total_seconds() > CLIP_MAX_S:
        frm = to - timedelta(seconds=CLIP_MAX_S)
    return frm, to


def clip_request_subject(tenant_id: str, camera_id: str) -> str:
    """``wm.cmd.clip.request.<tenant_id>.<camera_id>`` with canonical lowercase UUIDs (the NATS
    partition hash must see the same bytes as stream-gateway's ownership function)."""
    t, c = str(uuid.UUID(tenant_id)), str(uuid.UUID(camera_id))
    return f"wm.cmd.clip.request.{t}.{c}"


def wants_clip(cand: Candidate) -> bool:
    return cand.severity >= Severity.LOW or cand.rule_id in CLIP_ALWAYS


# ------------------------------------------------------------------------------ storage
class SnapshotStore:
    """Supabase Storage uploader (service role, cluster-internal only)."""

    def __init__(self, base_url: str, service_key: str, bucket: str, client: httpx.AsyncClient) -> None:
        self._base = base_url.rstrip("/")
        self._key = service_key
        self.bucket = bucket
        self._client = client

    @staticmethod
    def object_key(tenant_id: str, site_id: str, camera_id: str, event_id: str, ts: datetime) -> str:
        for part in (tenant_id, site_id, camera_id, event_id):
            if "/" in part or ".." in part:
                raise ValueError("path separator in storage key component")
        d = ts.astimezone(UTC)
        return f"{tenant_id}/{site_id}/{camera_id}/{d:%Y/%m/%d}/{event_id}.jpg"

    async def download(
        self, key: str, bucket: str | None = None, max_bytes: int = 256 * 1024 * 1024
    ) -> bytes:
        """Read an object (suppression exemplar snapshot, rule-test clip). Service-role only."""
        if ".." in key or key.startswith("/"):
            raise ValueError("invalid storage key")
        url = f"{self._base}/storage/v1/object/{bucket or self.bucket}/{key}"
        async with self._client.stream(
            "GET", url, headers={"Authorization": f"Bearer {self._key}", "apikey": self._key}
        ) as r:
            r.raise_for_status()
            buf = bytearray()
            async for chunk in r.aiter_bytes():
                buf += chunk
                if len(buf) > max_bytes:
                    raise ValueError("object too large")
        return bytes(buf)

    async def delete(self, keys: Sequence[str], bucket: str | None = None) -> None:
        """Delete objects (face enrolment photos after processing). Missing objects are not an error."""
        for k in keys:
            if ".." in k or k.startswith("/"):
                raise ValueError("invalid storage key")
        r = await self._client.request(
            "DELETE",
            f"{self._base}/storage/v1/object/{bucket or self.bucket}",
            json={"prefixes": list(keys)},
            headers={"Authorization": f"Bearer {self._key}", "apikey": self._key},
        )
        r.raise_for_status()

    async def upload(self, key: str, jpeg: bytes) -> None:
        url = f"{self._base}/storage/v1/object/{self.bucket}/{key}"
        r = await self._client.post(
            url,
            content=jpeg,
            headers={
                "Authorization": f"Bearer {self._key}",
                "apikey": self._key,
                "Content-Type": "image/jpeg",
                "x-upsert": "true",  # idempotent on retry of the same event_id
                "Cache-Control": "private, max-age=0",
            },
        )
        r.raise_for_status()


# ------------------------------------------------------------------------------ publisher
class EventPublisher:
    def __init__(
        self,
        bus: Bus,
        spool: DiskSpool,
        validator: SchemaValidator,
        snapshots: SnapshotStore | None,
        clip_pre_s: float = 10.0,
        clip_post_s: float = 10.0,
    ) -> None:
        self.bus = bus
        self.spool = spool
        self.validator = validator
        self.snapshots = snapshots
        self.clip_pre_s = clip_pre_s
        self.clip_post_s = clip_post_s
        self._replay_task: asyncio.Task[None] | None = None
        self._replay_lock = asyncio.Lock()

    async def send(
        self, subject: str, payload: dict[str, Any], msg_id: str, priority: bool, traceparent: str | None
    ) -> bool:
        """Publish with JetStream ack, spooling on failure. Returns True if published live."""
        data = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
        headers = {"Nats-Msg-Id": msg_id, "Content-Type": "application/json"}
        if traceparent:
            headers["traceparent"] = traceparent
        if self.bus.connected:
            try:
                await self.bus.publish(subject, data, headers)
                return True
            except BusUnavailable as e:
                log.warning("publish_failed_spooling", subject=subject, error=str(e))
        m.PUBLISH_ERRORS.labels(subject_kind=subject.split(".")[1] if "." in subject else subject).inc()
        await asyncio.to_thread(self.spool.put, subject, data, headers, priority)
        return False

    async def upload_snapshot(self, key: str, jpeg: bytes) -> bool:
        if self.snapshots is None:
            return False
        for attempt in range(3):
            try:
                await self.snapshots.upload(key, jpeg)
                return True
            except (httpx.HTTPError, OSError) as e:
                log.warning("snapshot_upload_failed", attempt=attempt + 1, error=str(e))
                await asyncio.sleep(0.5 * 2**attempt)
        m.SNAPSHOT_ERRORS.inc()
        return False

    async def request_clip(
        self,
        cand: Candidate,
        tenant_id: str,
        site_id: str,
        camera_id: str,
        event_id: str,
        traceparent: str | None,
    ) -> str:
        request_id = str(uuid.uuid4())
        frm, to = clip_window(cand, self.clip_pre_s, self.clip_post_s)
        payload = {
            "schema_version": SCHEMA_VERSION,
            "request_id": request_id,
            "tenant_id": tenant_id,
            "site_id": site_id,
            "camera_id": camera_id,
            "from": iso_ms(frm),
            "to": iso_ms(to),
            "quality": "main",
            "reason": "event",
            "event_id": event_id,
            "requested_by": "vision-worker",
        }
        # R1/R9: the camera id in the subject lets WM_CMD partition the work queue per
        # stream-gateway shard (fnv1a(camera_id) % N).
        await self.send(
            clip_request_subject(tenant_id, camera_id),
            payload,
            request_id,
            cand.severity >= Severity.HIGH,
            traceparent,
        )
        return request_id

    async def publish_event(self, payload: dict[str, Any], traceparent: str | None) -> bool:
        errs = self.validator.errors(payload)
        sev = Severity(payload["severity"])
        if errs:
            log.error("event_schema_violation", rule_id=payload.get("rule_id"), errors=errs[:5])
            if sev < Severity.HIGH:
                m.EVENTS_DROPPED.labels(reason="schema").inc()
                return False
            # never drop high/critical over a schema bug: publish and let consumers DLQ it
        live = await self.send(
            f"wm.event.detected.{payload['tenant_id']}",
            payload,
            payload["event_id"],
            sev >= Severity.HIGH,
            traceparent,
        )
        m.EVENTS_PUBLISHED.labels(rule_id=payload["rule_id"], severity=sev.value).inc()
        return live

    # ---------------------------------------------------------------- spool replay
    def start_replayer(self, interval_s: float = 2.0) -> None:
        if self._replay_task is None:
            self._replay_task = asyncio.create_task(self._replayer(interval_s), name="spool-replayer")

    async def replay_now(self) -> int:
        async with self._replay_lock:
            if not self.bus.connected or self.spool.size_bytes <= 0:
                return 0
            try:
                n = await self.spool.replay(self.bus.publish)
            except BusUnavailable as e:
                log.warning("spool_replay_interrupted", error=str(e))
                return 0
            if n:
                log.info("spool_replayed", messages=n)
            return n

    async def _replayer(self, interval_s: float) -> None:
        while True:
            await asyncio.sleep(interval_s)
            try:
                await self.replay_now()
            except Exception:
                log.exception("spool_replayer_error")

    async def stop(self) -> None:
        if self._replay_task:
            self._replay_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._replay_task
            self._replay_task = None
