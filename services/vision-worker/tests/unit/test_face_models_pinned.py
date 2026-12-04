"""Face model pinning, integrity refusal, thresholds and wiring. No weights needed (always run)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from tests.helpers import TENANT
from vision_worker import metrics as m
from vision_worker.config import Settings
from vision_worker.config_store import _flag_float
from vision_worker.model_hub import ModelHub
from vision_worker.models.faces import (
    SFACE_COSINE_DEFAULT,
    SFACE_COSINE_OPENCV,
    FaceModelParams,
    StaffGallery,
    StaffTemplate,
    dnn_backend_target,
)
from vision_worker.models.registry import ArtifactMissingError, IntegrityError, ModelRegistry, ModelSpec

ML = Path(__file__).resolve().parents[4] / "ml" / "models.yaml"
COMMIT = "48b10fa505aeb51fbd127fc60a5c660040e823b7"


def vec(seed: int) -> np.ndarray:
    v = np.random.default_rng(seed).normal(size=128).astype(np.float32)
    return v / np.linalg.norm(v)


# ------------------------------------------------------------------------------------- registry pins
def test_face_models_are_pinned_with_hash_size_url_and_permissive_licences():
    reg = ModelRegistry.from_yaml(ML, Path("/nonexistent"))
    det, rec = reg.resolve("face-yunet"), reg.resolve("face-sface")
    assert det.sha256 == "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
    assert det.size_bytes == 232_589 and (det.licence, det.weights_licence) == ("MIT", "MIT")
    assert rec.sha256 == "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79"
    assert rec.size_bytes == 38_696_353 and (rec.licence, rec.weights_licence) == ("Apache-2.0", "Apache-2.0")
    for s in (det, rec):
        assert s.url and s.url.startswith(
            f"https://media.githubusercontent.com/media/opencv/opencv_zoo/{COMMIT}/"
        )
        assert s.url.endswith(Path(s.file).name) and s.licence_url and COMMIT in s.licence_url
        assert "insightface" not in (s.source + s.notes).lower()
    assert rec.embedding_dim == 128 and rec.input_size == (112, 112)
    t = rec.thresholds
    assert t["cosine_opencv"] == SFACE_COSINE_OPENCV and t["cosine_match"] == SFACE_COSINE_DEFAULT
    assert t["cosine_min_override"] <= t["cosine_match"] <= t["cosine_max_override"]
    p = FaceModelParams.from_thresholds(det.thresholds, rec.thresholds)
    assert (p.score, p.enrol_min_score, p.enrol_min_face_px, p.enrol_min_sharpness) == (0.8, 0.9, 80, 40)


def spec(**kw: Any) -> ModelSpec:
    base: dict[str, Any] = {
        "name": "face-yunet",
        "task": "face_detection",
        "family": "yunet",
        "version": "1.0.0",
        "licence": "MIT",
        "file": "face-yunet/1.0.0/m.onnx",
        "sha256": hashlib.sha256(b"weights").hexdigest(),
        "size_bytes": 7,
        "input_size": (320, 320),
    }
    base.update(kw)
    return ModelSpec(**base)


def test_verified_bytes_refuses_missing_resized_and_tampered(tmp_path):
    reg = ModelRegistry([spec()], tmp_path)
    s = reg.get("face-yunet", "1.0.0")
    with pytest.raises(ArtifactMissingError, match=r"fetch_models\.py"):
        reg.verified_bytes(s)
    f = tmp_path / s.file
    f.parent.mkdir(parents=True)
    f.write_bytes(b"weights")
    assert reg.verified_bytes(s) == b"weights"
    f.write_bytes(b"weights!")
    with pytest.raises(IntegrityError, match="size mismatch"):
        reg.verified_bytes(s)
    f.write_bytes(b"WEIGHTS")  # same size, different content
    with pytest.raises(IntegrityError, match="sha256 mismatch"):
        reg.verified_bytes(s)
    with pytest.raises(IntegrityError, match="sha256 mismatch"):
        reg.verified_path(s)


def test_extra_dirs_are_searched_after_the_primary_dir(tmp_path):
    primary, baked = tmp_path / "pvc", tmp_path / "baked"
    reg = ModelRegistry([spec()], primary, extra_dirs=[baked])
    s = reg.get("face-yunet", "1.0.0")
    (baked / s.file).parent.mkdir(parents=True)
    (baked / s.file).write_bytes(b"weights")
    assert reg.path_of(s) == (baked / s.file).resolve() and reg.verified_bytes(s) == b"weights"
    (primary / s.file).parent.mkdir(parents=True)
    (primary / s.file).write_bytes(b"WEIGHTS")  # the primary wins, and is verified on its own
    with pytest.raises(IntegrityError, match="sha256 mismatch"):
        reg.verified_bytes(s)
    evil = ModelRegistry([spec(file="../../etc/passwd")], primary, extra_dirs=[baked])
    with pytest.raises(IntegrityError, match="escapes"):
        evil.path_of(evil.get("face-yunet", "1.0.0"))


def test_unknown_fields_are_still_rejected_in_registry_entries():
    with pytest.raises(ValueError):
        spec(weights_url="https://x")


# ------------------------------------------------------------------------------------- hub refusal
def test_hub_refuses_tampered_face_weights_and_caches_the_failure(tmp_path, monkeypatch):
    reg = ModelRegistry.from_yaml(ML, tmp_path)
    for name in ("face-yunet", "face-sface"):
        s = reg.resolve(name)
        f = tmp_path / s.file
        f.parent.mkdir(parents=True)
        f.write_bytes(b"\0" * (s.size_bytes or 1))  # right size, wrong content
    before = m.MODEL_INTEGRITY_FAILURES.labels(name="face-yunet", reason="sha256_mismatch")._value.get()
    hub = ModelHub(reg, face_retry_s=3600)
    assert hub.face_engine(TENANT) is None
    st = hub.face_status()
    assert st["status"] == "unavailable" and st["reason"] == "sha256_mismatch"
    assert "face-yunet@2023.3.0" in st["error"] and m.FACE_MODELS_READY._value.get() == 0
    after = m.MODEL_INTEGRITY_FAILURES.labels(name="face-yunet", reason="sha256_mismatch")._value.get()
    assert after == before + 1
    calls = []
    monkeypatch.setattr(reg, "verified_bytes", lambda s: calls.append(s) or b"")
    assert hub.face_engine(TENANT) is None and calls == []  # no re-hash inside the retry window


def test_hub_reports_missing_face_weights(tmp_path):
    hub = ModelHub(ModelRegistry.from_yaml(ML, tmp_path / "empty"), face_retry_s=5)
    assert hub.face_engine(None) is None
    st = hub.face_status()
    assert st["status"] == "unavailable" and st["reason"] == "missing"
    assert "fetch_models.py" in st["error"]


# ------------------------------------------------------------------------------------- thresholds
def test_gallery_default_is_stricter_than_opencv_and_tenant_override_is_clamped():
    g = StaffGallery()
    assert g.threshold == SFACE_COSINE_DEFAULT > SFACE_COSINE_OPENCV
    probe = vec(1)
    near = probe + 0.85 * vec(2)  # cosine ~0.76 with probe
    near /= np.linalg.norm(near)
    g.set("t", [StaffTemplate.from_raw("s1", near.tolist())])
    sim = float(near @ probe)
    assert 0.6 < sim < 0.8 and g.match("t", probe) == ("s1", pytest.approx(sim))
    assert g.set_threshold("t", 0.9) == 0.8  # clamped to the max
    assert g.match("t", probe) is None
    assert g.set_threshold("t", 0.2) == SFACE_COSINE_OPENCV  # never laxer than OpenCV
    assert g.set_threshold("t", None) == SFACE_COSINE_DEFAULT and g.threshold_for("t") == SFACE_COSINE_DEFAULT
    assert g.threshold_for("other") == SFACE_COSINE_DEFAULT


def test_gallery_rejects_ambiguous_matches_between_two_staff_members():
    base = vec(10)
    a = base + 0.3 * vec(11)
    b = base + 0.3 * vec(12)
    g = StaffGallery()
    g.set("t", [StaffTemplate.from_raw("s-a", a.tolist()), StaffTemplate.from_raw("s-b", b.tolist())])
    assert g.match("t", base) is None  # both ~0.96: ambiguous -> no attendance record
    # several templates of the SAME person are never "ambiguous"
    g.set("t", [StaffTemplate.from_raw("s-a", a.tolist()), StaffTemplate.from_raw("s-a", b.tolist())])
    hit = g.match("t", base)
    assert hit is not None and hit[0] == "s-a"


def test_gallery_ignores_bad_probe_vectors():
    g = StaffGallery()
    g.set("t", [StaffTemplate.from_raw("s1", vec(1).tolist())])
    assert g.match("t", np.zeros(128, np.float32)) is None
    assert g.match("t", np.full(128, np.nan, np.float32)) is None
    assert g.match("t", vec(1)[:64]) is None


@pytest.mark.parametrize(
    ("value", "expected"),
    [(0.5, 0.5), ("0.42", 0.42), ({"value": 0.6}, 0.6), (1.5, None), ("x", None), (True, None), (None, None)],
)
def test_face_match_threshold_flag_parsing(value, expected):
    assert _flag_float(
        [{"key": "face_match_threshold", "enabled": True, "value": value}], "face_match_threshold"
    ) == (expected)
    assert (
        _flag_float([{"key": "face_match_threshold", "enabled": False, "value": 0.5}], "face_match_threshold")
        is None
    )


# ------------------------------------------------------------------------------------- CPU / CUDA
def _fake_cv2(devices: int | Exception) -> Any:
    def count() -> int:
        if isinstance(devices, Exception):
            raise devices
        return devices

    dnn = SimpleNamespace(
        DNN_BACKEND_DEFAULT=0, DNN_TARGET_CPU=0, DNN_BACKEND_CUDA=5, DNN_TARGET_CUDA=6, DNN_TARGET_CUDA_FP16=7
    )
    return SimpleNamespace(dnn=dnn, cuda=SimpleNamespace(getCudaEnabledDeviceCount=count))


def test_dnn_target_cpu_default_and_cuda_with_fallback():
    assert dnn_backend_target(_fake_cv2(0), "cpu") == (0, 0, "cpu")
    assert dnn_backend_target(_fake_cv2(1), "cuda") == (5, 6, "cuda")
    assert dnn_backend_target(_fake_cv2(1), "cuda_fp16") == (5, 7, "cuda_fp16")
    assert dnn_backend_target(_fake_cv2(0), "cuda") == (0, 0, "cpu")  # pip wheels: no CUDA
    assert dnn_backend_target(_fake_cv2(RuntimeError("no cuda module")), "cuda") == (0, 0, "cpu")
    with pytest.raises(ValueError):
        dnn_backend_target(_fake_cv2(0), "tpu")


# ------------------------------------------------------------------------------------- settings / service
def test_settings_parse_face_and_model_dir_options(tmp_path):
    s = Settings(
        env="test",
        config_source="file",
        config_file=tmp_path / "c.yaml",
        models_extra_dirs="/app/models, /opt/more",
        face_dnn_target="cuda",
        face_match_threshold=0.5,
        face_models_required=True,
    )
    assert s.models_extra_dirs == [Path("/app/models"), Path("/opt/more")]
    assert (s.face_dnn_target, s.face_match_threshold, s.face_models_required) == ("cuda", 0.5, True)
    with pytest.raises(ValueError):
        Settings(env="test", config_source="file", config_file=tmp_path / "c.yaml", face_dnn_target="gpu")
    with pytest.raises(ValueError):
        Settings(env="test", config_source="file", config_file=tmp_path / "c.yaml", face_match_threshold=0.1)


def _service(tmp_path: Path, **kw: Any) -> Any:
    from vision_worker.app import Service
    from vision_worker.bus import InMemoryBus

    cfg = tmp_path / "config.yaml"
    cfg.write_text(json.dumps({"tenants": []}))
    settings = Settings(
        env="test",
        config_source="file",
        config_file=cfg,
        models_file=ML,
        models_dir=tmp_path / "models",
        spool_dir=tmp_path / "spool",
        state_dir=tmp_path / "state",
        event_schema_path=tmp_path / "missing.json",
        metrics_port=0,
        http_host="127.0.0.1",
        onnx_providers="CPUExecutionProvider",
        **kw,
    )
    return Service(settings, bus=InMemoryBus())


async def test_service_gallery_uses_registry_thresholds_and_env_override(tmp_path):
    svc = _service(tmp_path)
    assert svc.gallery.threshold == SFACE_COSINE_DEFAULT and svc.gallery.margin == 0.05
    assert svc.gallery.bounds == (SFACE_COSINE_OPENCV, 0.8)
    svc2 = _service(tmp_path, face_match_threshold=0.55)
    assert svc2.gallery.threshold == 0.55


async def test_startup_check_reports_missing_face_models_in_readiness(tmp_path):
    svc = _service(tmp_path)
    svc._loaded = True
    await svc._check_face_models()
    ok, detail = svc.readiness()
    assert ok and detail["face_models"]["status"] == "unavailable"  # optional by default
    assert detail["face_models"]["reason"] == "missing"
    strict = _service(tmp_path, face_models_required=True)
    strict._loaded = True
    await strict._check_face_models()
    ok, detail = strict.readiness()
    assert not ok and detail["face_models"]["reason"] == "missing"
    # the enrolment path sees "no engine" -> face_models_unavailable retry, never an unverified load
    assert strict._enrol_engine(TENANT) is None
