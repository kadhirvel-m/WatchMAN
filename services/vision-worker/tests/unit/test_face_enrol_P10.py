"""Consented staff face enrolment (wm.cmd.face.enrol, v1.2.1) and the related v1.2.1 consumer fixes:
durable work-queue dispatch, platform-wide config.changed, erp_records / suppression_rules parsing."""

from __future__ import annotations

import asyncio
import base64
import json
from typing import Any

import cv2
import httpx
import jsonschema
import numpy as np
import pytest
import yaml

from tests.helpers import CAM, SITE, TENANT
from tests.unit.test_rule_test_and_app import Idle, Store, cfg_yaml
from vision_worker.app import PLATFORM_TENANT, Service
from vision_worker.bus import Disposition, InMemoryBus, _dispatch_work
from vision_worker.config import Settings
from vision_worker.config_store import SupabaseConfigSource, _valid_suppressions
from vision_worker.face_crypto import decrypt_template
from vision_worker.face_enrol import DURABLE, FaceEnroller, active_key
from vision_worker.models.faces import EnrolFace, FakeFaceEngine, enrol_quality

JOB = "7d1e2f3a-4b5c-4d6e-8f70-112233445566"
STAFF = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"
CONSENT = "c0ffee00-1111-4222-8333-444455556666"
KEY = bytes(range(32))
PREFIX = f"{TENANT}/face-enrolment/{JOB}/"


def jpeg(value: int) -> bytes:
    ok, buf = cv2.imencode(".jpg", np.full((64, 64, 3), value, np.uint8))
    assert ok
    return bytes(buf)


class Engine:
    """White photo = one good face (embedding depends on brightness), black = no face."""

    def enrol(self, img: np.ndarray) -> EnrolFace:
        mean = float(img.mean())
        if mean < 30:
            return EnrolFace(None, 0.0, "no_face")
        v = np.linspace(0.1, 1.0, 128, dtype=np.float32) * (mean / 255.0)
        return EnrolFace(v, 0.91)


class EnrolStoreFake:
    def __init__(self, consent: bool = True, job: bool = True, fail_start: bool = False) -> None:
        self.consent = consent
        self.job = job
        self.fail_start = fail_start
        self.attempts = 0
        self.completed: list[dict[str, Any]] = []

    async def start(self, tenant_id: str, job_id: str) -> dict[str, Any] | None:
        if self.fail_start:
            raise httpx.ConnectError("db down")
        if not self.job or self.completed:
            return None
        self.attempts += 1
        return {
            "job_id": job_id,
            "staff_id": STAFF,
            "consent_id": CONSENT,
            "photo_keys": [PREFIX + "a.jpg", PREFIX + "b.jpg", f"{TENANT}/other/c.jpg"],
            "attempts": self.attempts,
            "consent_active": self.consent,
        }

    async def complete(
        self,
        tenant_id: str,
        job_id: str,
        templates: list[dict[str, Any]],
        rejected: list[Any],
        error: str | None,
    ) -> dict[str, Any]:
        self.completed.append({"templates": templates, "rejected": rejected, "error": error})
        if error is None and not self.consent:
            error = "consent_inactive"
        return {"status": "failed" if error or not templates else "enrolled", "error": error}


class Photos:
    def __init__(self, objects: dict[str, bytes] | None = None, fail: int | None = None) -> None:
        self.objects = (
            objects if objects is not None else {PREFIX + "a.jpg": jpeg(250), PREFIX + "b.jpg": jpeg(0)}
        )
        self.fail = fail
        self.deleted: list[str] = []
        self.downloads: list[str] = []

    async def download(self, key: str, bucket: str | None = None, max_bytes: int = 0) -> bytes:
        assert bucket == "imports"
        self.downloads.append(key)
        if self.fail is not None:
            req = httpx.Request("GET", "http://s/x")
            raise httpx.HTTPStatusError("boom", request=req, response=httpx.Response(self.fail, request=req))
        if key not in self.objects:
            req = httpx.Request("GET", "http://s/x")
            raise httpx.HTTPStatusError("nf", request=req, response=httpx.Response(404, request=req))
        return self.objects[key]

    async def delete(self, keys: Any, bucket: str | None = None) -> None:
        assert bucket == "imports"
        self.deleted += list(keys)


