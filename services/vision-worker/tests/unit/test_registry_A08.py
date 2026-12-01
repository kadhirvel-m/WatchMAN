"""A08 model update regression: version pinning, canary cohorts, rollback, integrity, licence gate."""

from __future__ import annotations

import hashlib
import importlib.util
import sys
from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError

from vision_worker.models.registry import (
    IntegrityError,
    LicenceError,
    ModelRegistry,
    ModelSpec,
    check_licence,
    tenant_bucket,
)


def spec(version, status="stable", **kw):
    base = dict(
        name="det",
        task="detection",
        family="rf-detr",
        version=version,
        licence="Apache-2.0",
        file=f"det/{version}/model.onnx",
        sha256="TBD",
        input_size=(64, 64),
        classes=("person",),
    )
    base.update(kw)
    return ModelSpec(status=status, **base)


def test_repo_models_yaml_is_valid_and_permissive(repo_root):
    reg = ModelRegistry.from_yaml(repo_root / "ml" / "models.yaml", Path("/models"))
    assert "detector-jewellery" in reg.names()
    assert reg.resolve("detector-jewellery").version == "1.0.0"
    for name in reg.names():
        for s in reg.versions(name):
            check_licence(s.licence)


@pytest.mark.parametrize(
    "lic", ["AGPL-3.0", "GPL-3.0-only", "CC-BY-NC-4.0", "research-only", "OpenRAIL", "SSPL-1.0"]
)
def test_A08_licence_gate_rejects_copyleft_and_non_commercial(lic):
    with pytest.raises((LicenceError, ValidationError)):
        spec("1.0.0", licence=lic)
    with pytest.raises((LicenceError, ValidationError)):
        spec("1.0.0", weights_licence=lic)


def test_A08_resolution_order_pin_canary_stable(tmp_path):
    reg = ModelRegistry(
        [spec("1.0.0"), spec("1.1.0"), spec("1.2.0", "canary", canary_tenants=("t-canary",))], tmp_path
    )
    assert reg.resolve("det").version == "1.1.0"
    assert reg.resolve("det", "t-other").version == "1.1.0"
    assert reg.resolve("det", "t-canary").version == "1.2.0"
    reg.pin("det", "1.0.0", tenant_id="t-canary")  # tenant pin beats canary
    assert reg.resolve("det", "t-canary").version == "1.0.0"
    reg.pin("det", "1.0.0")
    assert reg.resolve("det", "t-other").version == "1.0.0"
    with pytest.raises(KeyError):
        reg.pin("det", "9.9.9")


def test_A08_canary_percentage_is_deterministic_per_tenant(tmp_path):
    reg = ModelRegistry([spec("1.0.0"), spec("2.0.0", "canary", canary_percent=25)], tmp_path)
    tenants = [f"tenant-{i}" for i in range(400)]
    on = [t for t in tenants if reg.resolve("det", t).version == "2.0.0"]
    assert 0.15 < len(on) / len(tenants) < 0.35
    assert all(reg.resolve("det", t).version == "2.0.0" for t in on)  # stable assignment
    assert all((tenant_bucket(t, "det") < 25) for t in on)


def test_A08_one_click_rollback_to_previous_stable(tmp_path):
    reg = ModelRegistry([spec("1.0.0"), spec("1.1.0"), spec("1.2.0")], tmp_path)
    assert reg.resolve("det", "t1").version == "1.2.0"
    assert reg.rollback("det", "t1").version == "1.1.0"
    assert reg.resolve("det", "t1").version == "1.1.0"
    assert reg.resolve("det", "t2").version == "1.2.0"  # rollback scoped to the tenant
    reg.rollback("det")
    assert reg.resolve("det", "t2").version == "1.1.0"
    reg.rollback("det")
    with pytest.raises(KeyError):
        reg.rollback("det")


