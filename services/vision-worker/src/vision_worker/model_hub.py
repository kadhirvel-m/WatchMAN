"""Loads and caches models per resolved version (canary / pin aware) for the pipeline."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import structlog

from vision_worker import metrics as m
from vision_worker.appearance import AppearanceEmbedder, HistogramEmbedder, OnnxAppearanceEmbedder
from vision_worker.models.detector import Detector, FakeDetector, OnnxDetector
from vision_worker.models.faces import FaceEngine, FaceModelParams, OpenCVFaceEngine
from vision_worker.models.onnx_backend import OnnxSession
from vision_worker.models.registry import ArtifactMissingError, IntegrityError, ModelRegistry, ModelSpec
from vision_worker.models.secondary import (
    AttributeClassifier,
    OnnxAttributeClassifier,
    OnnxPlateReader,
    OnnxRTMPose,
    PlateReader,
    PoseEstimator,
)

log = structlog.get_logger(__name__)

# secondary capability -> registry model name
SECONDARY_MODELS = {
    "face_cover": "attr-face-cover",
    "ppe": "attr-ppe",
    "phone": "attr-phone",
    "plate": "plate-ocr",
    "pose": "pose-rtmpose",
    "body_pose": "pose-rtmpose",  # same network, run on every person in rule zones (fall, smoking)
    "smoking": "attr-smoking",  # BL-27
    "shutter": "attr-shutter-state",  # BL-07 / BL-30 learned override of the CPU heuristic
    "seal_ocr": "seal-ocr",  # BL-23
}
ATTRIBUTE_CAPABILITIES = ("face_cover", "ppe", "phone", "smoking", "shutter")
OCR_CAPABILITIES = ("plate", "seal_ocr")
POSE_CAPABILITIES = ("pose", "body_pose")
APPEARANCE_MODEL = "reid-appearance"  # BL-15 (optional; CPU histogram descriptor otherwise)


@dataclass
class FakeModels:
    """Injected in tests / ``WM_INFERENCE_BACKEND=fake`` runs."""

    detector: Detector = field(default_factory=FakeDetector)
    attributes: dict[str, AttributeClassifier] = field(default_factory=dict)
    plate: PlateReader | None = None
    pose: PoseEstimator | None = None
    face: FaceEngine | None = None
    seal: PlateReader | None = None
    appearance: AppearanceEmbedder | None = field(default_factory=HistogramEmbedder)


class ModelHub:
    def __init__(
        self,
        registry: ModelRegistry | None,
        providers: list[str] | None = None,
        trt_cache_dir: Any = None,
        intra_op_threads: int = 2,
        fakes: FakeModels | None = None,
        face_target: str = "cpu",
        face_retry_s: float = 300.0,
    ) -> None:
        if registry is None and fakes is None:
            raise ValueError("either a registry or fake models are required")
        self.registry = registry
        self.fakes = fakes
        self._providers = providers or ["CPUExecutionProvider"]
        self._trt = trt_cache_dir
        self._threads = intra_op_threads
        self._cache: dict[str, Any] = {}
        self._lock = threading.Lock()
        self._warned: set[str] = set()
        self._face_target = face_target
        self._face_retry_s = face_retry_s
        self._face_failed: dict[str, tuple[float, str, str]] = {}  # key -> (monotonic, reason, error)
        self._face_status: dict[str, Any] = {"status": "not_loaded"}

    # -------------------------------------------------------------- resolution
    def detector_key(self, name: str, tenant_id: str) -> str:
        if self.fakes is not None:
            return f"{self.fakes.detector.name}@{self.fakes.detector.version}"
        assert self.registry is not None
        return self.registry.resolve(name, tenant_id).key

    def detector_for(self, key: str) -> Detector:
        if self.fakes is not None:
            return self.fakes.detector
        return self._load(key, OnnxDetector)  # type: ignore[no-any-return]

    def secondary(self, capability: str, tenant_id: str) -> Any | None:
        if self.fakes is not None:
            if capability in ATTRIBUTE_CAPABILITIES:
                return self.fakes.attributes.get(capability)
            return {
                "plate": self.fakes.plate,
                "pose": self.fakes.pose,
                "body_pose": self.fakes.pose,
                "seal_ocr": self.fakes.seal,
            }.get(capability)
        assert self.registry is not None
        name = SECONDARY_MODELS.get(capability)
        if name is None or name not in self.registry.names():
            return None
        try:
            key = self.registry.resolve(name, tenant_id).key
        except KeyError:
            return None
        factories: dict[str, Callable[[ModelSpec, OnnxSession], Any]] = {
            "plate": OnnxPlateReader,
            "seal_ocr": OnnxPlateReader,
            "pose": OnnxRTMPose,
            "body_pose": OnnxRTMPose,
        }
        try:
            return self._load(key, factories.get(capability, OnnxAttributeClassifier))
        except Exception as e:  # optional backlog models: a missing / unverified artifact disables them
            if capability in ("plate", "pose", "face_cover", "ppe", "phone"):
                raise
            self._warn_once(
                f"secondary:{capability}", "optional_model_unavailable", capability=capability, error=str(e)
            )
            return None

    def appearance_embedder(self, tenant_id: str) -> AppearanceEmbedder:
        """ONNX re-id embedder when registered and verified, else the CPU histogram descriptor."""
        if self.fakes is not None:
            return self.fakes.appearance or HistogramEmbedder()
        assert self.registry is not None
        if APPEARANCE_MODEL in self.registry.names():
            try:
                key = self.registry.resolve(APPEARANCE_MODEL, tenant_id).key
                return self._load(key, OnnxAppearanceEmbedder)  # type: ignore[no-any-return]
            except Exception as e:
                self._warn_once("appearance", "appearance_model_unavailable_using_histogram", error=str(e))
        return HistogramEmbedder()

    def _warn_once(self, key: str, event: str, **kw: Any) -> None:
        if key not in self._warned:
            self._warned.add(key)
            log.warning(event, **kw)

    def face_engine(self, tenant_id: str | None) -> FaceEngine | None:
        """YuNet + SFace for the tenant's resolved versions, or ``None`` when they are not registered or
        their weights are missing / unverified (refused: never loaded). A failure is cached for
        ``face_retry_s`` so frames do not re-hash 38 MB each time; fixing the volume recovers without a
        restart. ``tenant_id=None`` resolves the stable versions (startup check)."""
        if self.fakes is not None:
            return self.fakes.face
        assert self.registry is not None
        try:
            det = self.registry.resolve("face-yunet", tenant_id)
            rec = self.registry.resolve("face-sface", tenant_id)
        except KeyError:
            return None
        key = f"{det.key}+{rec.key}"
        with self._lock:
            if key in self._cache:
                return self._cache[key]  # type: ignore[no-any-return]
            failed = self._face_failed.get(key)
            if failed is not None and time.monotonic() - failed[0] < self._face_retry_s:
                return None
            try:
                params = FaceModelParams.from_thresholds(det.thresholds, rec.thresholds)
                engine = OpenCVFaceEngine(
                    self.registry.verified_bytes(det),
                    self.registry.verified_bytes(rec),
                    params,
                    target=self._face_target,
                )
            except Exception as e:
                reason, name = _integrity_reason(e), _failed_model(e, det, rec)
                m.MODEL_INTEGRITY_FAILURES.labels(name=name, reason=reason).inc()
                m.FACE_MODELS_READY.set(0)
                if failed is None or failed[1] != reason:
                    log.error("face_models_unavailable", models=key, reason=reason, error=str(e)[:300])
                err = str(e)[:300]
                self._face_failed[key] = (time.monotonic(), reason, err)
                self._face_status = {"status": "unavailable", "models": key, "reason": reason, "error": err}
                return None
            self._face_failed.pop(key, None)
            self._cache[key] = engine
            m.MODEL_INFO.labels(name="face", version=key, role="face").set(1)
            m.FACE_MODELS_READY.set(1)
            self._face_status = {"status": "ok", "models": key, "target": engine.target}
            log.info(
                "face_models_loaded",
                models=key,
                licences=f"{det.weights_licence}/{rec.weights_licence}",
                target=engine.target,
                sha256=f"{det.sha256[:12]}/{rec.sha256[:12]}",
            )
            return engine

    def face_status(self) -> dict[str, Any]:
        """Health detail for ``/readyz`` (last load attempt of the face models)."""
        if self.fakes is not None:
            return {"status": "ok" if self.fakes.face is not None else "not_configured", "models": "fake"}
        with self._lock:
            return dict(self._face_status)

    def _load(self, key: str, factory: Callable[[ModelSpec, OnnxSession], Any]) -> Any:
        with self._lock:
            if key in self._cache:
                return self._cache[key]
            assert self.registry is not None
            name, _, version = key.partition("@")
            spec = self.registry.get(name, version)
            path = self.registry.verified_path(spec)  # sha256 checked before ORT touches the file
            sess = OnnxSession(path, self._providers, self._trt, self._threads)
            obj = factory(spec, sess)
            self._cache[key] = obj
            m.MODEL_INFO.labels(name=spec.name, version=spec.version, role=spec.status).set(1)
            log.info("model_loaded", model=key, licence=spec.licence, providers=sess.providers)
            return obj

    def evict_unused(self, keep: set[str]) -> None:
        with self._lock:
            for k in [k for k in self._cache if k not in keep and "+" not in k]:
                del self._cache[k]


def _integrity_reason(e: Exception) -> str:
    msg = str(e)
    if isinstance(e, ArtifactMissingError):
        return "missing"
    if isinstance(e, IntegrityError):
        if "not recorded" in msg:
            return "unrecorded"
        if "size mismatch" in msg:
            return "size_mismatch"
        if "sha256 mismatch" in msg:
            return "sha256_mismatch"
        return "integrity"
    return "load_error"


def _failed_model(e: Exception, det: ModelSpec, rec: ModelSpec) -> str:
    msg = str(e)
    return rec.name if rec.key in msg else det.name if det.key in msg else "face"