def cmd(**kw: Any) -> bytes:
    body = {
        "schema_version": 1,
        "job_id": JOB,
        "tenant_id": TENANT,
        "staff_id": STAFF,
        "consent_id": CONSENT,
        "bucket": "imports",
        "photo_keys": [PREFIX + "a.jpg", PREFIX + "b.jpg"],
        "at": "2026-12-04T10:00:00Z",
    }
    body.update(kw)
    return json.dumps(body).encode()


SUBJECT = f"wm.cmd.face.enrol.{TENANT}"


def enroller(store: Any, photos: Any, **kw: Any) -> FaceEnroller:
    base: dict[str, Any] = {"engine_for": lambda _t: Engine(), "keys": {"k1": KEY}}
    base.update(kw)
    return FaceEnroller(store=store, photos=photos, **base)


async def test_enrolment_encrypts_templates_rejects_bad_photos_and_deletes_them():
    store, photos, refreshed = EnrolStoreFake(), Photos(), []

    async def on_enrolled(t: str) -> None:
        refreshed.append(t)

    e = enroller(store, photos, on_enrolled=on_enrolled)
    d = await e.handle(SUBJECT, cmd(), {}, 1)
    assert d == Disposition.ack()
    [done] = store.completed
    assert done["error"] is None
    [tpl] = done["templates"]
    assert tpl["key_id"] == "k1" and tpl["algo"] == "aes-256-gcm" and tpl["model"] == "opencv_sface_2021dec"
    assert 0 < tpl["quality_score"] <= 1
    assert "embedding" not in tpl  # only ciphertext leaves the worker
    plain = decrypt_template(
        {"embedding": tpl["ciphertext_b64"], "nonce": tpl["nonce_b64"], "key_id": "k1"}, {"k1": KEY}
    )
    assert plain.shape == (128,) and float(plain[-1]) > 0.9
    reasons = {r["key"]: r["reason"] for r in done["rejected"]}
    assert reasons == {"b.jpg": "no_face", "c.jpg": "photo_missing"}
    # a key outside <tenant>/face-enrolment/<job>/ is never downloaded nor deleted
    assert f"{TENANT}/other/c.jpg" not in photos.downloads + photos.deleted
    assert sorted(photos.deleted) == [PREFIX + "a.jpg", PREFIX + "b.jpg"]
    assert refreshed == [TENANT]
    assert e.stats["enrolled"] == 1


async def test_nonces_are_unique_per_template():
    photos = Photos({PREFIX + "a.jpg": jpeg(250), PREFIX + "b.jpg": jpeg(200)})
    store = EnrolStoreFake()
    await enroller(store, photos).handle(SUBJECT, cmd(), {}, 1)
    tpls = store.completed[0]["templates"]
    assert len(tpls) == 2 and tpls[0]["nonce_b64"] != tpls[1]["nonce_b64"]


async def test_inactive_consent_fails_without_downloading_and_still_deletes_photos():
    store, photos = EnrolStoreFake(consent=False), Photos()
    d = await enroller(store, photos).handle(SUBJECT, cmd(), {}, 1)
    assert d.kind == "ack"
    assert store.completed[0]["error"] == "consent_inactive" and store.completed[0]["templates"] == []
    assert photos.downloads == []
    assert sorted(photos.deleted) == [PREFIX + "a.jpg", PREFIX + "b.jpg"]


async def test_redelivery_of_finished_job_is_a_noop_ack():
    store, photos = EnrolStoreFake(job=False), Photos()
    e = enroller(store, photos)
    assert (await e.handle(SUBJECT, cmd(), {}, 3)).kind == "ack"
    assert store.completed == [] and sorted(photos.deleted) == [PREFIX + "a.jpg", PREFIX + "b.jpg"]
    assert e.stats["replayed"] == 1


