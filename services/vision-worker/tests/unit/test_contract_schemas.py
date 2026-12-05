"""Payloads produced by the backlog features validate against the contract additions
(contracts/additions/schemas/vision-worker/*.json)."""

from __future__ import annotations

import json
from datetime import timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from jsonschema import Draft202012Validator, FormatChecker

from tests.helpers import CAM, SITE, TENANT, ist, tr
from tests.unit.test_rule_test_and_app import published, request, settle, svc  # noqa: F401
from vision_worker.analytics import HeatmapAccumulator, HeatmapConfig
from vision_worker.appearance import EMBED_DIM, AppearanceRecord, HistogramEmbedder
from vision_worker.camera_extras import CameraExtras, ExtrasConfig
from vision_worker.escrow import KeyframeSelector
from vision_worker.learned_suppression import SuppressionFeedback, build_proposal
from vision_worker.quality import QualityReport
from vision_worker.rules.custom import CustomRuleSpec

SCHEMAS = Path(__file__).resolve().parents[4] / "contracts" / "additions" / "schemas" / "vision-worker"


def validate(name: str, payload: Any) -> None:
    schema = json.loads((SCHEMAS / f"{name}.json").read_text())
    Draft202012Validator.check_schema(schema)
    errors = sorted(
        Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(payload), key=str
    )
    assert not errors, [f"{list(e.absolute_path)}: {e.message}" for e in errors]


def extras() -> CameraExtras:
    return CameraExtras(TENANT, SITE, CAM, [], "Asia/Kolkata", ExtrasConfig(), HistogramEmbedder())


def test_all_schema_files_are_valid_draft_2020_12():
    names = sorted(p.stem for p in SCHEMAS.glob("*.json"))
    assert len(names) >= 10
    for n in names:
        Draft202012Validator.check_schema(json.loads((SCHEMAS / f"{n}.json").read_text()))


def test_quality_heatmap_escrow_appearance_hits_payloads():
    x = extras()
    rep = QualityReport(
        overall=0.4,
        scores={"sharpness": 0.4, "noise": 0.9},
        issues=["blur"],
        metrics={"lap_var": 12.5},
        profile="night",
        obstructed_cells=[3, 7],
    )
    validate("health.quality", x._quality_msg(rep, ist(12)).payload)

    hm = HeatmapAccumulator(HeatmapConfig(enabled=True, grid_w=4, grid_h=4, min_visits_per_cell=1))
    for i in range(60):
        hm.observe([tr("a", "person", (0.1, 0.2, 0.2, 0.7))], ist(11, 59) + timedelta(seconds=i * 2), [])
    bucket = hm.flush()
    assert bucket is not None
    validate("event.heatmap", x._heatmap_msg(bucket).payload)

    sel = KeyframeSelector.immediate(
        ist(12).timestamp(), b"jpeg", [tr("p", "person", (0, 0, 1, 1))], "critical_event"
    )
    msg = x._escrow_msg(sel)
    msg.payload["event_id"] = "0192f0d4-58a2-7c3b-8d4e-5f6a7b8c9d0e"
    validate("cmd.escrow.keyframe", msg.payload)

    vec = np.ones(EMBED_DIM, np.float32) / np.sqrt(EMBED_DIM)
    rec = AppearanceRecord("t1", "person", ist(12).timestamp(), ist(12, 1).timestamp(), vec,
                           "hsv-parts-v1@1.0.0", {"upper_color": "red", "lower_color": "black"}, 5,
                           np.zeros((64, 32, 3), np.uint8))  # fmt: skip
    validate("event.appearance", x._appearance_msg(rec).payload)
    validate("event.suppression_hits", x._hits_msg({"s1": (3, ist(12))}, ist(12, 1)).payload)


def test_suppression_proposal_and_command_payloads():
    fb = SuppressionFeedback.model_validate(
        {
            "feedback_id": "0b6f9d3e-4a43-4c39-9a0f-3d2b8f1d5c11",
            "tenant_id": TENANT,
            "site_id": SITE,
            "camera_id": CAM,
            "event_id": "0192f0d4-58a2-7c3b-8d4e-5f6a7b8c9d0e",
            "rule_id": "jewellery.security.after_hours_intrusion",
            "objects": [{"class": "person", "bbox": [0.1, 0.2, 0.1, 0.6]}],
            "detected_at": ist(23).isoformat(),
            "actor_id": "u1",
            "time_scoped": True,
        }
    )
    vec = (np.ones(EMBED_DIM) / np.sqrt(EMBED_DIM)).astype(np.float32)
    p = build_proposal(fb, [("hsv-parts-v1@1.0.0", vec)], "Asia/Kolkata", ist(23, 5))
    validate("event.suppression_proposed", p)
    validate("cmd.suppression", {"action": "propose", **fb.model_dump(mode="json", by_alias=True)})
    entry = {
        "id": "s1",
        "tenant_id": TENANT,
        "camera_id": CAM,
        "region": [0, 0, 0.5, 0.5],
        "status": "active",
    }
    validate(
        "cmd.suppression",
        {"schema_version": 1, "tenant_id": TENANT, "action": "upsert", "suppression": entry},
    )
    validate("cmd.suppression", {"action": "revoke", "camera_id": CAM, "suppression_id": "s1"})
    with pytest.raises(AssertionError):
        validate("cmd.suppression", {"action": "revoke", "camera_id": CAM})


def test_custom_rule_spec_examples_match_the_runtime_model():
    native = {"name": "Phone at counter", "classes": ["phone"], "condition": "present", "duration_s": 5,
              "vlm": {"question": "Is a phone photographing the trays?"}}  # fmt: skip
    CustomRuleSpec.model_validate(native)
    validate("custom.rule.spec", native)
    validate("custom.rule.spec", {"trigger": {"classes": ["cell_phone"], "condition": "presence"}})


async def test_rule_test_request_and_result_payloads(svc):  # noqa: F811
    s, bus, _ = svc
    req = request()
    validate("cmd.rule_test.request", req)
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(req).encode())
    await settle(s)
    bad = request(job_id="6f3c1e2a-9b8d-4c7e-a6f5-0e1d2c3b4a59", rule={"rule_id": "nope.not.a_rule"})
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(bad).encode())
    await settle(s)
    rejected = {"job_id": "7f3c1e2a-9b8d-4c7e-a6f5-0e1d2c3b4a59", "tenant_id": TENANT, "source": {}}
    await bus.deliver(f"wm.cmd.rule_test.request.{TENANT}", json.dumps(rejected).encode())
    await settle(s)
    results = published(bus, f"wm.event.rule_test.result.{TENANT}")
    assert [r["status"] for r in results] == ["ok", "error", "rejected"]
    for r in results:
        validate("event.rule_test.result", r)
