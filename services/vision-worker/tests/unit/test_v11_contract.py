"""Contract v1.1 integration: R2 emergency shape, R3 unverified, R5 bearer, R6 DB names (encrypted face
templates, model pins), R1/R9 clip-request subject. Payloads are validated against
contracts/schemas/*.json."""

from __future__ import annotations

import base64
import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import jsonschema
import numpy as np
import pytest

from tests.helpers import CAM, OTHER_TENANT, SITE, TENANT
from vision_worker.bus import InMemoryBus
from vision_worker.config import Settings
from vision_worker.config_store import SupabaseConfigSource, _pin_flags, templates_from_rows
from vision_worker.domain import Candidate, Severity, VerificationStatus
from vision_worker.emergency import EmergencyState
from vision_worker.face_crypto import (
    TemplateDecryptError,
    decrypt_template,
    encrypt_template,
    parse_keyring,
)
from vision_worker.intake.mjpeg import MjpegSource
from vision_worker.publisher import EventPublisher, SchemaValidator, build_event, clip_request_subject
from vision_worker.spool import DiskSpool
from vision_worker.verification import (
    CircuitBreaker,
    HttpVerifier,
    VerificationResult,
    verify_candidate,
)

SCHEMAS = Path(__file__).resolve().parents[4] / "contracts" / "schemas"
TOKEN = "t" * 40


def schema_validator(name: str) -> Any:
    schema = json.loads((SCHEMAS / name).read_text())
    cls = jsonschema.validators.validator_for(schema)
    return cls(schema, format_checker=jsonschema.FormatChecker())


def cand(
    severity: Severity = Severity.CRITICAL, rule_id: str = "jewellery.security.after_hours_intrusion"
) -> Candidate:
    now = datetime.now(UTC)
    return Candidate(
        rule_id=rule_id,
        pack=".".join(rule_id.split(".")[:2]),
        severity=severity,
        started_at=now,
        detected_at=now,
        confidence=0.9,
    )


# ------------------------------------------------------------------------------ R6 face templates
KEY = os.urandom(32)
KEYS = {"k1": KEY}


def emb(seed: int = 1) -> np.ndarray:
    return np.random.default_rng(seed).normal(size=128).astype(np.float32)


def row(**over: Any) -> dict[str, Any]:
    nonce = os.urandom(12)
    r = {
        "staff_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "template_id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        "embedding": encrypt_template(emb(), KEY, nonce),
        "nonce": base64.b64encode(nonce).decode(),
        "key_id": "k1",
        "algo": "aes-256-gcm",
        "encrypted": True,
        "consent_active": True,
        "model": "sface",
    }
    r.update(over)
    return r


def test_P10_encrypted_template_decrypts_with_separate_or_embedded_nonce():
    v = decrypt_template(row(), KEYS)
    np.testing.assert_allclose(v, emb())
    nonce = os.urandom(12)
    embedded = row(embedding=encrypt_template(emb(), KEY, nonce, embed_nonce=True), nonce=None)
    np.testing.assert_allclose(decrypt_template(embedded, KEYS), emb())
    tpl = templates_from_rows(TENANT, [row()], KEYS)
    assert len(tpl) == 1 and abs(float(np.linalg.norm(tpl[0].embedding)) - 1.0) < 1e-5


@pytest.mark.parametrize(
    "bad",
    [
        {"key_id": "unknown"},
        {"algo": "xchacha20-poly1305"},
        {"encrypted": False},
        {"embedding": None},
        {"embedding": "!!notbase64!!"},
        {"nonce": base64.b64encode(b"short").decode()},
    ],
)
def test_P10_decrypt_failures_are_rejected(bad):
    with pytest.raises(TemplateDecryptError):
        decrypt_template(row(**bad), KEYS)