async def test_malformed_and_cross_tenant_commands_are_terminated():
    e = enroller(EnrolStoreFake(), Photos())
    assert (await e.handle(SUBJECT, b"{", {}, 1)).kind == "term"
    assert (await e.handle(SUBJECT, cmd(bucket="evidence"), {}, 1)).kind == "term"
    assert (await e.handle(SUBJECT, cmd(photo_keys=[]), {}, 1)).kind == "term"
    other = "wm.cmd.face.enrol.99999999-9999-4999-8999-999999999999"
    assert (await e.handle(other, cmd(), {}, 1)).kind == "term"


async def test_transient_failures_nak_until_attempts_run_out():
    store = EnrolStoreFake()
    e = enroller(store, Photos(fail=503), max_attempts=2)
    d1 = await e.handle(SUBJECT, cmd(), {}, 1)
    assert d1.kind == "nak" and d1.delay_s and store.completed == []
    d2 = await e.handle(SUBJECT, cmd(), {}, 2)
    assert d2.kind == "ack" and store.completed[0]["error"] == "photo_download_failed"

    s2 = EnrolStoreFake()
    e2 = enroller(s2, Photos(), engine_for=lambda _t: None, max_attempts=1)
    assert (await e2.handle(SUBJECT, cmd(), {}, 1)).kind == "ack"
    assert s2.completed[0]["error"] == "face_models_unavailable"

    assert (
        await enroller(EnrolStoreFake(fail_start=True), Photos()).handle(SUBJECT, cmd(), {}, 1)
    ).kind == "nak"


async def test_encryption_key_selection():
    assert active_key({"a": KEY}, None) == ("a", KEY)
    assert active_key({"a": KEY, "b": KEY}, None) is None
    assert active_key({"a": KEY, "b": KEY}, "b") == ("b", KEY)
    assert active_key({"a": KEY}, "zz") is None
    store = EnrolStoreFake()
    e = enroller(store, Photos(), keys={"a": KEY, "b": KEY}, max_attempts=1)
    await e.handle(SUBJECT, cmd(), {}, 1)
    assert store.completed[0]["error"] == "encryption_key_unavailable"


async def test_missing_photo_and_garbage_are_rejected_per_photo():
    photos = Photos({PREFIX + "a.jpg": b"not a jpeg"})
    store = EnrolStoreFake()
    await enroller(store, photos).handle(SUBJECT, cmd(), {}, 1)
    done = store.completed[0]
    assert done["error"] == "no_usable_face"
    assert {r["key"]: r["reason"] for r in done["rejected"]} == {
        "a.jpg": "unsupported_type",
        "b.jpg": "photo_missing",
        "c.jpg": "photo_missing",
    }


def test_enrol_quality_is_bounded():
    assert enrol_quality(1.0, 400, 1000) == 1.0
    assert 0 < enrol_quality(0.9, 80, 40) < enrol_quality(0.95, 200, 200) <= 1.0


# ------------------------------------------------------------------ durable work-queue dispatch
class Msg:
    def __init__(self, delivered: int = 1) -> None:
        self.subject = SUBJECT
        self.data = b"{}"
        self.headers = None
        self.metadata = type("M", (), {"num_delivered": delivered})()
        self.calls: list[tuple[str, Any]] = []

    async def ack(self) -> None:
        self.calls.append(("ack", None))

    async def nak(self, delay: float | None = None) -> None:
        self.calls.append(("nak", delay))

    async def term(self) -> None:
        self.calls.append(("term", None))

    async def in_progress(self) -> None:
        self.calls.append(("wip", None))


