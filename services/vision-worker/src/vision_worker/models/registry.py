"""Model registry (ml/models.yaml): licence gate, sha256 integrity, version pinning, canary, rollback (A08).

Resolution order for (model name, tenant):
1. tenant pin (``rule/flags`` config from the gateway, e.g. after a one-click rollback)
2. global pin (``WM_MODEL_PINS``)
3. canary version if the tenant is in the canary cohort (explicit tenant list or hash percentage)
4. newest ``stable`` version
"""

from __future__ import annotations

import hashlib
import threading
from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator

# SPDX ids we accept for code *and* weights. Anything else (AGPL, GPL, CC-BY-NC, "research only"...)
# is rejected at load time and by ml/scripts/check_licences.py in CI.
PERMISSIVE_LICENCES = frozenset(
    {
        "Apache-2.0",
        "MIT",
        "BSD-2-Clause",
        "BSD-3-Clause",
        "ISC",
        "Zlib",
        "CC0-1.0",
        "CC-BY-4.0",
        "Proprietary-WatchMAN",
    }
)
FORBIDDEN_MARKERS = ("AGPL", "GPL", "NC", "NON-COMMERCIAL", "NONCOMMERCIAL", "RESEARCH", "SSPL", "CC-BY-SA")


class LicenceError(ValueError):
    pass


class IntegrityError(RuntimeError):
    """The artifact is unrecorded (sha256 TBD), tampered (size / sha256 mismatch) or escapes the dir."""


class ArtifactMissingError(IntegrityError, FileNotFoundError):
    """The registry entry is valid but its weights file is not present in any models directory."""