def test_A08_sha256_integrity_enforced_and_path_traversal_blocked(tmp_path):
    f = tmp_path / "det" / "1.0.0" / "model.onnx"
    f.parent.mkdir(parents=True)
    f.write_bytes(b"onnx-bytes")
    good = hashlib.sha256(b"onnx-bytes").hexdigest()
    reg = ModelRegistry(
        [
            spec("1.0.0", sha256=good),
            spec("1.1.0", sha256="0" * 64, file="det/1.0.0/model.onnx"),
            spec("1.2.0"),
        ],
        tmp_path,
    )
    assert reg.verified_path(reg.get("det", "1.0.0")) == f.resolve()
    with pytest.raises(IntegrityError, match="mismatch"):
        reg.verified_path(reg.get("det", "1.1.0"))
    with pytest.raises(IntegrityError, match="not recorded"):
        reg.verified_path(reg.get("det", "1.2.0"))
    evil = ModelRegistry([spec("1.0.0", file="../../etc/passwd", sha256=good)], tmp_path)
    with pytest.raises(IntegrityError, match="escapes"):
        evil.verified_path(evil.get("det", "1.0.0"))


def test_duplicate_versions_rejected(tmp_path):
    with pytest.raises(ValueError):
        ModelRegistry([spec("1.0.0"), spec("1.0.0")], tmp_path)


def _load_checker(repo_root):
    p = repo_root / "ml" / "scripts" / "check_licences.py"
    sp = importlib.util.spec_from_file_location("check_licences", p)
    mod = importlib.util.module_from_spec(sp)
    sys.modules["check_licences"] = mod
    sp.loader.exec_module(mod)
    return mod


def test_licence_checker_script_fails_on_agpl_and_denied_family(repo_root, tmp_path):
    mod = _load_checker(repo_root)
    assert mod.main(["--models", str(repo_root / "ml" / "models.yaml")]) == 0
    bad = {
        "models": [
            {"name": "x", "version": "1.0.0", "licence": "AGPL-3.0", "family": "detr"},
            {"name": "y", "version": "1.0.0", "licence": "Apache-2.0", "family": "ultralytics-yolov8"},
            {
                "name": "z",
                "version": "1.0.0",
                "licence": "Apache-2.0",
                "weights_licence": "CC-BY-NC-4.0",
                "family": "x",
            },
        ]
    }
    p = tmp_path / "models.yaml"
    p.write_text(yaml.safe_dump(bad))
    assert mod.main(["--models", str(p)]) == 1
    errs = mod.check_models(p)
    assert len(errs) == 3


def test_dataset_validator_catches_leakage_bad_plates_and_categories(repo_root, tmp_path):
    import json

    p = repo_root / "ml" / "datasets" / "validate_coco.py"
    sp = importlib.util.spec_from_file_location("validate_coco", p)
    mod = importlib.util.module_from_spec(sp)
    sp.loader.exec_module(mod)
    spec_d = yaml.safe_load((repo_root / "ml" / "datasets" / "spec.yaml").read_text())

    def export(name, files, anns, cats=None):
        d = {
            "images": [{"id": i, "file_name": f, "width": 640, "height": 360} for i, f in enumerate(files)],
            "annotations": anns,
            "categories": cats or [{"id": 1, "name": "person"}, {"id": 12, "name": "license_plate"}],
        }
        f = tmp_path / f"{name}.json"
        f.write_text(json.dumps(d))
        return f

    good_train = export(
        "train",
        ["s1/c1/2026-11-01/1.jpg"],
        [
            {
                "id": 1,
                "image_id": 0,
                "category_id": 12,
                "bbox": [10, 10, 60, 20],
                "attributes": {"text": "TN01AB1234"},
            }
        ],
    )
    good_val = export("val", ["s2/c1/2026-11-01/1.jpg"], [])
    assert mod.validate(spec_d, [good_train, good_val]) == []
    leak = export(
        "test",
        ["s1/c9/2026-11-01/9.jpg"],
        [
            {
                "id": 2,
                "image_id": 0,
                "category_id": 12,
                "bbox": [10, 10, 60, 20],
                "attributes": {"text": "XX99"},
            },
            {
                "id": 3,
                "image_id": 0,
                "category_id": 1,
                "bbox": [600, 10, 80, 20],
                "attributes": {"wings": True},
            },
        ],
        cats=[{"id": 1, "name": "person"}, {"id": 12, "name": "plate"}],
    )
    errs = " | ".join(mod.validate(spec_d, [good_train, leak]))
    assert "leakage" in errs and "invalid plate" in errs and "outside image" in errs
    assert "does not match spec" in errs