async def test_dispatch_work_maps_dispositions_and_heartbeats():
    seen: list[int] = []

    async def slow(subject: str, data: bytes, headers: dict[str, str], n: int) -> Disposition:
        seen.append(n)
        await asyncio.sleep(0.05)
        return Disposition.nak(7.0)

    m1 = Msg(delivered=3)
    await _dispatch_work(m1, slow, keepalive_s=0.01)
    assert seen == [3] and m1.calls[-1] == ("nak", 7.0) and ("wip", None) in m1.calls

    async def crash(*_a: Any) -> Disposition:
        raise RuntimeError("x")

    m2 = Msg()
    await _dispatch_work(m2, crash)
    assert m2.calls == [("nak", 30.0)]

    async def term(*_a: Any) -> Disposition:
        return Disposition.term("bad")

    m3 = Msg()
    await _dispatch_work(m3, term)
    assert m3.calls == [("term", None)]


# ------------------------------------------------------------------ service wiring
class StoreWithDelete(Store):
    def __init__(self) -> None:
        super().__init__()
        self.deleted: list[str] = []

    async def delete(self, keys: Any, bucket: str | None = None) -> None:
        self.deleted += list(keys)


@pytest.fixture
async def svc(tmp_path):
    cfg = tmp_path / "config.yaml"
    cfg.write_text(yaml.safe_dump(cfg_yaml([{"rule_id": "jewellery.staff.face_attendance"}])))
    settings = Settings(
        env="test",
        config_source="file",
        config_file=cfg,
        inference_backend="fake",
        spool_dir=tmp_path / "spool",
        state_dir=tmp_path / "state",
        event_schema_path=tmp_path / "missing.json",
        metrics_port=0,
        http_host="127.0.0.1",
        batch_timeout_ms=2,
        worker_count=1,
        worker_index=0,
        face_template_keys=json.dumps({"k1": base64.b64encode(KEY).decode()}),
    )
    bus = InMemoryBus()
    store = StoreWithDelete()
    enrol = EnrolStoreFake()
    s = Service(
        settings,
        bus=bus,
        snapshots=store,  # type: ignore[arg-type]
        intake_factory=lambda cam, fps: Idle(),
        enrol_store=enrol,
    )
    await s.start()
    yield s, bus, store, enrol
    await s.stop()


async def test_service_consumes_face_enrol_through_the_durable(svc):
    s, bus, store, enrol = svc
    assert bus.consumers[DURABLE][:2] == ("wm.cmd.face.enrol.*", "WM_CMD")
    store.objects[PREFIX + "a.jpg"] = jpeg(250)
    store.objects[PREFIX + "b.jpg"] = jpeg(240)
    # without face models the job is retried later (nak), nothing is stored
    [d] = await bus.deliver_work(SUBJECT, cmd())
    assert d.kind == "nak" and enrol.completed == []
    assert s.hub.fakes is not None
    s.hub.fakes.face = FakeFaceEngine(lambda _b: np.ones(128, np.float32))
    [d] = await bus.deliver_work(SUBJECT, cmd(), num_delivered=2)
    assert d.kind == "ack"
    [done] = enrol.completed
    assert done["error"] is None and len(done["templates"]) == 2
    assert sorted(store.deleted) == [PREFIX + "a.jpg", PREFIX + "b.jpg"]
    assert not bus.subjects("wm.event.")  # enrolment publishes nothing (no biometric data on the bus)


async def test_platform_config_changed_reloads_every_tenant(svc, monkeypatch):
    s, bus, _store, _enrol = svc
    calls: list[str] = []

    async def reload(tid: str, rebalance: bool = True) -> bool:
        calls.append(tid)
        return True

    monkeypatch.setattr(s, "reload_tenant", reload)
    payload = {
        "schema_version": 1,
        "tenant_id": PLATFORM_TENANT,
        "scope": "platform",
        "kind": "models",
        "op": "upsert",
    }
    await bus.deliver("wm.cmd.config.changed.global", json.dumps(payload).encode())
    await asyncio.sleep(1.2)
    assert calls == [TENANT]
    # a nil tenant on a tenant subject is not treated as platform scope
    calls.clear()
    await bus.deliver(
        f"wm.cmd.config.changed.{TENANT}", json.dumps({**payload, "scope": "platform"}).encode()
    )
    await asyncio.sleep(1.2)
    assert calls == []