def test_P10_wrong_key_or_tampered_ciphertext_never_loads_garbage():
    other = {"k1": os.urandom(32)}
    with pytest.raises(TemplateDecryptError, match="authentication"):
        decrypt_template(row(), other)
    r = row()
    raw = bytearray(base64.b64decode(r["embedding"]))
    raw[3] ^= 0x01
    r["embedding"] = base64.b64encode(bytes(raw)).decode()
    with pytest.raises(TemplateDecryptError):
        decrypt_template(r, KEYS)
    # in a batch: the bad and the consent-withdrawn rows are skipped, the good one is kept
    rows = [
        r,
        row(consent_active=False, embedding=None),
        row(staff_id="cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
    ]
    assert [t.staff_id for t in templates_from_rows(TENANT, rows, KEYS)] == [
        "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
    ]
    assert templates_from_rows(TENANT, [row()], {}) == []  # no keys configured => nothing loads


def test_P10_keyring_parsing():
    assert parse_keyring(None) == {}
    k = base64.b64encode(KEY).decode()
    assert parse_keyring(json.dumps({"k1": k})) == {"k1": KEY}
    for bad in ("[1]", "{", json.dumps({"k1": "nope!"}), json.dumps({"k1": base64.b64encode(b"x").decode()})):
        with pytest.raises(ValueError):
            parse_keyring(bad)


async def test_R6_supabase_source_calls_rpc_and_decrypts():
    seen: dict[str, Any] = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["path"] = req.url.path
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, json=[row(), row(key_id="gone")])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        src = SupabaseConfigSource("http://sb:8000", "svc", client, [TENANT], face_keys=KEYS)
        tpl = await src.staff_templates(TENANT)
    assert seen["path"] == "/rest/v1/rpc/vision_staff_face_templates"
    assert seen["body"] == {"p_tenant_id": TENANT}
    assert len(tpl) == 1


def test_R6_model_pin_flags_read_value_version():
    flags = [
        {"key": "model_pin:detector-general", "enabled": True, "value": {"version": "1.2.0"}},
        {"key": "model_pin:sface", "enabled": True, "value": '{"version": "2.0.1"}'},
        {"key": "model_pin:anpr", "enabled": False, "value": {"version": "9.9.9"}},  # rolled back
        {"key": "model_pin:broken", "enabled": True, "value": {"ver": "x"}},
        {"key": "model_pin:legacy", "enabled": True, "value": "0.3.0"},
        {"key": "jewellery.something", "enabled": True, "value": {"version": "1"}},
    ]
    assert _pin_flags(flags) == {
        "model_pin:detector-general": "1.2.0",
        "model_pin:sface": "2.0.1",
        "model_pin:legacy": "0.3.0",
    }


# ------------------------------------------------------------------------------ R2 emergency
def r2(action: str, scope: dict[str, Any], tenant: str | None = TENANT, **kw: Any) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "emergency_id": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        "tenant_id": tenant,
        "scope": scope,
        "action": action,
        "reason": "drill",
        "actor_id": "user-1",
        "source": "web",
        "at": "2026-12-01T00:00:00Z",
        **kw,
    }


def test_R2_canonical_payloads_validate_and_apply():
    v = schema_validator("cmd.emergency.json")
    e = EmergencyState()
    p = r2("lockdown", {"type": "site", "tenant_id": TENANT, "site_id": SITE})
    assert not list(v.iter_errors(p))
    assert e.apply(TENANT, p)
    assert e.is_lockdown(TENANT, SITE, CAM) and not e.is_lockdown(TENANT, "other", CAM)
    assert e.apply(TENANT, r2("lift_lockdown", {"type": "site", "tenant_id": TENANT, "site_id": SITE}))
    assert not e.is_lockdown(TENANT, SITE, CAM)
    e.apply(TENANT, r2("pause_analysis", {"type": "tenant", "tenant_id": TENANT}))
    assert e.is_paused(TENANT, SITE, CAM) and not e.is_paused(OTHER_TENANT, SITE, CAM)
    e.apply(TENANT, r2("resume_analysis", {"type": "tenant", "tenant_id": TENANT}))
    assert not e.is_paused(TENANT, SITE, CAM)
    e.apply("global", r2("pause_analysis", {"type": "global"}, tenant=None))
    assert e.is_paused(OTHER_TENANT, SITE, CAM)


