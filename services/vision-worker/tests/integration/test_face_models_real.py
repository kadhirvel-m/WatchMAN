"""Real YuNet + SFace weights (ml/models.yaml), run on public-domain portraits (tests/fixtures/faces).

These tests RUN the pinned ONNX models. They are skipped (with the reason) when the weights are not
present. Fetch them with:

    python ml/scripts/fetch_models.py --dest ~/.cache/watchman/models

The weights are looked up in ``$WM_TEST_MODELS_DIR``, ``~/.cache/watchman/models``, ``/app/models``
(the image bake) and ``/models``. Every file is sha256-verified against the registry before use, so a
stale or tampered local copy fails here instead of passing silently.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
from datetime import timedelta
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from tests.helpers import CAM, TENANT, ist
from vision_worker import metrics as m
from vision_worker.bus import InMemoryBus
from vision_worker.camera_worker import CameraWorker, WorkerDeps
from vision_worker.config_store import templates_from_rows
from vision_worker.domain import Detection, Severity
from vision_worker.emergency import EmergencyState
from vision_worker.face_enrol import FaceEnroller
from vision_worker.intake.mjpeg import JpegFrame
from vision_worker.model_hub import FakeModels, ModelHub
from vision_worker.models.detector import FakeDetector
from vision_worker.models.faces import (
    SFACE_COSINE_DEFAULT,
    SFACE_COSINE_OPENCV,
    FaceModelParams,
    OpenCVFaceEngine,
    StaffGallery,
    StaffTemplate,
)
from vision_worker.models.registry import ModelRegistry
from vision_worker.publisher import EventPublisher, SchemaValidator
from vision_worker.scheduler import BatchScheduler
from vision_worker.spool import DiskSpool
from vision_worker.suppression import SuppressionConfig

pytestmark = pytest.mark.real_models

REPO = Path(__file__).resolve().parents[4]
REGISTRY_FILE = REPO / "ml" / "models.yaml"
FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "faces"
SEARCH = [
    *([Path(os.environ["WM_TEST_MODELS_DIR"])] if os.environ.get("WM_TEST_MODELS_DIR") else []),
    Path.home() / ".cache" / "watchman" / "models",
    Path("/app/models"),
    Path("/models"),
]


def _find_models_dir() -> tuple[Path | None, str]:
    reg = ModelRegistry.from_yaml(REGISTRY_FILE, Path("/nonexistent"))
    specs = [reg.resolve("face-yunet"), reg.resolve("face-sface")]
    for d in SEARCH:
        if all((d / s.file).is_file() for s in specs):
            r = ModelRegistry.from_yaml(REGISTRY_FILE, d)
            for s in specs:
                r.verified_path(s)  # a present but wrong file is a failure, not a skip
            return d, ""
    return None, (
        "face model weights not found in "
        + ", ".join(str(d) for d in SEARCH)
        + " - run: python ml/scripts/fetch_models.py --dest ~/.cache/watchman/models"
    )


MODELS_DIR, SKIP_REASON = _find_models_dir()
if MODELS_DIR is None:
    pytest.skip(SKIP_REASON, allow_module_level=True)
assert MODELS_DIR is not None


@pytest.fixture(scope="module")
def registry() -> ModelRegistry:
    return ModelRegistry.from_yaml(REGISTRY_FILE, Path("/nonexistent-primary"), extra_dirs=[MODELS_DIR])


@pytest.fixture(scope="module")
def engine(registry: ModelRegistry) -> OpenCVFaceEngine:
    det, rec = registry.resolve("face-yunet"), registry.resolve("face-sface")
    return OpenCVFaceEngine(
        registry.verified_bytes(det),
        registry.verified_bytes(rec),
        FaceModelParams.from_thresholds(det.thresholds, rec.thresholds),
    )


def img(name: str) -> np.ndarray:
    out = cv2.imread(str(FIXTURES / name), cv2.IMREAD_COLOR)
    assert out is not None, name
    return out


def jpeg_bytes(a: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".jpg", a, [cv2.IMWRITE_JPEG_QUALITY, 92])
    assert ok
    return bytes(buf)


def cos(a: np.ndarray, b: np.ndarray) -> float:
    return float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b)))


PORTRAITS = ["amash_1.jpg", "amash_2.jpg", "black_1.jpg", "black_2.jpg", "cummings_1.jpg"]
PERSON = {"amash_1.jpg": "amash", "amash_2.jpg": "amash", "black_1.jpg": "black", "black_2.jpg": "black"}
PERSON["cummings_1.jpg"] = "cummings"


@pytest.fixture(scope="module")
def embeddings(engine: OpenCVFaceEngine) -> dict[str, np.ndarray]:
    out = {}
    for n in PORTRAITS:
        res = engine.enrol(img(n))
        assert res.embedding is not None, (n, res.reason)
        out[n] = res.embedding
    return out


# ------------------------------------------------------------------------------------- detection
@pytest.mark.parametrize("name", PORTRAITS)
def test_yunet_detects_exactly_one_face_with_landmarks(engine: OpenCVFaceEngine, name: str) -> None:
    faces = engine.detect(img(name))
    assert faces.shape == (1, 15)
    x, y, w, h = faces[0][:4]
    score = faces[0][14]
    assert score >= 0.9 and min(w, h) >= 80
    eyes = faces[0][4:8].reshape(2, 2)  # right eye, left eye
    assert x < eyes[:, 0].min() and eyes[:, 0].max() < x + w and y < eyes[:, 1].min() < y + h / 2


# ------------------------------------------------------------------------------------- enrolment
@pytest.mark.parametrize("name", PORTRAITS)
def test_enrol_accepts_each_portrait_with_quality(engine: OpenCVFaceEngine, name: str) -> None:
    res = engine.enrol(img(name))
    assert res.reason is None and res.embedding is not None
    assert res.embedding.shape == (128,) and res.embedding.dtype == np.float32
    assert abs(float(np.linalg.norm(res.embedding)) - 1.0) < 1e-4  # L2-normalised
    assert 0.5 <= res.quality <= 1.0


def test_enrol_rejects_no_face_images(engine: OpenCVFaceEngine) -> None:
    rng = np.random.default_rng(7)
    noise = rng.integers(0, 255, (400, 400, 3), dtype=np.uint8)
    flat = np.full((480, 640, 3), 128, np.uint8)
    gradient = np.tile(np.linspace(0, 255, 640, dtype=np.uint8), (480, 1))
    background = img("amash_2.jpg")[:60, :, :].copy()  # a strip of backdrop above the head
    for a in (noise, flat, cv2.cvtColor(gradient, cv2.COLOR_GRAY2BGR), background):
        assert engine.enrol(a).reason == "no_face"


def test_enrol_rejects_multi_face_photo(engine: OpenCVFaceEngine) -> None:
    a, b = img("amash_2.jpg"), img("cummings_1.jpg")
    h = min(a.shape[0], b.shape[0])
    group = np.hstack([a[:h], b[:h]])
    assert engine.detect(group).shape[0] == 2
    assert engine.enrol(group).reason == "multiple_faces"


def test_enrol_rejects_small_and_blurry_faces(engine: OpenCVFaceEngine) -> None:
    small = cv2.resize(img("black_2.jpg"), (90, 110), interpolation=cv2.INTER_AREA)
    assert engine.enrol(small).reason in ("face_too_small", "no_face")
    blurry = cv2.GaussianBlur(img("black_2.jpg"), (0, 0), 6)
    assert engine.enrol(blurry).reason in ("blurry", "low_confidence", "no_face")


# ------------------------------------------------------------------------------------- matching
@pytest.mark.parametrize(("a", "b"), [("amash_1.jpg", "amash_2.jpg"), ("black_1.jpg", "black_2.jpg")])
def test_same_person_different_photos_match_above_production_threshold(
    embeddings: dict[str, np.ndarray], a: str, b: str
) -> None:
    # photos taken years apart (amash: no glasses vs glasses) still clear the stricter 0.45 default
    s = cos(embeddings[a], embeddings[b])
    assert s >= SFACE_COSINE_DEFAULT + 0.1, s


def test_different_people_stay_below_opencv_threshold(embeddings: dict[str, np.ndarray]) -> None:
    worst = max(
        cos(embeddings[a], embeddings[b])
        for i, a in enumerate(PORTRAITS)
        for b in PORTRAITS[i + 1 :]
        if PERSON[a] != PERSON[b]
    )
    assert worst < SFACE_COSINE_OPENCV - 0.05, worst  # margin below even the laxer OpenCV point


def test_opencv_match_api_agrees_with_our_cosine(engine: OpenCVFaceEngine) -> None:
    rec = engine._rec
    feats = []
    for n in ("amash_1.jpg", "amash_2.jpg"):
        a = img(n)
        f = engine.detect(a)[0]
        feats.append(rec.feature(rec.alignCrop(a, f)))
    ours = cos(np.asarray(feats[0]).ravel(), np.asarray(feats[1]).ravel())
    theirs = float(rec.match(feats[0], feats[1], cv2.FaceRecognizerSF_FR_COSINE))
    assert abs(ours - theirs) < 1e-4


def test_gallery_enrol_two_staff_then_identify_and_reject(embeddings: dict[str, np.ndarray]) -> None:
    g = StaffGallery()
    g.set(
        TENANT,
        [
            StaffTemplate.from_raw("staff-amash", embeddings["amash_1.jpg"].tolist()),
            StaffTemplate.from_raw("staff-black", embeddings["black_1.jpg"].tolist()),
        ],
    )
    hit = g.match(TENANT, embeddings["amash_2.jpg"])
    assert hit is not None and hit[0] == "staff-amash" and hit[1] >= SFACE_COSINE_DEFAULT
    hit = g.match(TENANT, embeddings["black_2.jpg"])
    assert hit is not None and hit[0] == "staff-black"
    assert g.match(TENANT, embeddings["cummings_1.jpg"]) is None  # not enrolled: no match
    assert g.match("another-tenant", embeddings["amash_2.jpg"]) is None  # tenant isolation
    # per-tenant override: a very strict tenant (0.8) rejects the cross-year pair
    g.set_threshold(TENANT, 0.8)
    assert g.match(TENANT, embeddings["amash_2.jpg"]) is None
    g.set_threshold(TENANT, 0.1)  # clamped to 0.363: impostors still rejected
    assert g.threshold_for(TENANT) == SFACE_COSINE_OPENCV
    assert g.match(TENANT, embeddings["cummings_1.jpg"]) is None


# ------------------------------------------------------------------------------------- end to end
KEY = bytes(range(32))
JOB = "7d1e2f3a-4b5c-4d6e-8f70-112233445566"
STAFF = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"
CONSENT = "c0ffee00-1111-4222-8333-444455556666"
PREFIX = f"{TENANT}/face-enrolment/{JOB}/"


class _Store:
    def __init__(self, keys: list[str]) -> None:
        self.keys = keys
        self.completed: list[dict[str, Any]] = []

    async def start(self, tenant_id: str, job_id: str) -> dict[str, Any] | None:
        if self.completed:
            return None
        return {"photo_keys": self.keys, "attempts": 1, "consent_active": True, "staff_id": STAFF}

    async def complete(self, tenant_id: str, job_id: str, templates: Any, rejected: Any, error: Any) -> Any:
        self.completed.append({"templates": templates, "rejected": rejected, "error": error})
        return {"status": "enrolled" if templates else "failed", "error": error}


class _Photos:
    def __init__(self, objects: dict[str, bytes]) -> None:
        self.objects = objects
        self.deleted: list[str] = []

    async def download(self, key: str, bucket: str | None = None, max_bytes: int = 0) -> bytes:
        return self.objects[key]

    async def delete(self, keys: Any, bucket: str | None = None) -> None:
        self.deleted += list(keys)


def _frame_with(portrait: np.ndarray) -> tuple[bytes, tuple[float, float, float, float]]:
    """A 960x720 'camera frame' with the portrait as the head/shoulders of a standing person."""
    canvas = np.full((720, 960, 3), 90, np.uint8)
    h, w = portrait.shape[:2]
    x0, y0 = 330, 10
    canvas[y0 : y0 + h, x0 : x0 + w] = portrait
    box = (x0 / 960, y0 / 720, (x0 + w) / 960, 710 / 720)  # person box down to the feet
    return jpeg_bytes(canvas), box


async def test_end_to_end_enrol_encrypt_reload_and_attendance_match(
    tmp_path: Path, registry: ModelRegistry, engine: OpenCVFaceEngine
) -> None:
    # 1. enrolment job with the real engine: 2 good photos + 1 group photo + 1 no-face photo
    a, c = img("amash_2.jpg"), img("cummings_1.jpg")
    hh = min(a.shape[0], c.shape[0])
    objects = {
        PREFIX + "front.jpg": jpeg_bytes(img("amash_1.jpg")),
        PREFIX + "glasses.jpg": jpeg_bytes(img("amash_2.jpg")),
        PREFIX + "group.jpg": jpeg_bytes(np.hstack([a[:hh], c[:hh]])),
        PREFIX + "wall.jpg": jpeg_bytes(np.full((400, 400, 3), 200, np.uint8)),
    }
    store, photos = _Store(list(objects)), _Photos(objects)
    enroller = FaceEnroller(store=store, photos=photos, engine_for=lambda _t: engine, keys={"k1": KEY})
    body = {
        "schema_version": 1,
        "job_id": JOB,
        "tenant_id": TENANT,
        "staff_id": STAFF,
        "consent_id": CONSENT,
        "bucket": "imports",
        "photo_keys": list(objects),
        "at": "2026-12-04T10:00:00Z",
    }
    d = await enroller.handle(f"wm.cmd.face.enrol.{TENANT}", json.dumps(body).encode(), {}, 1)
    assert d.kind == "ack"
    done = store.completed[0]
    assert done["error"] is None and len(done["templates"]) == 2
    assert sorted(r["reason"] for r in done["rejected"]) == ["multiple_faces", "no_face"]
    assert sorted(photos.deleted) == sorted(objects)  # P10: raw photos always deleted
    for t in done["templates"]:
        assert t["model"] == "opencv_sface_2021dec" and t["algo"] == "aes-256-gcm"
        assert "embedding" not in t  # only ciphertext leaves the worker

    # 2. the DB returns the ciphertext rows; the worker decrypts them into the tenant gallery
    rows = [
        {
            "staff_id": STAFF,
            "embedding": t["ciphertext_b64"],
            "nonce": t["nonce_b64"],
            "key_id": t["key_id"],
            "algo": t["algo"],
            "consent_active": True,
        }
        for t in done["templates"]
    ]
    gallery = StaffGallery()
    gallery.set(TENANT, templates_from_rows(TENANT, rows, {"k1": KEY}))
    assert gallery.size(TENANT) == 2

    # 3. camera path: person box -> YuNet on the upper body -> alignCrop -> SFace -> gallery
    frame, box = _frame_with(img("amash_2.jpg"))
    decoded = cv2.imdecode(np.frombuffer(frame, np.uint8), cv2.IMREAD_COLOR)
    [emb] = engine.embed(decoded, [box])
    assert emb is not None
    hit = gallery.match(TENANT, emb)
    assert hit is not None and hit[0] == STAFF
    [other] = engine.embed(cv2.imdecode(np.frombuffer(_frame_with(c)[0], np.uint8), 1), [box])
    assert other is not None and gallery.match(TENANT, other) is None

    # 4. full CameraWorker + jewellery.staff.face_attendance rule emits an "in" record for the staff
    from tests.unit.test_engine_and_worker import tenant_cfg

    det = FakeDetector(script=lambda _i, _img: [Detection("person", box, 0.95)])
    hub = ModelHub(None, fakes=FakeModels(detector=det, face=engine))
    sched = BatchScheduler(hub.detector_for, max_batch=2, batch_timeout_ms=1)
    bus = InMemoryBus()
    deps = WorkerDeps(
        scheduler=sched,
        hub=hub,
        publisher=EventPublisher(bus, DiskSpool(tmp_path, 1 << 20), SchemaValidator(None), None),
        verifier=None,  # type: ignore[arg-type]  # INFO records are never verified
        emergency=EmergencyState(),
        gallery=gallery,
        suppression=SuppressionConfig(),
        verify_min_severity=Severity.MEDIUM,
        publish_rejected=True,
        tamper_interval_s=3600.0,
        face_interval_s=0.0,
    )
    t = tenant_cfg(rules=[{"rule_id": "jewellery.staff.face_attendance"}])
    w = CameraWorker(t.cameras[0], t, deps)
    sched.register(CAM, fps=5)
    sched.start()
    try:
        start = ist(11)
        records = []
        for i in range(6):
            sched._cams[CAM].next_due = 0
            records += await w.process(JpegFrame(frame, start + timedelta(seconds=i), 0.0))
        await asyncio.gather(*list(w._inflight))
    finally:
        await sched.stop()
    ins = [r for r in records if r.rule_id == "jewellery.staff.face_attendance"]
    assert ins and ins[0].attributes["staff_id"] == STAFF and ins[0].attributes["direction"] == "in"
    assert ins[0].confidence >= SFACE_COSINE_DEFAULT


# ------------------------------------------------------------------------------------- integrity
def test_hub_loads_verified_weights_and_refuses_tampered_copy(tmp_path: Path) -> None:
    reg = ModelRegistry.from_yaml(REGISTRY_FILE, tmp_path / "pvc-without-faces", extra_dirs=[MODELS_DIR])
    hub = ModelHub(reg)
    eng = hub.face_engine(TENANT)
    assert isinstance(eng, OpenCVFaceEngine) and hub.face_status()["status"] == "ok"
    assert m.FACE_MODELS_READY._value.get() == 1

    # a byte-flipped copy of the real SFace file with the right size is refused before loading
    tampered = tmp_path / "tampered"
    for name in ("face-yunet", "face-sface"):
        spec = reg.resolve(name)
        dst = tampered / spec.file
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(MODELS_DIR / spec.file, dst)
    sface = tampered / reg.resolve("face-sface").file
    raw = bytearray(sface.read_bytes())
    raw[len(raw) // 2] ^= 0xFF
    sface.write_bytes(bytes(raw))
    before = m.MODEL_INTEGRITY_FAILURES.labels(name="face-sface", reason="sha256_mismatch")._value.get()
    bad = ModelHub(ModelRegistry.from_yaml(REGISTRY_FILE, tampered))
    assert bad.face_engine(TENANT) is None
    st = bad.face_status()
    assert st["status"] == "unavailable" and st["reason"] == "sha256_mismatch"
    after = m.MODEL_INTEGRITY_FAILURES.labels(name="face-sface", reason="sha256_mismatch")._value.get()
    assert after == before + 1
    assert m.FACE_MODELS_READY._value.get() == 0


def test_fixture_images_match_their_recorded_hashes() -> None:
    import hashlib

    readme = (FIXTURES / "README.md").read_text(encoding="utf-8")
    for n in PORTRAITS:
        digest = hashlib.sha256((FIXTURES / n).read_bytes()).hexdigest()
        assert f"{digest}  {n}" in readme, n
