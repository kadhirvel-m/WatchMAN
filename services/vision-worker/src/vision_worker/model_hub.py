"""Loads and caches models per resolved version (canary / pin aware) for the pipeline."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import structlog

from vision_worker import metrics as m
from vision_worker.models.detector import Detector, FakeDetector, OnnxDetector
from vision_worker.models.faces import FaceEngine, OpenCVFaceEngine
from vision_worker.models.onnx_backend import OnnxSession
from vision_worker.models.registry import ModelRegistry, ModelSpec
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
}


@dataclass
class FakeModels:
    """Injected in tests / ``WM_INFERENCE_BACKEND=fake`` runs."""

    detector: Detector = field(default_factory=FakeDetector)
    attributes: dict[str, AttributeClassifier] = field(default_factory=dict)
    plate: PlateReader | None = None
    pose: PoseEstimator | None = None
    face: FaceEngine | None = None


class ModelHub:
    def __init__(
        self,
        registry: ModelRegistry | None,
        providers: list[str] | None = None,
        trt_cache_dir: Any = None,
        intra_op_threads: int = 2,
        fakes: FakeModels | None = None,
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
            if capability in ("face_cover", "ppe", "phone"):
                return self.fakes.attributes.get(capability)
            return {"plate": self.fakes.plate, "pose": self.fakes.pose}.get(capability)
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
            "pose": OnnxRTMPose,
        }
        return self._load(key, factories.get(capability, OnnxAttributeClassifier))

    def face_engine(self, tenant_id: str) -> FaceEngine | None:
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
            if key not in self._cache:
                self._cache[key] = OpenCVFaceEngine(
                    self.registry.verified_path(det), self.registry.verified_path(rec)
                )
                m.MODEL_INFO.labels(name="face", version=key, role="face").set(1)
            return self._cache[key]  # type: ignore[no-any-return]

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
