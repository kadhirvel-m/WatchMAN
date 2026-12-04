"""Service configuration loaded from ``WM_*`` environment variables (validated at startup)."""

from __future__ import annotations

import json
import os
import re
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any

from pydantic import AliasChoices, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from vision_worker.domain import Severity


class InferenceBackend(StrEnum):
    ONNX = "onnx"
    FAKE = "fake"  # deterministic, for tests / CPU smoke runs without weights


class ConfigSourceKind(StrEnum):
    SUPABASE = "supabase"
    FILE = "file"


class MembershipMode(StrEnum):
    STATIC = "static"  # ring built from WM_WORKER_COUNT
    DYNAMIC = "dynamic"  # ring built from live heartbeats (rebalances on worker loss, A07)


_ORDINAL_RE = re.compile(r"-(\d+)$")


def _split_csv(value: Any) -> Any:
    if isinstance(value, str):
        return [v.strip() for v in value.split(",") if v.strip()]
    return value


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="WM_", extra="ignore", case_sensitive=False)

    service_name: str = "vision-worker"
    env: str = Field(default="dev", pattern=r"^(dev|test|staging|prod)$")
    log_level: str = Field(default="INFO", pattern=r"^(DEBUG|INFO|WARNING|ERROR|CRITICAL)$")

    # --- endpoints -------------------------------------------------------------------------
    nats_url: Annotated[list[str], NoDecode] = Field(default_factory=lambda: ["nats://nats:4222"])
    nats_token: SecretStr | None = None
    nats_creds_file: Path | None = None
    nats_publish_timeout_s: float = Field(default=2.0, gt=0, le=30)
    stream_gateway_url: str = "http://stream-gateway:8090"
    # R9: stream-gateway StatefulSet shards; with >1 shard and a headless service the worker reaches
    # stream-gateway-<fnv1a(camera_id) % N>.<headless>:<port> for each camera.
    stream_gateway_shards: int = Field(default=1, ge=1, le=64)
    stream_gateway_headless: str | None = Field(default=None, pattern=r"^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$")
    stream_gateway_port: int = Field(default=8090, ge=1, le=65535)
    # R5: bearer for internal HTTP (stream-gateway, ai-brain /v1/verify).
    internal_api_token: SecretStr | None = Field(
        default=None,
        validation_alias=AliasChoices("internal_api_token", "WM_INTERNAL_API_TOKEN", "WM_INTERNAL_TOKEN"),
    )
    ai_brain_url: str = "http://ai-brain:8070"
    supabase_url: str | None = None
    supabase_service_role_key: SecretStr | None = None
    otel_exporter_otlp_endpoint: str | None = None

    http_host: str = "0.0.0.0"  # noqa: S104 - container listens on all interfaces; NetworkPolicy restricts
    metrics_port: int = Field(default=9100, ge=0, le=65535)  # 0 = ephemeral (tests)

    # --- sharding --------------------------------------------------------------------------
    worker_index: int | None = Field(default=None, ge=0)
    worker_count: int = Field(default=1, ge=1, le=1024)
    shard_membership: MembershipMode = MembershipMode.STATIC
    heartbeat_interval_s: float = Field(default=5.0, gt=0)
    member_ttl_s: float = Field(default=20.0, gt=0)

    # --- config source ---------------------------------------------------------------------
    config_source: ConfigSourceKind = ConfigSourceKind.SUPABASE
    config_file: Path | None = None
    tenant_ids: Annotated[list[str], NoDecode] = Field(default_factory=list)
    config_refresh_s: float = Field(default=300.0, ge=10)

    # --- models ----------------------------------------------------------------------------
    models_file: Path = Path("/app/ml/models.yaml")
    models_dir: Path = Path("/models")
    # searched after models_dir; the image bakes the fetched third-party face weights into /app/models
    models_extra_dirs: Annotated[list[Path], NoDecode] = Field(default_factory=list)
    model_pins: dict[str, str] = Field(default_factory=dict)
    inference_backend: InferenceBackend = InferenceBackend.ONNX
    onnx_providers: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["TensorrtExecutionProvider", "CUDAExecutionProvider", "CPUExecutionProvider"]
    )
    trt_cache_dir: Path = Path("/var/lib/vision-worker/trt-cache")
    intra_op_threads: int = Field(default=2, ge=1, le=64)

    # --- scheduler -------------------------------------------------------------------------
    max_batch_size: int = Field(default=16, ge=1, le=256)
    batch_timeout_ms: int = Field(default=25, ge=1, le=1000)
    default_fps: float = Field(default=3.0, gt=0, le=30)
    priority_fps: float = Field(default=8.0, gt=0, le=30)
    oom_recover_after_batches: int = Field(default=200, ge=1)

    # --- intake ----------------------------------------------------------------------------
    mjpeg_width: int = Field(default=960, ge=160, le=3840)
    intake_connect_timeout_s: float = Field(default=5.0, gt=0)
    intake_read_timeout_s: float = Field(default=10.0, gt=0)
    intake_backoff_initial_s: float = Field(default=1.0, gt=0)
    intake_backoff_max_s: float = Field(default=60.0, gt=0)
    max_frame_bytes: int = Field(default=8 * 1024 * 1024, ge=1024)
    frame_ring_size: int = Field(default=48, ge=8, le=1000)

    # --- verification ----------------------------------------------------------------------
    verify_min_severity: Severity = Severity.MEDIUM
    verify_timeout_s: float = Field(default=8.0, gt=0, le=60)
    verify_max_frames: int = Field(default=8, ge=1, le=8)
    publish_rejected: bool = True
    verifier_breaker_failures: int = Field(default=5, ge=1)
    verifier_breaker_reset_s: float = Field(default=30.0, gt=0)

    # --- publishing / resilience -----------------------------------------------------------
    spool_dir: Path = Path("/var/lib/vision-worker/spool")
    spool_max_bytes: int = Field(default=512 * 1024 * 1024, ge=1024 * 1024)
    state_dir: Path = Path("/var/lib/vision-worker/state")
    event_schema_path: Path = Path("/app/contracts/schemas/event.detected.json")
    clip_pre_s: float = Field(default=10.0, ge=0, le=60)
    clip_post_s: float = Field(default=10.0, ge=0, le=60)
    snapshot_bucket: str = "snapshots"
    http_timeout_s: float = Field(default=10.0, gt=0)

    # --- alert hygiene (A05) ---------------------------------------------------------------
    rate_limit_per_camera_per_hour: int = Field(default=30, ge=1)
    storm_threshold: int = Field(default=12, ge=2)
    storm_window_s: float = Field(default=300.0, gt=0)
    storm_quiet_s: float = Field(default=300.0, gt=0)

    # --- misc ------------------------------------------------------------------------------
    tamper_check_interval_s: float = Field(default=5.0, gt=0)
    face_template_ttl_s: float = Field(default=3600.0, ge=60, le=86400)
    # JSON map {key_id: base64(32-byte AES-256 key)} for app-encrypted staff face templates.
    face_template_keys: SecretStr | None = None
    # key id new enrolment templates are encrypted with (default: the only key in the ring)
    face_template_active_key_id: str | None = None
    face_enrol_enabled: bool = True  # wm.cmd.face.enrol consumer (durable vision-worker-face-enrol)
    face_enrol_max_attempts: int = Field(default=5, ge=1, le=8)
    # Consented staff face models (YuNet + SFace, ml/models.yaml). CPU by default; "cuda"/"cuda_fp16"
    # need an OpenCV build with CUDA and fall back to CPU (warning) when no CUDA device is visible.
    face_dnn_target: str = Field(default="cpu", pattern=r"^(cpu|cuda|cuda_fp16)$")
    # global cosine threshold; None = the registry's face-sface thresholds.cosine_match (0.45)
    face_match_threshold: float | None = Field(default=None, ge=0.3, le=0.95)
    # when true, /readyz fails while the face models are missing or unverified (attendance sites)
    face_models_required: bool = False
    face_model_retry_s: float = Field(default=300.0, ge=5, le=86400)
    default_timezone: str = "Asia/Kolkata"
    shutdown_grace_s: float = Field(default=20.0, gt=0)
    feature_flags: dict[str, bool] = Field(default_factory=dict)

    # --- competitor backlog (contracts/additions/vision-worker.md §6) ---------------------
    quality_enabled: bool = True  # BL-20 image-quality health
    quality_interval_s: float = Field(default=300.0, ge=10, le=86400)
    suppression_hits_flush_s: float = Field(default=60.0, ge=5, le=3600)  # BL-05 audit counters
    learned_suppression_enabled: bool = True  # BL-05 (wm.cmd.suppression / wm.event.feedback)
    custom_rule_vlm_cap_paise: int = Field(default=5000, ge=0)  # BL-11 per-tenant daily default
    custom_rule_vlm_est_paise: int = Field(default=10, ge=1)  # reserved per call until settled
    pose_interval_s: float = Field(default=0.5, gt=0, le=10)  # body pose cadence per person
    rule_test_enabled: bool = True  # BL-11 test-on-clip worker (core NATS queue group)
    rule_test_timeout_s: float = Field(default=300.0, ge=10, le=1800)
    rule_test_max_inline_frames: int = Field(default=120, ge=1, le=600)
    rule_test_max_clip_bytes: int = Field(default=200 * 1024 * 1024, ge=1024 * 1024)
    clip_bucket: str = "clips"

    @field_validator("nats_url", "tenant_ids", "onnx_providers", "models_extra_dirs", mode="before")
    @classmethod
    def _csv(cls, v: Any) -> Any:
        return _split_csv(v)

    @field_validator("model_pins", "feature_flags", mode="before")
    @classmethod
    def _json_dict(cls, v: Any) -> Any:
        if isinstance(v, str):
            v = v.strip()
            return json.loads(v) if v else {}
        return v

    @field_validator("stream_gateway_url", "ai_brain_url", "supabase_url")
    @classmethod
    def _http_url(cls, v: str | None) -> str | None:
        if v is None:
            return v
        if not re.match(r"^https?://[^\s/]+", v):
            raise ValueError("must be an http(s) URL")
        return v.rstrip("/")

    @model_validator(mode="after")
    def _derive(self) -> Settings:
        if self.worker_index is None:
            self.worker_index = derive_worker_index(os.environ.get("HOSTNAME", ""))
        if self.shard_membership is MembershipMode.STATIC and self.worker_index >= self.worker_count:
            raise ValueError(f"worker_index {self.worker_index} must be < worker_count {self.worker_count}")
        if self.config_source is ConfigSourceKind.FILE and self.config_file is None:
            raise ValueError("WM_CONFIG_FILE is required when WM_CONFIG_SOURCE=file")
        if self.config_source is ConfigSourceKind.SUPABASE and (
            not self.supabase_url or self.supabase_service_role_key is None
        ):
            raise ValueError(
                "WM_SUPABASE_URL and WM_SUPABASE_SERVICE_ROLE_KEY are required for supabase config"
            )
        if self.env in ("staging", "prod") and (
            self.internal_api_token is None or len(self.internal_api_token.get_secret_value()) < 32
        ):
            raise ValueError("WM_INTERNAL_API_TOKEN (>= 32 chars) is required in staging/prod (R5)")
        if self.intake_backoff_initial_s > self.intake_backoff_max_s:
            raise ValueError("intake_backoff_initial_s must be <= intake_backoff_max_s")
        return self

    @property
    def index(self) -> int:
        assert self.worker_index is not None
        return self.worker_index

    def internal_headers(self) -> dict[str, str]:
        if self.internal_api_token is None or not self.internal_api_token.get_secret_value():
            return {}
        return {"Authorization": f"Bearer {self.internal_api_token.get_secret_value()}"}

    def flag(self, name: str, default: bool = False) -> bool:
        return self.feature_flags.get(name, default)


def derive_worker_index(hostname: str) -> int:
    """StatefulSet pods are named ``<name>-<ordinal>``; fall back to 0 for dev."""
    m = _ORDINAL_RE.search(hostname)
    return int(m.group(1)) if m else 0