def test_R2_panic_arms_lockdown_rules_for_scope():
    e = EmergencyState()
    e.apply(TENANT, r2("panic", {"type": "camera", "tenant_id": TENANT, "camera_id": CAM}))
    assert e.is_lockdown(TENANT, SITE, CAM) and not e.is_lockdown(TENANT, SITE, "other-cam")
    e.apply(TENANT, r2("end_panic", {"type": "camera", "tenant_id": TENANT, "camera_id": CAM}))
    assert not e.is_lockdown(TENANT, SITE, CAM)


def test_R2_foreign_tenant_scope_or_body_rejected():
    e = EmergencyState()
    assert not e.apply(TENANT, r2("pause_analysis", {"type": "tenant", "tenant_id": OTHER_TENANT}))
    assert not e.apply(TENANT, r2("pause_analysis", {"type": "tenant"}, tenant=OTHER_TENANT))
    assert not e.is_paused(OTHER_TENANT, SITE, CAM) and not e.is_paused(TENANT, SITE, CAM)
    assert not e.apply(TENANT, r2("mute", {"type": "tenant", "tenant_id": TENANT}))  # not ours


# ------------------------------------------------------------------------------ R3 unverified
class DownVerifier:
    async def verify(
        self, event: dict[str, Any], frames: list[bytes], policy: dict[str, Any]
    ) -> VerificationResult:
        return VerificationResult(
            VerificationStatus.UNVERIFIED, provider="ai-brain", reason="all_providers_failed"
        )


@pytest.mark.parametrize(
    ("severity", "publish"), [(Severity.CRITICAL, True), (Severity.HIGH, True), (Severity.MEDIUM, False)]
)
async def test_R3_all_verifiers_failed_is_unverified_and_only_high_published(severity, publish):
    out = await verify_candidate(
        cand(severity),
        DownVerifier(),
        {},
        [b"x"],
        min_severity=Severity.MEDIUM,
        publish_rejected=True,
        on_unavailable=None,
    )
    assert out.result.status is VerificationStatus.UNVERIFIED
    assert out.publish is publish


async def test_R3_rejected_still_published_by_default():
    class Rejecting:
        async def verify(self, *a: Any) -> VerificationResult:
            return VerificationResult(VerificationStatus.REJECTED, reason="shadow")

    out = await verify_candidate(
        cand(Severity.HIGH),
        Rejecting(),
        {},
        [b"x"],
        min_severity=Severity.MEDIUM,
        publish_rejected=True,
        on_unavailable=None,
    )
    assert out.publish and out.result.status is VerificationStatus.REJECTED


@pytest.mark.parametrize("status", ["unverified", "rejected"])
def test_R3_event_with_verification_status_validates_against_contract(status):
    v = schema_validator("event.detected.json")
    ev = build_event(
        cand(),
        event_id="01900000-0000-7000-8000-000000000001",
        tenant_id=TENANT,
        site_id=SITE,
        camera_id=CAM,
        verification=VerificationResult(VerificationStatus(status), reason="x"),
        snapshot_key=None,
        clip_request_id=None,
        trace_id="a" * 32,
    )
    assert not [e.message for e in v.iter_errors(ev)]
    assert not SchemaValidator(SCHEMAS / "event.detected.json").errors(ev)


def test_R9_plate_seen_event_validates_against_contract():
    c = cand(Severity.INFO, "logistics.gate.plate_seen")
    c.attributes.update({"direction": "entry", "plate": "TN01AB1234", "vehicle_class": "truck"})
    ev = build_event(
        c,
        event_id="01900000-0000-7000-8000-000000000002",
        tenant_id=TENANT,
        site_id=SITE,
        camera_id=CAM,
        verification=VerificationResult(VerificationStatus.SKIPPED, reason="not_required"),
        snapshot_key=None,
        clip_request_id=None,
        trace_id="b" * 32,
    )
    assert not [e.message for e in schema_validator("event.detected.json").iter_errors(ev)]


