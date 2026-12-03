"""Config / plumbing for the backlog features: DB zone-kind aliases, tenant suppressions + flags,
Supabase optional tables, verifier VLM question + cost, model hub optional models, emergency arm,
core-NATS queue subscriptions, registry licence entries."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.helpers import CAM, OTHER_TENANT, SITE, TENANT, ist
from tests.unit.test_engine_and_worker import tenant_cfg
from vision_worker.appearance import HistogramEmbedder
from vision_worker.bus import InMemoryBus
from vision_worker.config_store import SupabaseConfigSource, validate_tenant
from vision_worker.domain import VerificationStatus, never_suppress
from vision_worker.emergency import EmergencyState
from vision_worker.geometry import Zone, ZoneKind
from vision_worker.model_hub import SECONDARY_MODELS, FakeModels, ModelHub
from vision_worker.models.registry import ModelRegistry
from vision_worker.verification import CircuitBreaker, HttpVerifier

ML = Path(__file__).resolve().parents[4] / "ml" / "models.yaml"


@pytest.mark.parametrize(
    ("db", "kind"),
    [
        ("entrance", ZoneKind.DOOR),
        ("door_line", ZoneKind.LINE),
        ("counter_staff", ZoneKind.STAFF),
        ("counter_customer", ZoneKind.CUSTOMER),
        ("perimeter", ZoneKind.OUTSIDE),
        ("yard", ZoneKind.GENERIC),
        ("privacy_mask", ZoneKind.PRIVACY_MASK),
        ("shutter", ZoneKind.SHUTTER),
    ],
)
def test_db_zone_kind_aliases(db, kind):
    poly = ((0, 0), (1, 0)) if kind is ZoneKind.LINE else ((0, 0), (1, 0), (1, 1))
    assert Zone(id="z", kind=db, polygon=poly).kind is kind


def test_never_suppress_helper():
    assert never_suppress("logistics.safety.fire_smoke") and never_suppress("platform.emergency.anything")
    assert not never_suppress("jewellery.security.after_hours_intrusion")


def test_tenant_suppressions_validation_flags_and_camera_defaults():
    raw = tenant_cfg().model_dump(mode="json")
    raw["flags"] = {"appearance_search": True}
    raw["custom_rule_vlm_cap_paise"] = 2500
    raw["suppressions"] = [
        {"id": "a", "tenant_id": TENANT, "camera_id": CAM, "region": [0, 0, 0.5, 0.5]},
        {
            "id": "b",
            "tenant_id": TENANT,
            "camera_id": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            "region": [0, 0, 1, 1],
        },
    ]
    t = validate_tenant(raw)
    assert t.appearance_search and t.custom_rule_vlm_cap_paise == 2500
    assert [e.id for e in t.suppressions_for(CAM) or []] == ["a"]
    cam = t.cameras[0]
    assert cam.heatmap.enabled is False and cam.escrow.enabled is True and cam.quality_enabled is True
    raw["suppressions"][0]["tenant_id"] = OTHER_TENANT
    with pytest.raises(ValueError):
        validate_tenant(raw)
    assert tenant_cfg().suppressions_for(CAM) is None


async def test_supabase_source_reads_backlog_tables_and_tolerates_missing_ones():
    calls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        table = req.url.path.rsplit("/", 1)[-1]
        calls.append(table)
        rows: dict[str, Any] = {
            "sites": [{"id": SITE, "timezone": "Asia/Kolkata", "business_hours": None}],
            "cameras": [{"id": CAM, "site_id": SITE, "name": "Dock 1", "heatmap": {"enabled": True}}],
            "zones": [
                {"id": "z1", "camera_id": CAM, "kind": "entrance", "polygon": [[0, 0], [1, 0], [1, 1]]}
            ],
            "rule_configs": [],
            "feature_flags": [
                {"key": "custom_rule_vlm_cap_paise", "enabled": True, "value": {"value": 1200}}
            ],
            "erp_records": [{"site_id": SITE, "vehicle_number": "TN 01 AB 1234", "seal_number": "SL-9"}],
            "dock_assignments": [
                {"site_id": SITE, "dock_key": "d1", "shipment_ref": "SHP-1", "lr_number": "LR-2"}
            ],
        }
        if table == "suppression_rules":
            return httpx.Response(404, json={"message": "relation does not exist"})
        return httpx.Response(200, json=rows.get(table, []))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        src = SupabaseConfigSource("http://sb:8000", "key", client, [TENANT])
        t = await src.load_tenant(TENANT)
    assert "suppression_rules" in calls and t.suppressions is None
    site = t.sites[SITE]
    assert site.dock_assignments == {"d1": {"shipment_ref": "SHP-1", "lr_number": "LR-2"}}
    assert site.expected_seals == {"TN01AB1234": "SL-9"}
    assert t.custom_rule_vlm_cap_paise == 1200
    cam = t.cameras[0]
    assert cam.heatmap.enabled and cam.zones[0].kind is ZoneKind.DOOR
    ctx = t.context_for(cam)
    assert ctx.dock_refs["d1"]["lr_number"] == "LR-2" and ctx.expected_seals["TN01AB1234"] == "SL-9"


async def test_verifier_sends_vlm_question_top_level_and_reads_cost():
    bodies: list[dict[str, Any]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(req.content))
        return httpx.Response(
            200, json={"status": "verified", "score": 0.9, "cost_paise": 12.4, "reason": "ok"}
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        v = HttpVerifier("http://ai-brain:8070", 2.0, CircuitBreaker(5, 30), client)
        res = await v.verify(
            {}, [b"x"], {"rule_id": "custom.p.x", "vlm_question": "Is it so?", "rule_source": "prompt"}
        )
    b = bodies[0]
    assert b["vlm_question"] == "Is it so?" and b["rule_source"] == "prompt"
    assert "vlm_question" not in b["policy"] and b["policy"]["rule_id"] == "custom.p.x"
    assert res.status is VerificationStatus.VERIFIED and res.cost_paise == 12
    assert "cost_paise" not in res.to_wire()  # internal only


def test_emergency_arm_disarm_scopes_and_expiry():
    em = EmergencyState()
    em.apply(TENANT, {"action": "arm", "scope": {"type": "site", "id": SITE}})
    assert em.is_armed(TENANT, SITE, CAM) and not em.is_armed(OTHER_TENANT, SITE, CAM)
    em.apply(TENANT, {"action": "disarm", "scope": {"type": "site", "id": SITE}})
    assert not em.is_armed(TENANT, SITE, CAM)
    em.apply(TENANT, {"action": "arm", "scope": {"type": "camera", "id": CAM}, "until": ist(1).isoformat()})
    assert not em.is_armed(TENANT, SITE, CAM)  # already expired


def test_model_hub_backlog_capabilities_and_appearance_fallback():
    assert {"smoking", "body_pose", "shutter", "seal_ocr"} <= set(SECONDARY_MODELS)
    hub = ModelHub(None, fakes=FakeModels())
    assert hub.secondary("smoking", TENANT) is None and hub.secondary("seal_ocr", TENANT) is None
    assert isinstance(hub.appearance_embedder(TENANT), HistogramEmbedder)


def test_model_hub_optional_models_missing_artifacts_disable_gracefully(tmp_path):
    reg = ModelRegistry.from_yaml(ML, tmp_path / "no-models", {})
    hub = ModelHub(reg)
    assert hub.secondary("smoking", TENANT) is None  # missing artifact: capability off, no crash
    assert hub.secondary("shutter", TENANT) is None
    assert isinstance(hub.appearance_embedder(TENANT), HistogramEmbedder)
    with pytest.raises(Exception):
        hub.secondary("plate", TENANT)


def test_registry_has_licensed_backlog_models():
    reg = ModelRegistry.from_yaml(ML, Path("/nonexistent"), {})
    for name in ("attr-smoking", "attr-shutter-state", "seal-ocr", "reid-appearance"):
        spec = reg.resolve(name, TENANT)
        assert spec.licence in ("Apache-2.0", "MIT") and spec.weights_licence in (
            "Apache-2.0",
            "Proprietary-WatchMAN",
        )
    assert reg.resolve("reid-appearance", TENANT).task == "embedding"


async def test_in_memory_bus_queue_subscription_recorded():
    bus = InMemoryBus()
    got: list[str] = []

    async def h(s, d, hd):
        got.append(s)

    await bus.subscribe("wm.cmd.rule_test.request.*", h, queue="vision-worker-rule-test")
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", b"{}")
    assert got and bus.queues["wm.cmd.rule_test.request.*"] == "vision-worker-rule-test"