# ------------------------------------------------------------------ config parsing (contracts §6)
def test_suppression_rows_are_validated_individually():
    good = {
        "id": "5b1f0b8e-1c1d-4f7a-9d41-3f6a3e0c2b10",
        "camera_id": CAM,
        "region": [0.1, 0.1, 0.5, 0.5],
        "exemplars": [{"embedding": [0.1, 0.2, 0.3], "snapshot_key": "x"}, [0.3, 0.2, 0.1], {"other": 1}],
        "status": "active",
    }
    bad = {"id": "x", "camera_id": CAM, "region": "nope"}
    out = _valid_suppressions(TENANT, [good, bad])
    assert out is not None and len(out) == 1
    assert out[0]["exemplars"] == [[0.1, 0.2, 0.3], [0.3, 0.2, 0.1]] and out[0]["tenant_id"] == TENANT
    assert _valid_suppressions(TENANT, None) is None


async def test_erp_records_query_uses_record_type_and_time_columns():
    seen: dict[str, Any] = {}

    def handler(req: httpx.Request) -> httpx.Response:
        table = req.url.path.rsplit("/", 1)[-1]
        if table == "erp_records":
            seen.update(dict(req.url.params))
            return httpx.Response(
                200,
                json=[
                    {
                        "site_id": SITE,
                        "record_type": "trip",
                        "vehicle_number": "TN01AB1234",
                        "data": {"seal_number": "S-9"},
                    }
                ],
            )
        if table == "sites":
            return httpx.Response(200, json=[{"id": SITE, "timezone": "Asia/Kolkata"}])
        return httpx.Response(200, json=[])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        src = SupabaseConfigSource("http://db", "k", client, [TENANT])
        cfg = await src.load_tenant(TENANT)
    assert seen["record_type"] == "in.(trip,lr,dock_schedule)"
    assert "scheduled_at.gte." in seen["or"] and "occurred_at.gte." in seen["or"]
    assert "kind" not in seen and "expected_at" not in seen
    site = cfg.sites[SITE]
    assert site.expected_plates == ["TN01AB1234"]
    assert list(site.expected_seals.values()) == ["S-9"]


async def test_snapshot_store_delete_uses_storage_prefixes_api():
    from vision_worker.publisher import SnapshotStore

    seen: list[tuple[str, str, Any]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.method, req.url.path, json.loads(req.content)))
        return httpx.Response(200, json=[])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        st = SnapshotStore("http://sb", "key", "snapshots", client)
        await st.delete([PREFIX + "a.jpg"], bucket="imports")
        with pytest.raises(ValueError):
            await st.delete(["../x"], bucket="imports")
    assert seen == [("DELETE", "/storage/v1/object/imports", {"prefixes": [PREFIX + "a.jpg"]})]


def test_rejection_reasons_match_the_contract():
    """One enum: contracts/schemas/face.enrol.result.json lists every reason the worker can emit."""
    import json as _json
    from pathlib import Path as _Path

    from vision_worker.face_enrol import JOB_ERRORS, REJECTION_REASONS
    from vision_worker.models.faces import ENROL_REASONS

    schema = _json.loads(
        (_Path(__file__).resolve().parents[4] / "contracts/schemas/face.enrol.result.json").read_text()
    )
    assert list(REJECTION_REASONS) == schema["$defs"]["rejection_reason"]["enum"]
    assert set(ENROL_REASONS) <= set(REJECTION_REASONS)
    assert [e for e in schema["properties"]["error"]["enum"] if e is not None] == list(JOB_ERRORS)
    item = schema["properties"]["rejected"]["items"]
    result = {
        "status": "failed",
        "error": "no_usable_face",
        "rejected": [{"key": "0.jpg", "reason": "blurry"}],
    }
    jsonschema.validate(result, schema)
    assert item["required"] == ["reason"]