class ModelSpec(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    task: Literal[
        "detection", "classification", "ocr", "pose", "face_detection", "face_recognition", "embedding"
    ]
    family: str
    version: str = Field(pattern=r"^\d+\.\d+\.\d+([-+][0-9A-Za-z.]+)?$")
    licence: str
    weights_licence: str | None = None
    source: str = ""
    file: str
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$|^TBD$")
    input_size: tuple[int, int]  # (height, width)
    input_format: Literal["rgb_imagenet", "rgb_unit", "bgr_raw", "paddle_rec", "rgb_raw"] = "rgb_imagenet"
    output_format: Literal[
        "detr", "rtdetr_post", "multilabel", "ctc", "simcc", "yunet", "sface", "embedding"
    ] = "detr"
    classes: tuple[str, ...] = ()
    class_map: dict[str, str] = Field(default_factory=dict)  # model class -> canonical vocabulary
    status: Literal["stable", "canary", "shadow", "retired"] = "stable"
    canary_tenants: tuple[str, ...] = ()
    canary_percent: float = Field(default=0.0, ge=0, le=100)
    min_score: float = Field(default=0.3, ge=0, le=1)
    notes: str = ""
    # Third-party artifacts fetched by ml/scripts/fetch_models.py (commit-pinned URL, exact size).
    url: str | None = Field(default=None, pattern=r"^https://")
    size_bytes: int | None = Field(default=None, gt=0)
    licence_url: str | None = None
    embedding_dim: int | None = Field(default=None, gt=0)
    # Calibrated operating points of the artifact (e.g. YuNet score / NMS, SFace cosine thresholds).
    thresholds: dict[str, float] = Field(default_factory=dict)

    @field_validator("licence", "weights_licence")
    @classmethod
    def _permissive(cls, v: str | None) -> str | None:
        if v is None:
            return v
        check_licence(v)
        return v

    @property
    def key(self) -> str:
        return f"{self.name}@{self.version}"

    def canonical(self, cls_name: str) -> str:
        return self.class_map.get(cls_name, cls_name)


def check_licence(spdx: str) -> None:
    up = spdx.upper()
    if spdx in PERMISSIVE_LICENCES:
        return
    if any(m in up for m in FORBIDDEN_MARKERS):
        raise LicenceError(f"licence {spdx!r} is not permitted (AGPL/GPL/non-commercial)")
    raise LicenceError(f"licence {spdx!r} is not on the permissive allow-list")


def _semver_key(v: str) -> tuple[int, int, int, str]:
    core, _, rest = v.partition("-")
    core = core.split("+")[0]
    a, b, c = (int(x) for x in core.split("."))
    return (a, b, c, rest if rest else "~")  # release sorts after pre-release


def tenant_bucket(tenant_id: str, name: str) -> float:
    h = hashlib.sha256(f"{name}:{tenant_id}".encode()).digest()
    return int.from_bytes(h[:8], "big") / 2**64 * 100.0


class ModelRegistry:
    """``models_dir`` is the primary weights root (``WM_MODELS_DIR``, a read-only PVC in k8s);
    ``extra_dirs`` are searched after it (``WM_MODELS_EXTRA_DIRS``, e.g. ``/app/models`` with the
    third-party face weights baked into the image). Whatever directory a file is found in, its sha256
    must match the registry before it is loaded."""

    def __init__(
        self,
        specs: list[ModelSpec],
        models_dir: Path,
        global_pins: dict[str, str] | None = None,
        extra_dirs: list[Path] | None = None,
    ) -> None:
        self._by_name: dict[str, list[ModelSpec]] = {}
        for s in specs:
            self._by_name.setdefault(s.name, []).append(s)
        for lst in self._by_name.values():
            lst.sort(key=lambda s: _semver_key(s.version))
            keys = [s.version for s in lst]
            if len(keys) != len(set(keys)):
                raise ValueError(f"duplicate versions for model {lst[0].name}")
        self.models_dir = models_dir
        self.extra_dirs: list[Path] = list(extra_dirs or [])
        self._lock = threading.Lock()
        self.global_pins: dict[str, str] = dict(global_pins or {})
        self.tenant_pins: dict[str, dict[str, str]] = {}
        for name, ver in self.global_pins.items():
            self.get(name, ver)  # validate pins early

    @classmethod
    def from_yaml(
        cls,
        path: Path,
        models_dir: Path,
        global_pins: dict[str, str] | None = None,
        extra_dirs: list[Path] | None = None,
    ) -> ModelRegistry:
        data: Any = yaml.safe_load(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or "models" not in data:
            raise ValueError(f"{path}: expected a mapping with 'models'")
        specs = [ModelSpec(**m) for m in data["models"]]
        return cls(specs, models_dir, global_pins, extra_dirs)

    def names(self) -> list[str]:
        return sorted(self._by_name)

    def versions(self, name: str) -> list[ModelSpec]:
        return list(self._by_name.get(name, []))

    def get(self, name: str, version: str) -> ModelSpec:
        for s in self._by_name.get(name, []):
            if s.version == version:
                return s
        raise KeyError(f"model {name}@{version} not in registry")

    def resolve(self, name: str, tenant_id: str | None = None) -> ModelSpec:
        with self._lock:
            if tenant_id and name in self.tenant_pins.get(tenant_id, {}):
                return self.get(name, self.tenant_pins[tenant_id][name])
            if name in self.global_pins:
                return self.get(name, self.global_pins[name])
        specs = self._by_name.get(name)
        if not specs:
            raise KeyError(f"model {name} not in registry")
        if tenant_id:
            for s in reversed(specs):
                if s.status == "canary" and (
                    tenant_id in s.canary_tenants or tenant_bucket(tenant_id, name) < s.canary_percent
                ):
                    return s
        stable = [s for s in specs if s.status == "stable"]
        if not stable:
            raise KeyError(f"model {name} has no stable version")
        return stable[-1]

    def pin(self, name: str, version: str, tenant_id: str | None = None) -> None:
        self.get(name, version)
        with self._lock:
            if tenant_id:
                self.tenant_pins.setdefault(tenant_id, {})[name] = version
            else:
                self.global_pins[name] = version

    def set_tenant_pins(self, tenant_id: str, pins: dict[str, str]) -> None:
        for n, v in pins.items():
            self.get(n, v)
        with self._lock:
            self.tenant_pins[tenant_id] = dict(pins)

    def rollback(self, name: str, tenant_id: str | None = None) -> ModelSpec:
        """Pin to the newest stable version older than the one currently resolved."""
        current = self.resolve(name, tenant_id)
        older = [
            s
            for s in self._by_name[name]
            if s.status == "stable" and _semver_key(s.version) < _semver_key(current.version)
        ]
        if not older:
            raise KeyError(f"no older stable version of {name} to roll back to")
        target = older[-1]
        self.pin(name, target.version, tenant_id)
        return target

    def path_of(self, spec: ModelSpec) -> Path:
        """First existing candidate in ``models_dir`` then ``extra_dirs`` (else the primary path)."""
        candidates = []
        for root in [self.models_dir, *self.extra_dirs]:
            p = (root / spec.file).resolve()
            if root.resolve() not in p.parents:
                raise IntegrityError(f"model path escapes models dir: {spec.file}")
            candidates.append(p)
        return next((p for p in candidates if p.is_file()), candidates[0])

    def _precheck(self, spec: ModelSpec) -> Path:
        p = self.path_of(spec)
        if spec.sha256 == "TBD":
            raise IntegrityError(f"{spec.key}: sha256 not recorded; refusing to load")
        if not p.is_file():
            raise ArtifactMissingError(
                f"{spec.key}: weights not found at {spec.file} under "
                f"{', '.join(str(d) for d in [self.models_dir, *self.extra_dirs])} "
                "(fetch with ml/scripts/fetch_models.py)"
            )
        size = p.stat().st_size
        if spec.size_bytes is not None and size != spec.size_bytes:
            raise IntegrityError(f"{spec.key}: size mismatch ({size} != {spec.size_bytes} bytes)")
        return p

    def verified_path(self, spec: ModelSpec) -> Path:
        """Return the weights path after verifying its sha256 (never load an unverified artifact)."""
        p = self._precheck(spec)
        digest = sha256_file(p)
        if digest != spec.sha256:
            raise IntegrityError(f"{spec.key}: sha256 mismatch ({digest[:12]} != {spec.sha256[:12]})")
        return p

    def verified_bytes(self, spec: ModelSpec) -> bytes:
        """Read the artifact once and verify exactly those bytes: what is hashed is what is loaded
        (no window to swap the file between the check and the load)."""
        p = self._precheck(spec)
        data = p.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if digest != spec.sha256:
            raise IntegrityError(f"{spec.key}: sha256 mismatch ({digest[:12]} != {spec.sha256[:12]})")
        return data


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()
