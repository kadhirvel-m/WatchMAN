"""Consented staff face enrolment (``wm.cmd.face.enrol.<tenant_id>``, contract v1.2 / v1.2.1).

The gateway (``POST /staff/{id}/face-templates``) checks the ``face_attendance`` consent, stores the
photos in bucket ``imports`` under ``<tenant>/face-enrolment/<job>/`` and publishes the command on the
``WM_CMD`` work-queue. Exactly one replica processes each job through the durable pull consumer
``vision-worker-face-enrol``:

1. ``vision_start_face_enrolment(tenant, job)`` claims the job (``processing``, attempts+1) and returns
   the authoritative staff/consent/photo keys and whether the consent is active *now*. Unknown or
   finished jobs return null: the photos are deleted and the message is acked (redelivery no-op).
2. Each photo is downloaded (service role), decoded and analysed with YuNet + SFace (OpenCV Zoo, MIT /
   Apache-2.0 per ``ml/models.yaml``): exactly one large, confident, sharp face, else a rejection reason.
3. Embeddings are encrypted with AES-256-GCM (``WM_FACE_TEMPLATE_KEYS``, active key
   ``WM_FACE_TEMPLATE_ACTIVE_KEY_ID``) before they leave the process; plaintext embeddings are never
   logged, published or persisted.
4. ``vision_complete_face_enrolment`` re-checks the consent under the job lock, replaces the staff
   member's templates and closes the job (``enrolled`` / ``failed`` with the rejection list).
5. The photos are deleted from storage whatever the outcome (P10: no raw biometric photos are kept).

Consent withdrawal (P10) is enforced by the database (``wm.purge_inactive_face_templates`` hourly and
template deletion on withdrawal) and by the worker gallery refresh (``config.changed`` kind
``consent``/``staff_faces`` or the template TTL, at most 24 h).
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx
import numpy as np
import structlog
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from vision_worker import metrics as m
from vision_worker.bus import Disposition
from vision_worker.face_crypto import encrypt_template
from vision_worker.models.faces import EnrolEngine, EnrolFace

log = structlog.get_logger(__name__)

SUBJECT = "wm.cmd.face.enrol.*"
DURABLE = "vision-worker-face-enrol"
STREAM = "WM_CMD"
BUCKET = "imports"
MODEL_NAME = "opencv_sface_2021dec"
ALGO = "aes-256-gcm"
MAX_PHOTO_BYTES = 10 * 1024 * 1024
MAX_TEMPLATES = 5
# The single rejection-reason list is contracts/schemas/face.enrol.result.json ($defs.rejection_reason);
# tests/unit/test_face_enrol_P10.py checks this tuple against it. Keys outside the job prefix are
# reported as photo_missing (never downloaded), undecodable files as unsupported_type.
REJECTION_REASONS = (
    "no_face",
    "multiple_faces",
    "face_too_small",
    "low_confidence",
    "blurry",
    "low_quality",
    "too_large",
    "unsupported_type",
    "photo_missing",
)
JOB_ERRORS = (
    "consent_inactive",
    "no_usable_face",
    "face_models_unavailable",
    "encryption_key_unavailable",
    "photo_download_failed",
)
UUID_RE = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"


class FaceEnrolRequest(BaseModel):
    """``contracts/schemas/cmd.face.enrol.json`` (unknown properties ignored)."""

    model_config = ConfigDict(extra="ignore")

    schema_version: int = Field(ge=1, le=1)
    job_id: str = Field(pattern=UUID_RE)
    tenant_id: str = Field(pattern=UUID_RE)
    staff_id: str = Field(pattern=UUID_RE)
    consent_id: str = Field(pattern=UUID_RE)
    bucket: str = Field(pattern=r"^imports$")
    photo_keys: list[str] = Field(min_length=1, max_length=5)
    at: str


class EnrolStore(Protocol):
    async def start(self, tenant_id: str, job_id: str) -> dict[str, Any] | None: ...

    async def complete(
        self,
        tenant_id: str,
        job_id: str,
        templates: list[dict[str, Any]],
        rejected: list[dict[str, Any]],
        error: str | None,
    ) -> dict[str, Any]: ...


class PhotoStore(Protocol):
    async def download(self, key: str, bucket: str | None = None, max_bytes: int = ...) -> bytes: ...

    async def delete(self, keys: Sequence[str], bucket: str | None = None) -> None: ...


class SupabaseEnrolStore:
    """The two ``service_role``-only RPCs of ``supabase/migrations/20261205000100_gap_closing.sql``."""

    def __init__(self, base_url: str, service_key: str, client: httpx.AsyncClient) -> None:
        self._base = base_url.rstrip("/") + "/rest/v1/rpc"
        self._client = client
        self._headers = {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        }

    async def _rpc(self, fn: str, body: dict[str, Any]) -> Any:
        r = await self._client.post(f"{self._base}/{fn}", json=body, headers=self._headers)
        r.raise_for_status()
        return r.json() if r.content else None

    async def start(self, tenant_id: str, job_id: str) -> dict[str, Any] | None:
        out = await self._rpc("vision_start_face_enrolment", {"p_tenant_id": tenant_id, "p_job_id": job_id})
        return out if isinstance(out, dict) else None

    async def complete(
        self,
        tenant_id: str,
        job_id: str,
        templates: list[dict[str, Any]],
        rejected: list[dict[str, Any]],
        error: str | None,
    ) -> dict[str, Any]:
        out = await self._rpc(
            "vision_complete_face_enrolment",
            {
                "p_tenant_id": tenant_id,
                "p_job_id": job_id,
                "p_templates": templates,
                "p_rejected": rejected,
                "p_error": error,
            },
        )
        return out if isinstance(out, dict) else {}


def active_key(keys: Mapping[str, bytes], key_id: str | None) -> tuple[str, bytes] | None:
    """The key new templates are encrypted with: the configured id, or the only key in the ring."""
    if key_id:
        k = keys.get(key_id)
        return (key_id, k) if k is not None else None
    if len(keys) == 1:
        kid, k = next(iter(keys.items()))
        return kid, k
    return None


def seal(embedding: np.ndarray, key_id: str, key: bytes, quality: float) -> dict[str, Any]:
    """One ``p_templates`` element. A fresh random 96-bit nonce per template."""
    nonce = os.urandom(12)
    return {
        "ciphertext_b64": encrypt_template(embedding, key, nonce),
        "nonce_b64": base64.b64encode(nonce).decode(),
        "key_id": key_id,
        "algo": ALGO,
        "model": MODEL_NAME,
        "quality_score": round(float(quality), 3),
    }


def decode_image(data: bytes) -> np.ndarray | None:
    import cv2

    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    return img if img is not None and img.size else None


class _Retry(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass
class FaceEnroller:
    store: EnrolStore
    photos: PhotoStore
    engine_for: Callable[[str], EnrolEngine | None]
    keys: Mapping[str, bytes]
    active_key_id: str | None = None
    serves: Callable[[str], bool] = lambda _t: True
    on_enrolled: Callable[[str], Awaitable[None]] | None = None
    max_attempts: int = 5
    retry_delay_s: float = 30.0
    stats: dict[str, int] = field(default_factory=dict)

    def _count(self, outcome: str) -> None:
        self.stats[outcome] = self.stats.get(outcome, 0) + 1
        m.FACE_ENROLMENTS.labels(outcome=outcome).inc()

    async def handle(self, subject: str, data: bytes, headers: dict[str, str], delivered: int) -> Disposition:
        subject_tenant = subject.rsplit(".", 1)[-1]
        try:
            req = FaceEnrolRequest.model_validate(json.loads(data))
        except (ValueError, ValidationError) as e:
            self._count("malformed")
            return Disposition.term(f"invalid cmd.face.enrol: {str(e)[:200]}")
        if req.tenant_id.lower() != subject_tenant.lower():
            self._count("malformed")
            return Disposition.term("tenant_id does not match subject")
        if not self.serves(req.tenant_id):
            return Disposition.nak(self.retry_delay_s, "tenant not served by this deployment")
        prefix = f"{req.tenant_id}/face-enrolment/{req.job_id}/"
        try:
            job = await self.store.start(req.tenant_id, req.job_id)
        except Exception as e:
            log.warning("face_enrol_start_failed", job_id=req.job_id, error=str(e)[:200])
            return Disposition.nak(self.retry_delay_s, "start rpc failed")
        msg_keys = [k for k in req.photo_keys if _safe_key(k, prefix)]
        if job is None:
            # unknown / already finished (redelivery): nothing to do except make sure no photo stays
            await self._delete(msg_keys)
            self._count("replayed")
            return Disposition.ack()
        keys = [str(k) for k in (job.get("photo_keys") or req.photo_keys)]
        safe = [k for k in keys if _safe_key(k, prefix)]
        attempts = int(job.get("attempts") or delivered)
        try:
            templates, rejected, error = await self._process(req, job, safe, keys)
        except _Retry as r:
            if attempts < self.max_attempts:
                log.warning("face_enrol_retry", job_id=req.job_id, reason=r.reason, attempts=attempts)
                return Disposition.nak(self.retry_delay_s * attempts, r.reason)
            templates, rejected, error = [], [], r.reason
        try:
            res = await self.store.complete(req.tenant_id, req.job_id, templates, rejected, error)
        except Exception as e:
            log.warning("face_enrol_complete_failed", job_id=req.job_id, error=str(e)[:200])
            return Disposition.nak(self.retry_delay_s, "complete rpc failed")
        await self._delete(sorted(set(safe) | set(msg_keys)))
        status = str(res.get("status") or ("failed" if error else "enrolled"))
        self._count(status)
        log.info(
            "face_enrol_done",
            tenant_id=req.tenant_id,
            job_id=req.job_id,
            status=status,
            accepted=len(templates),
            rejected=len(rejected),
            error=res.get("error", error),
        )
        if status == "enrolled" and self.on_enrolled is not None:
            try:
                await self.on_enrolled(req.tenant_id)
            except Exception:
                log.exception("face_enrol_refresh_failed", tenant_id=req.tenant_id)
        return Disposition.ack()

    async def _process(
        self, req: FaceEnrolRequest, job: Mapping[str, Any], safe: list[str], keys: list[str]
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str | None]:
        rejected: list[dict[str, Any]] = [
            {"key": _base(k), "reason": "photo_missing"} for k in keys if k not in safe
        ]
        if not job.get("consent_active"):
            return [], rejected, "consent_inactive"
        if not safe:
            return [], rejected, "no_usable_face"
        engine = self.engine_for(req.tenant_id)
        if engine is None:
            raise _Retry("face_models_unavailable")
        key = active_key(self.keys, self.active_key_id)
        if key is None:
            raise _Retry("encryption_key_unavailable")
        templates: list[dict[str, Any]] = []
        for k in safe[:MAX_TEMPLATES]:
            try:
                blob = await self.photos.download(k, bucket=BUCKET, max_bytes=MAX_PHOTO_BYTES)
            except httpx.HTTPStatusError as e:
                if e.response.status_code in (400, 404):
                    rejected.append({"key": _base(k), "reason": "photo_missing"})
                    continue
                raise _Retry("photo_download_failed") from e
            except ValueError:
                rejected.append({"key": _base(k), "reason": "too_large"})
                continue
            except httpx.HTTPError as e:
                raise _Retry("photo_download_failed") from e
            res = await asyncio.to_thread(_analyse, engine, blob)
            if res.embedding is None:
                rejected.append({"key": _base(k), "reason": res.reason or "no_face"})
                continue
            templates.append(seal(res.embedding, key[0], key[1], res.quality))
            del res  # the plaintext embedding goes out of scope here
        return templates, rejected, None if templates else "no_usable_face"

    async def _delete(self, keys: list[str]) -> None:
        if not keys:
            return
        try:
            await self.photos.delete(keys, bucket=BUCKET)
        except Exception as e:
            # logged + counted for ops; the job outcome is already stored, so never fail it for this
            log.warning("face_enrol_photo_delete_failed", count=len(keys), error=str(e)[:200])
            self._count("photo_delete_failed")


def _analyse(engine: EnrolEngine, blob: bytes) -> EnrolFace:
    img = decode_image(blob)
    if img is None:
        return EnrolFace(None, 0.0, "unsupported_type")
    return engine.enrol(img)


def _safe_key(key: str, prefix: str) -> bool:
    return key.startswith(prefix) and ".." not in key and "//" not in key and len(key) <= 512


def _base(key: str) -> str:
    return key.rsplit("/", 1)[-1][:128]


__all__ = [
    "BUCKET",
    "DURABLE",
    "STREAM",
    "SUBJECT",
    "FaceEnrolRequest",
    "FaceEnroller",
    "SupabaseEnrolStore",
    "active_key",
    "seal",
]
