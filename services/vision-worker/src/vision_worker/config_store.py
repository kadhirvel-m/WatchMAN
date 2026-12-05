"""Tenant / site / camera / zone / rule configuration: models, sources (Supabase PostgREST or file)
and validation. A config that fails validation never replaces the last known-good one (P13)."""

from __future__ import annotations

import asyncio
import contextlib
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Protocol

import httpx
import structlog
import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from vision_worker import metrics as m
from vision_worker.analytics import HeatmapConfig
from vision_worker.escrow import EscrowConfig
from vision_worker.face_crypto import TemplateDecryptError, decrypt_template
from vision_worker.geometry import Zone
from vision_worker.learned_suppression import SuppressionEntry
from vision_worker.models.faces import StaffTemplate
from vision_worker.plates import parse_plate
from vision_worker.rules.base import CameraContext, RuleConfig
from vision_worker.schedules import ALWAYS, DEFAULT_TZ, DayNightConfig, Schedule, tz

log = structlog.get_logger(__name__)


class ConfigError(ValueError):
    pass


class CameraConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    tenant_id: str
    site_id: str
    name: str = ""
    enabled: bool = True
    role: str = Field(default="general", pattern="^(general|counter|anpr|dock|entrance|safety)$")
    fps: float | None = Field(default=None, gt=0, le=15)
    priority: int | None = Field(default=None, ge=0, le=10)
    zones: list[Zone] = Field(default_factory=list)
    rules: list[RuleConfig] = Field(default_factory=list)
    day_night: DayNightConfig = Field(default_factory=DayNightConfig)
    detector: str = "detector-general"
    # --- competitor backlog (contracts/additions/vision-worker.md §5) ---
    heatmap: HeatmapConfig = Field(default_factory=HeatmapConfig)  # BL-19 (off by default)
    escrow: EscrowConfig = Field(default_factory=EscrowConfig)  # BL-01 (active only while armed)
    quality_enabled: bool = True  # BL-20
    reference_snapshot_key: str | None = Field(default=None, max_length=512)  # V05 / BL-20 view reference

    @model_validator(mode="after")
    def _unique(self) -> CameraConfig:
        ids = [z.id for z in self.zones]
        if len(ids) != len(set(ids)):
            raise ValueError(f"camera {self.id}: duplicate zone ids")
        rids = [r.rule_id for r in self.rules]
        if len(rids) != len(set(rids)):
            raise ValueError(f"camera {self.id}: duplicate rule configs")
        return self

    @property
    def effective_priority(self) -> int:
        if self.priority is not None:
            return self.priority
        return 5 if self.role in ("counter", "anpr") else 0


class SiteConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    timezone: str = DEFAULT_TZ
    business_hours: Schedule = ALWAYS
    schedules: dict[str, Schedule] = Field(default_factory=dict)
    expected_plates: list[str] | None = None
    # BL-24: dock zone id (or zone group) -> {shipment_ref, lr_number, ...} currently assigned.
    dock_assignments: dict[str, dict[str, str]] = Field(default_factory=dict)
    # BL-23: normalised plate -> expected seal number (ERP / TMS import).
    expected_seals: dict[str, str] = Field(default_factory=dict)

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v: str) -> str:
        tz(v)
        return v

    @field_validator("expected_plates")
    @classmethod
    def _plates(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        out = []
        for p in v:
            parsed = parse_plate(p, max_corrections=0)
            out.append(parsed.text if parsed else p.upper().replace(" ", ""))
        return out


class TenantConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")

    tenant_id: str
    version: int = 0
    flags: dict[str, bool] = Field(default_factory=dict)
    model_pins: dict[str, str] = Field(default_factory=dict)
    sites: dict[str, SiteConfig] = Field(default_factory=dict)
    cameras: list[CameraConfig] = Field(default_factory=list)
    # BL-05 learned suppressions (``suppression_rules`` rows). ``None`` = not loaded this time
    # (table missing / transient error): workers keep the entries they already have.
    suppressions: list[SuppressionEntry] | None = None
    # BL-11 per-tenant daily cap for custom-rule VLM checks (paise); None = service default.
    custom_rule_vlm_cap_paise: int | None = Field(default=None, ge=0)
    # Per-tenant SFace cosine threshold (feature flag ``face_match_threshold``, value {"value": 0.5});
    # None = service default. The gallery clamps it to the registry bounds [0.363, 0.8].
    face_match_threshold: float | None = Field(default=None, ge=0, le=1)

    @model_validator(mode="after")
    def _refs(self) -> TenantConfig:
        for c in self.cameras:
            if c.tenant_id != self.tenant_id:
                raise ValueError(f"camera {c.id} belongs to another tenant")  # P05 defence in depth
            if c.site_id not in self.sites:
                raise ValueError(f"camera {c.id}: unknown site {c.site_id}")
        for e in self.suppressions or []:
            if e.tenant_id != self.tenant_id:
                raise ValueError(f"suppression {e.id} belongs to another tenant")  # P05
        return self

    @property
    def appearance_search(self) -> bool:
        """BL-15 opt-in (tenant feature flag ``appearance_search``)."""
        return bool(self.flags.get("appearance_search", False))

    def suppressions_for(self, camera_id: str) -> list[SuppressionEntry] | None:
        if self.suppressions is None:
            return None
        return [e for e in self.suppressions if e.camera_id == camera_id]

    def context_for(self, cam: CameraConfig, sightings: Any | None = None) -> CameraContext:
        site = self.sites[cam.site_id]
        ctx = CameraContext(
            tenant_id=self.tenant_id,
            site_id=cam.site_id,
            camera_id=cam.id,
            name=cam.name,
            zones={z.id: z for z in cam.zones},
            schedule=site.business_hours,
            schedules=site.schedules,
            timezone=site.timezone,
            flags=dict(self.flags),
            expected_plates=frozenset(site.expected_plates) if site.expected_plates is not None else None,
            dock_refs=dict(site.dock_assignments),
            expected_seals=dict(site.expected_seals),
        )
        if sightings is not None:
            ctx.gate_sightings = sightings
        return ctx


class ConfigSource(Protocol):
    async def tenant_ids(self) -> list[str]: ...

    async def load_tenant(self, tenant_id: str) -> TenantConfig: ...

    async def staff_templates(self, tenant_id: str) -> list[StaffTemplate]: ...


def validate_tenant(raw: dict[str, Any]) -> TenantConfig:
    try:
        cfg = TenantConfig.model_validate(raw)
    except ValidationError as e:
        raise ConfigError(str(e)) from e
    # instantiate every rule once to surface threshold / zone errors before swapping (P13)
    from vision_worker.rules.engine import build_rules

    errors = []
    for cam in cfg.cameras:
        try:
            build_rules(cfg.context_for(cam), cam.rules)
        except ValueError as e:
            errors.append(f"camera {cam.id}: {e}")
    if errors:
        raise ConfigError("; ".join(errors))
    return cfg


class FileConfigSource:
    """YAML/JSON file: ``{tenants: [TenantConfig...], staff_templates: {tenant: [...]}}``."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def _read(self) -> dict[str, Any]:
        text = self.path.read_text(encoding="utf-8")
        data = json.loads(text) if self.path.suffix == ".json" else yaml.safe_load(text)
        if not isinstance(data, dict):
            raise ConfigError("config file must be a mapping")
        return data

    async def tenant_ids(self) -> list[str]:
        data = await asyncio.to_thread(self._read)
        return [str(t["tenant_id"]) for t in data.get("tenants", [])]

    async def load_tenant(self, tenant_id: str) -> TenantConfig:
        data = await asyncio.to_thread(self._read)
        for t in data.get("tenants", []):
            if str(t.get("tenant_id")) == tenant_id:
                return validate_tenant(t)
        raise ConfigError(f"tenant {tenant_id} not found")

    async def staff_templates(self, tenant_id: str) -> list[StaffTemplate]:
        data = await asyncio.to_thread(self._read)
        rows = (data.get("staff_templates") or {}).get(tenant_id, [])
        return [
            StaffTemplate.from_raw(r["staff_id"], r["embedding"])
            for r in rows
            if r.get("consent_active", True)
        ]


def _valid_suppressions(tenant_id: str, rows: list[dict[str, Any]] | None) -> list[dict[str, Any]] | None:
    """``suppression_rules`` rows that validate; a bad row is skipped (logged), never the whole
    tenant config (contracts §6: uuid ids, ``region`` jsonb [x1,y1,x2,y2] or {x1..y2}, exemplars
    as float arrays or ``{embedding: [...]}`` objects)."""
    if rows is None:
        return None
    out: list[dict[str, Any]] = []
    for r in rows:
        if not isinstance(r, dict):
            continue
        try:
            e = SuppressionEntry.model_validate({**r, "tenant_id": str(r.get("tenant_id") or tenant_id)})
        except (ValueError, TypeError, KeyError) as err:
            log.warning("suppression_row_skipped", id=str(r.get("id")), error=str(err)[:300])
            continue
        out.append(e.model_dump())
    return out


class SupabaseConfigSource:
    """Reads configuration through PostgREST with the service role (cluster-internal).

    Assumed tables/columns (``supabase/migrations`` is owned by another agent; see README):
    tenants(id,status) · sites(id,tenant_id,timezone,business_hours jsonb,schedules jsonb) ·
    cameras(id,tenant_id,site_id,name,enabled,role,analysis_fps,priority,day_night jsonb,detector) ·
    zones(id,tenant_id,camera_id,name,kind,group_key,polygon jsonb,in_direction) ·
    rule_configs(tenant_id,camera_id,rule_id,enabled,zone_ids,schedule_id,schedule_mode,severity,
    cooldown_s,thresholds jsonb,profile_thresholds jsonb,verification,on_verifier_unavailable,version) ·
    feature_flags(tenant_id,key,enabled,value) · model pins via feature_flags key
    ``model_pin:<name>`` with ``value = {"version": "..."}`` (R6) ·
    erp_records(tenant_id,site_id,record_type,vehicle_number,scheduled_at,occurred_at,data) ·
    RPC (service role only, R6)
    ``vision_staff_face_templates(p_tenant_id)`` -> [{staff_id, embedding (base64 AES-256-GCM
    ciphertext), consent_active, key_id, nonce, algo, encrypted, model, template_id}], decrypted with
    ``WM_FACE_TEMPLATE_KEYS`` (see :mod:`vision_worker.face_crypto`).
    """

    def __init__(
        self,
        base_url: str,
        service_key: str,
        client: httpx.AsyncClient,
        allow: list[str] | None,
        face_keys: dict[str, bytes] | None = None,
    ) -> None:
        self._face_keys = dict(face_keys or {})
        self._base = base_url.rstrip("/") + "/rest/v1"
        self._client = client
        self._headers = {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Accept": "application/json",
        }
        self._allow = allow or []

    async def _get(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        last: Exception | None = None
        for attempt in range(3):
            try:
                r = await self._client.get(f"{self._base}/{table}", params=params, headers=self._headers)
                r.raise_for_status()
                data = r.json()
                if not isinstance(data, list):
                    raise ConfigError(f"{table}: expected array")
                return data
            except (httpx.HTTPError, ValueError) as e:
                last = e
                await asyncio.sleep(0.5 * 2**attempt)
        raise ConfigError(f"{table}: {last}")

    async def tenant_ids(self) -> list[str]:
        if self._allow:
            return list(self._allow)
        rows = await self._get("tenants", {"select": "id", "status": "in.(active,trial,grace)"})
        return [str(r["id"]) for r in rows]

    async def load_tenant(self, tenant_id: str) -> TenantConfig:
        q = {"tenant_id": f"eq.{tenant_id}"}
        sites, cams, zones, rules, flags = await asyncio.gather(
            self._get("sites", {**q, "select": "id,timezone,business_hours,schedules"}),
            self._get(
                "cameras",
                {
                    **q,
                    "enabled": "eq.true",
                    "select": "id,site_id,name,role,analysis_fps,priority,day_night,detector,"
                    "heatmap,escrow,reference_snapshot_key",
                },
            ),
            self._get("zones", {**q, "select": "id,camera_id,name,kind,group_key,polygon,in_direction"}),
            self._get("rule_configs", {**q, "select": "*"}),
            self._get("feature_flags", {**q, "select": "*"}),
        )
        since = (datetime.now(UTC) - timedelta(hours=24)).isoformat()
        try:
            erp = await self._get(
                "erp_records",
                {
                    **q,
                    # v1.2.1 (contracts §6): the table is erp_records(record_type, scheduled_at,
                    # occurred_at); trips/LRs/dock schedules expected in the last 24 h or later.
                    "record_type": "in.(trip,lr,dock_schedule)",
                    "or": f"(scheduled_at.gte.{since},occurred_at.gte.{since})",
                    "select": "site_id,record_type,vehicle_number,document_number,scheduled_at,"
                    "occurred_at,data",
                    "limit": "5000",
                },
            )
        except ConfigError:
            erp = []  # ERP integration optional; unknown-vehicle rule then stays silent
        plates: dict[str, list[str]] = {}
        seals: dict[str, dict[str, str]] = {}
        for r in erp:
            if r.get("vehicle_number") and r.get("site_id"):
                plates.setdefault(str(r["site_id"]), []).append(str(r["vehicle_number"]))
                raw_data = r.get("data")
                data: dict[str, Any] = raw_data if isinstance(raw_data, dict) else {}
                seal = r.get("seal_number") or data.get("seal_number")
                if seal:
                    pp = parse_plate(str(r["vehicle_number"]), max_corrections=0)
                    key = pp.text if pp else str(r["vehicle_number"]).upper().replace(" ", "")
                    seals.setdefault(str(r["site_id"]), {})[key] = str(seal)
        suppressions = _valid_suppressions(
            tenant_id, await self._optional("suppression_rules", {**q, "status": "eq.active", "select": "*"})
        )
        docks: dict[str, dict[str, dict[str, str]]] = {}
        for d in (
            await self._optional(
                "dock_assignments",
                {**q, "active": "eq.true", "select": "site_id,dock_key,shipment_ref,lr_number"},
            )
            or []
        ):
            ref = {k: str(d[k]) for k in ("shipment_ref", "lr_number") if d.get(k)}
            docks.setdefault(str(d.get("site_id")), {})[str(d.get("dock_key"))] = ref
        raw_flags = {str(f["key"]): bool(f["enabled"]) for f in flags}
        pins = {k.split(":", 1)[1]: v for k, v in _pin_flags(flags).items()}
        raw = {
            "tenant_id": tenant_id,
            "version": max([int(r.get("version") or 0) for r in rules] or [0]),
            "flags": {k: v for k, v in raw_flags.items() if not k.startswith("model_pin:")},
            "model_pins": pins,
            "sites": {
                str(s["id"]): {
                    "id": str(s["id"]),
                    "timezone": s.get("timezone") or DEFAULT_TZ,
                    "business_hours": s.get("business_hours") or ALWAYS.model_dump(),
                    "schedules": s.get("schedules") or {},
                    "expected_plates": plates.get(str(s["id"])),
                    "dock_assignments": docks.get(str(s["id"]), {}),
                    "expected_seals": seals.get(str(s["id"]), {}),
                }
                for s in sites
            },
            "cameras": [
                {
                    "id": str(c["id"]),
                    "tenant_id": tenant_id,
                    "site_id": str(c["site_id"]),
                    "name": c.get("name") or "",
                    "role": c.get("role") or "general",
                    "fps": c.get("analysis_fps"),
                    "priority": c.get("priority"),
                    "day_night": c.get("day_night") or {},
                    "detector": c.get("detector") or "detector-general",
                    "zones": [
                        {
                            "id": str(z["id"]),
                            "name": z.get("name") or "",
                            "kind": z.get("kind") or "generic",
                            "group": z.get("group_key"),
                            "polygon": z["polygon"],
                            "in_direction": z.get("in_direction") or 1,
                        }
                        for z in zones
                        if str(z.get("camera_id")) == str(c["id"])
                    ],
                    "rules": [r for r in rules if str(r.get("camera_id")) == str(c["id"])],
                    "heatmap": c.get("heatmap") or {},
                    "escrow": c.get("escrow") or {},
                    "reference_snapshot_key": c.get("reference_snapshot_key"),
                }
                for c in cams
            ],
            "suppressions": suppressions,
            "custom_rule_vlm_cap_paise": _flag_int(flags, "custom_rule_vlm_cap_paise"),
            "face_match_threshold": _flag_float(flags, "face_match_threshold"),
        }
        return validate_tenant(raw)

    async def _optional(self, table: str, params: dict[str, str]) -> list[dict[str, Any]] | None:
        """Backlog tables may not exist yet in every environment: absent / failing => ``None``."""
        try:
            r = await self._client.get(f"{self._base}/{table}", params=params, headers=self._headers)
            r.raise_for_status()
            data = r.json()
            return data if isinstance(data, list) else None
        except (httpx.HTTPError, ValueError) as e:
            log.warning("optional_table_unavailable", table=table, error=str(e)[:200])
            return None

    async def staff_templates(self, tenant_id: str) -> list[StaffTemplate]:
        r = await self._client.post(
            f"{self._base}/rpc/vision_staff_face_templates",
            json={"p_tenant_id": tenant_id},
            headers=self._headers,
        )
        r.raise_for_status()
        rows = r.json()
        if not isinstance(rows, list):
            raise ConfigError("vision_staff_face_templates: expected array")
        return templates_from_rows(tenant_id, rows, self._face_keys)


def templates_from_rows(
    tenant_id: str, rows: list[dict[str, Any]], keys: dict[str, bytes]
) -> list[StaffTemplate]:
    """Decrypt RPC rows into templates. Rows without active consent, or that fail decryption /
    validation, are skipped and counted; they are never loaded (P10)."""
    out: list[StaffTemplate] = []
    for row in rows:
        if not isinstance(row, dict) or not row.get("consent_active", False):
            continue  # P10: withdrawn consent => template never used
        try:
            emb = decrypt_template(row, keys)
            out.append(StaffTemplate.from_raw(str(row["staff_id"]), emb.tolist()))
        except TemplateDecryptError as e:
            m.FACE_TEMPLATES_REJECTED.labels(reason="decrypt").inc()
            log.error(
                "face_template_decrypt_failed_skipped",
                tenant_id=tenant_id,
                template_id=str(row.get("template_id")),
                key_id=str(row.get("key_id")),
                error=str(e),
            )
        except (ValueError, KeyError):
            m.FACE_TEMPLATES_REJECTED.labels(reason="invalid").inc()
            log.warning(
                "invalid_face_template_skipped", tenant_id=tenant_id, template_id=str(row.get("template_id"))
            )
    return out


def _flag_int(flags: list[dict[str, Any]], key: str) -> int | None:
    for f in flags:
        if str(f.get("key")) == key and f.get("enabled") is not False:
            val = f.get("value")
            if isinstance(val, dict):
                val = val.get("value")
            if isinstance(val, int | float | str) and str(val).strip().lstrip("-").isdigit():
                return int(val)
    return None


def _flag_float(flags: list[dict[str, Any]], key: str) -> float | None:
    """Enabled ``feature_flags`` row ``{key, value: 0.5 | "0.5" | {"value": 0.5}}`` -> 0.5 (0..1)."""
    for f in flags:
        if str(f.get("key")) == key and f.get("enabled") is not False:
            val = f.get("value")
            if isinstance(val, dict):
                val = val.get("value")
            if isinstance(val, bool) or not isinstance(val, int | float | str):
                return None
            try:
                x = float(val)
            except ValueError:
                return None
            return x if 0.0 <= x <= 1.0 else None
    return None


def _pin_flags(flags: list[dict[str, Any]]) -> dict[str, str]:
    """``feature_flags`` rows ``{key:"model_pin:detector-general", enabled:true,
    value:{"version":"1.2.0"}}`` (R6) -> ``{"model_pin:detector-general": "1.2.0"}``.

    Disabled rows are ignored (rollback = disable the pin). A legacy bare-string value is accepted.
    """
    out: dict[str, str] = {}
    for f in flags:
        key = str(f.get("key", ""))
        if not key.startswith("model_pin:") or f.get("enabled") is False:
            continue
        val = f.get("value")
        if isinstance(val, str) and val.lstrip().startswith("{"):
            with contextlib.suppress(ValueError):
                val = json.loads(val)
        version = val.get("version") if isinstance(val, dict) else val
        if isinstance(version, str | int | float) and str(version).strip():
            out[key] = str(version).strip()
        else:
            log.warning("model_pin_without_version_ignored", key=key)
    return out
