"""ONNX Runtime session factory with TensorRT / CUDA / CPU provider fallback and OOM classification."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

import numpy as np
import structlog

log = structlog.get_logger(__name__)

_OOM_MARKERS = (
    "out of memory",
    "cudaerrormemoryallocation",
    "cuda_error_out_of_memory",
    "cudnn_status_alloc_failed",
    "failed to allocate memory",
    "bfcarena",
    "cublas_status_alloc_failed",
)


class GpuOutOfMemory(RuntimeError):
    """Raised when the accelerator cannot allocate memory for a batch (A07)."""


class InferenceError(RuntimeError):
    pass


def is_oom(exc: BaseException) -> bool:
    if isinstance(exc, GpuOutOfMemory | MemoryError):
        return True
    msg = str(exc).lower().replace(" ", "")
    return any(m.replace(" ", "") in msg for m in _OOM_MARKERS)


class OnnxSession:
    """Thread-safe wrapper; ``run`` may be called from executor threads."""

    def __init__(
        self,
        path: Path,
        providers: list[str],
        trt_cache_dir: Path | None = None,
        intra_op_threads: int = 2,
    ) -> None:
        import onnxruntime as ort  # imported lazily so unit tests without ORT still import the package

        available = set(ort.get_available_providers())
        chosen: list[Any] = []
        for p in providers:
            if p not in available:
                continue
            if p == "TensorrtExecutionProvider":
                opts: dict[str, Any] = {"trt_fp16_enable": True}
                if trt_cache_dir is not None:
                    trt_cache_dir.mkdir(parents=True, exist_ok=True)
                    opts.update(trt_engine_cache_enable=True, trt_engine_cache_path=str(trt_cache_dir))
                chosen.append((p, opts))
            elif p == "CUDAExecutionProvider":
                chosen.append(
                    (p, {"arena_extend_strategy": "kSameAsRequested", "cudnn_conv_algo_search": "HEURISTIC"})
                )
            else:
                chosen.append(p)
        if not chosen:
            chosen = ["CPUExecutionProvider"]
        so = ort.SessionOptions()
        so.intra_op_num_threads = intra_op_threads
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self._sess = ort.InferenceSession(str(path), sess_options=so, providers=chosen)
        self.providers = self._sess.get_providers()
        self.inputs = self._sess.get_inputs()
        self.outputs = [o.name for o in self._sess.get_outputs()]
        self.input_name = self.inputs[0].name
        shape0 = self.inputs[0].shape[0]
        self.dynamic_batch = not isinstance(shape0, int) or shape0 != 1
        self._lock = threading.Lock()
        log.info(
            "onnx_session_ready", model=path.name, providers=self.providers, dynamic_batch=self.dynamic_batch
        )

    def run(self, feeds: dict[str, np.ndarray]) -> list[np.ndarray]:
        try:
            with self._lock:
                return [np.asarray(o) for o in self._sess.run(self.outputs, feeds)]
        except Exception as e:
            if is_oom(e):
                raise GpuOutOfMemory(str(e)) from e
            raise InferenceError(str(e)) from e
