"""Service configuration loaded from ``WM_*`` environment variables (validated at startup)."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="WM_", extra="ignore", case_sensitive=False)

    # --- service -------------------------------------------------------------------------
    env: Literal["dev", "test", "staging", "prod"] = "dev"
    service_name: str = "ai-brain"
    http_host: str = "0.0.0.0"  # noqa: S104 - container listens on all interfaces behind NetworkPolicy
    http_port: int = Field(default=8070, ge=1, le=65535)
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    otel_exporter_otlp_endpoint: str | None = None
    default_timezone: str = "Asia/Kolkata"
    shutdown_grace_s: float = Field(default=20.0, gt=0, le=120)

    # --- infra ---------------------------------------------------------------------------
    nats_url: str | None = None
    # Dev only: create missing durables with the infra/nats definition (R1). Refused in staging/prod.
    nats_auto_create: bool = False
    database_url: SecretStr | None = None
    db_pool_min: int = Field(default=1, ge=0, le=50)
    db_pool_max: int = Field(default=10, ge=1, le=100)
    supabase_url: str | None = None
    supabase_service_role_key: SecretStr | None = None
    storage_bucket_assistant: str = "assistant"
    gateway_url: str = "http://gateway:8080"
    media_fetch_url_template: str | None = Field(
        default=None,
        description="URL template to download WhatsApp media by id (R4). Default: "
        "<WM_GATEWAY_URL>/internal/v1/whatsapp/media/{media_id}",
    )
    # R4: Bearer for the gateway media endpoint (sent with X-WM-Tenant-Id).
    media_fetch_token: SecretStr | None = None

    # --- auth ----------------------------------------------------------------------------
    internal_api_token: SecretStr | None = None
    admin_api_token: SecretStr | None = None
    jwt_secret: SecretStr | None = None
    jwt_audience: str | None = "authenticated"
    api_key_pepper: SecretStr | None = None

    # --- AI providers ---------------------------------------------------------------------
    vertex_project: str | None = None
    vertex_region: str = "asia-south1"
    google_application_credentials: str | None = None
    anthropic_api_key: SecretStr | None = None
    anthropic_base_url: str = "https://api.anthropic.com"
    anthropic_vertex_region: str = "global"
    openai_api_key: SecretStr | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    azure_openai_endpoint: str | None = None
    azure_openai_api_key: SecretStr | None = None
    azure_openai_api_version: str = "2024-10-21"
    aws_region: str = "ap-south-1"
    aws_access_key_id: SecretStr | None = None
    aws_secret_access_key: SecretStr | None = None
    aws_session_token: SecretStr | None = None
    selfhosted_base_url: str | None = None
    selfhosted_api_key: SecretStr | None = None
    selfhosted_embed_dim: int = 768
    selfhosted_model: str = "qwen2.5-vl-7b-instruct"
    selfhosted_embed_model: str = "multilingual-e5-base"
    azure_openai_deployment: str = "gpt-4.1-mini"
    bedrock_model: str = "anthropic.claude-opus-5-5"
    sarvam_api_key: SecretStr | None = None
    sarvam_base_url: str = "https://api.sarvam.ai"
    enable_fake_provider: bool = Field(
        default=False,
        description="Register the deterministic FakeLLM (tests/evals/dev only; refused in prod)",
    )
    usd_inr: float = Field(default=88.0, gt=0)

    # --- budgets / guardrails ---------------------------------------------------------------
    tenant_daily_budget_paise: int = Field(default=50_000, ge=0)  # Rs 500/day default
    budget_warn_ratio: float = Field(default=0.8, gt=0, le=1)
    agent_max_steps: int = Field(default=6, ge=1, le=12)
    agent_max_cost_paise: int = Field(default=300, ge=1)
    agent_timeout_s: float = Field(default=40.0, gt=1, le=120)
    user_rate_per_min: int = Field(default=8, ge=1)
    user_rate_per_day: int = Field(default=150, ge=1)
    # local = per replica; nats = shared across replicas in a JetStream KV bucket (falls back to local)
    rate_limit_backend: Literal["local", "nats"] = "local"
    rate_limit_kv_bucket: str = Field(default="WM_RATELIMIT", pattern=r"^[A-Za-z0-9_-]{1,64}$")
    voice_max_seconds: float = Field(default=120.0, gt=0, le=600)
    voice_max_bytes: int = Field(default=5_000_000, gt=0)
    tts_reply_for_voice: bool = True
    clip_wait_timeout_s: float = Field(default=45.0, gt=0, le=300)
    clip_max_seconds: int = Field(default=60, ge=5, le=120)
    history_turns: int = Field(default=6, ge=0, le=30)

    # --- verify -----------------------------------------------------------------------------
    verify_latency_budget_ms: int = Field(default=8000, ge=500, le=60_000)
    verify_max_frames: int = Field(default=8, ge=1, le=8)
    verify_max_frame_bytes: int = Field(default=1_500_000, gt=0)

    # --- scheduler --------------------------------------------------------------------------
    scheduler_enabled: bool = True
    daily_summary_hhmm: str = "21:00"
    weekly_report_hhmm: str = "09:00"
    weekly_report_weekday: int = Field(default=0, ge=0, le=6)  # Monday

    report_charts: bool = True  # PNG chart image with the WhatsApp digest

    # --- backlog features (contracts/additions/ai-brain.md) ------------------------------------
    controls_enabled: bool = True  # BL-04 WhatsApp buttons + chat commands
    # Bearer for the gateway control endpoint POST /internal/v1/actions (falls back to the internal token)
    gateway_action_token: SecretStr | None = None
    gateway_action_timeout_s: float = Field(default=8.0, gt=0, le=60)
    duty_scheduler_enabled: bool = True  # BL-22 watchman checks, BL-07 closing checklist
    prompt_rule_vlm_daily_cap_paise: int = Field(default=3000, ge=0)  # BL-11, Rs 30/tenant/day
    prompt_rule_vlm_call_paise: int = Field(default=12, ge=1)
    prompt_rule_shadow_hours: int = Field(default=24, ge=0, le=168)

    @field_validator("daily_summary_hhmm", "weekly_report_hhmm")
    @classmethod
    def _hhmm(cls, v: str) -> str:
        hh, _, mm = v.partition(":")
        if not (hh.isdigit() and mm.isdigit() and 0 <= int(hh) < 24 and 0 <= int(mm) < 60):
            raise ValueError("expected HH:MM")
        return v

    @property
    def media_url_template(self) -> str:
        return self.media_fetch_url_template or (
            self.gateway_url.rstrip("/") + "/internal/v1/whatsapp/media/{media_id}"
        )

    @model_validator(mode="after")
    def _prod_requirements(self) -> Settings:
        if self.env in ("prod", "staging"):
            missing = [
                name
                for name, val in (
                    ("WM_DATABASE_URL", self.database_url),
                    ("WM_NATS_URL", self.nats_url),
                    ("WM_INTERNAL_API_TOKEN", self.internal_api_token),
                    ("WM_ADMIN_API_TOKEN", self.admin_api_token),
                    ("WM_JWT_SECRET", self.jwt_secret),
                    ("WM_MEDIA_FETCH_TOKEN", self.media_fetch_token),
                )
                if val is None or (isinstance(val, str) and not val.strip())
            ]
            if missing:
                raise ValueError(f"missing required settings for {self.env}: {', '.join(missing)}")
            if self.enable_fake_provider:
                raise ValueError("WM_ENABLE_FAKE_PROVIDER must be false in staging/prod")
            if self.nats_auto_create:
                raise ValueError("WM_NATS_AUTO_CREATE must be false in staging/prod (R1)")
        for name in ("internal_api_token", "admin_api_token", "jwt_secret"):
            val = getattr(self, name)
            if val is not None and len(val.get_secret_value()) < 16:
                raise ValueError(f"WM_{name.upper()} must be at least 16 characters")
        return self


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