# ------------------------------------------------------------------------------ R1/R9 clip request
async def test_R1_clip_request_subject_carries_camera_and_validates(tmp_path):
    bus = InMemoryBus()
    pub = EventPublisher(bus, DiskSpool(tmp_path, 1 << 20), SchemaValidator(None), None)
    await pub.request_clip(cand(), TENANT, SITE, CAM.upper(), "01900000-0000-7000-8000-000000000003", None)
    subject, data, headers = bus.published[0]
    assert subject == f"wm.cmd.clip.request.{TENANT}.{CAM}"  # canonical lowercase for partitioning
    body = json.loads(data)
    assert not [e.message for e in schema_validator("cmd.clip.request.json").iter_errors(body)]
    assert headers["Nats-Msg-Id"] == body["request_id"]
    with pytest.raises(ValueError):
        clip_request_subject(TENANT, "cam.with.dots")


# ------------------------------------------------------------------------------ R5 bearer
async def test_R5_verifier_sends_internal_bearer_and_401_is_unavailable():
    seen: list[str | None] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req.headers.get("authorization"))
        if req.headers.get("authorization") != f"Bearer {TOKEN}":
            return httpx.Response(401)
        return httpx.Response(200, json={"status": "verified", "provider": "p", "score": 0.9})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        good = HttpVerifier(
            "http://ai-brain:8070", 2.0, CircuitBreaker(5, 30), client, {"Authorization": f"Bearer {TOKEN}"}
        )
        res = await good.verify({}, [b"x"], {})
        assert res.status is VerificationStatus.VERIFIED and seen[-1] == f"Bearer {TOKEN}"
        bad = HttpVerifier("http://ai-brain:8070", 2.0, CircuitBreaker(5, 30), client)
        out = await verify_candidate(
            cand(), bad, {}, [b"x"], min_severity=Severity.MEDIUM, publish_rejected=True, on_unavailable=None
        )
        assert out.result.status is VerificationStatus.UNVERIFIED and out.publish


async def test_R5_ai_brain_unverified_reply_does_not_open_breaker():
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"status": "unverified", "reason": "all providers down"})

    br = CircuitBreaker(1, 30)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        v = HttpVerifier("http://ai-brain:8070", 2.0, br, client)
        res = await v.verify({}, [b"x"], {})
    assert res.status is VerificationStatus.UNVERIFIED and br.allow()


async def test_R5_mjpeg_intake_sends_bearer():
    seen: dict[str, Any] = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["auth"] = req.headers.get("authorization")
        seen["url"] = str(req.url)
        return httpx.Response(401)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        src = MjpegSource(
            client,
            "http://stream-gateway-1.sg:8090",
            CAM,
            3,
            640,
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
        with pytest.raises(httpx.HTTPStatusError):
            async for _ in src._stream_once(__import__("asyncio").get_running_loop()):
                pass
    assert seen["auth"] == f"Bearer {TOKEN}"
    assert seen["url"].startswith(f"http://stream-gateway-1.sg:8090/v1/cameras/{CAM}/mjpeg")


def test_R5_settings_internal_token(monkeypatch):
    base = {"config_source": "file", "config_file": "/x.yaml"}
    s = Settings(**base, internal_api_token=TOKEN)
    assert s.internal_headers() == {"Authorization": f"Bearer {TOKEN}"}
    assert Settings(**base).internal_headers() == {}
    monkeypatch.setenv("WM_INTERNAL_TOKEN", TOKEN)  # legacy name accepted
    assert Settings(**base).internal_headers() == {"Authorization": f"Bearer {TOKEN}"}
    monkeypatch.delenv("WM_INTERNAL_TOKEN")
    with pytest.raises(ValueError, match="INTERNAL_API_TOKEN"):
        Settings(**base, env="prod")
    s = Settings(
        **base,
        stream_gateway_shards=3,
        stream_gateway_headless="stream-gateway-headless.watchman.svc.cluster.local",
    )
    assert s.stream_gateway_shards == 3
