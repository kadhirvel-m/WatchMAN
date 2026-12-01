"""Settings validation and P13: a bad config pushed never replaces the last known-good one."""

from __future__ import annotations

import pytest
import yaml
from pydantic import ValidationError

from tests.helpers import OTHER_TENANT, SITE, TENANT
from vision_worker.config import Settings
from vision_worker.config_store import ConfigError, FileConfigSource, validate_tenant


def base_settings(monkeypatch, **env):
    for k in list(__import__("os").environ):
        if k.startswith("WM_"):
            monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("WM_CONFIG_SOURCE", "file")
    monkeypatch.setenv("WM_CONFIG_FILE", "/tmp/x.yaml")
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    return Settings()


def test_settings_defaults_and_csv_json_parsing(monkeypatch):
    s = base_settings(
        monkeypatch,
        WM_NATS_URL="nats://a:4222,nats://b:4222",
        WM_MODEL_PINS='{"det":"1.0.0"}',
        WM_FEATURE_FLAGS='{"item_swap_v2": true}',
        HOSTNAME="vision-worker-2",
        WM_WORKER_COUNT="4",
    )
    assert s.nats_url == ["nats://a:4222", "nats://b:4222"]
    assert s.model_pins == {"det": "1.0.0"}
    assert s.index == 2 and s.metrics_port == 9100
    assert s.flag("item_swap_v2")


@pytest.mark.parametrize(
    "env",
    [
        {"WM_WORKER_INDEX": "4", "WM_WORKER_COUNT": "4"},
        {"WM_AI_BRAIN_URL": "ftp://x"},
        {"WM_LOG_LEVEL": "LOUD"},
        {"WM_MAX_BATCH_SIZE": "0"},
        {"WM_VERIFY_MAX_FRAMES": "9"},
        {"WM_CONFIG_SOURCE": "supabase"},  # missing URL / key
    ],
)
def test_settings_validation_errors(monkeypatch, env):
    with pytest.raises((ValidationError, ValueError)):
        base_settings(monkeypatch, **env)


def tenant_raw(**over):
    raw = {
        "tenant_id": TENANT,
        "version": 3,
        "sites": {SITE: {"id": SITE, "business_hours": {"windows": [{"start": "10:00", "end": "21:00"}]}}},
        "cameras": [
            {
                "id": "cam-1",
                "tenant_id": TENANT,
                "site_id": SITE,
                "role": "counter",
                "zones": [
                    {
                        "id": "counter",
                        "kind": "counter",
                        "polygon": [[0.2, 0.4], [0.8, 0.4], [0.8, 0.7], [0.2, 0.7]],
                    }
                ],
                "rules": [
                    {"rule_id": "jewellery.counter.tray_out_too_long", "thresholds": {"max_minutes": 8}}
                ],
            }
        ],
    }
    raw.update(over)
    return raw


def test_P13_valid_config_builds_all_rules():
    cfg = validate_tenant(tenant_raw())
    assert cfg.cameras[0].effective_priority == 5


@pytest.mark.parametrize(
    "mutate",
    [
        lambda r: r["cameras"][0]["rules"][0]["thresholds"].update(max_minutes=-3),
        lambda r: r["cameras"][0]["rules"][0].update(rule_id="jewellery.nonexistent.rule"),
        lambda r: r["cameras"][0]["zones"][0].update(polygon=[[0, 0], [2, 0], [1, 1]]),
        lambda r: r["cameras"][0].update(tenant_id=OTHER_TENANT),  # cross-tenant camera (P05)
        lambda r: r["cameras"][0].update(site_id="unknown-site"),
        lambda r: r["cameras"][0]["rules"].append(
            {"rule_id": "jewellery.counter.counter_unattended"}
        ),  # no staff zone
        lambda r: r["sites"][SITE].update(timezone="Nowhere/Land"),
    ],
)
def test_P13_bad_config_rejected(mutate):
    raw = tenant_raw()
    mutate(raw)
    with pytest.raises(ConfigError):
        validate_tenant(raw)


async def test_P13_file_source_and_staff_templates(tmp_path):
    p = tmp_path / "cfg.yaml"
    p.write_text(
        yaml.safe_dump(
            {
                "tenants": [tenant_raw()],
                "staff_templates": {
                    TENANT: [
                        {"staff_id": "s1", "embedding": [0.1] * 128},
                        {"staff_id": "s2", "embedding": [0.2] * 128, "consent_active": False},
                    ]
                },
            }
        )
    )
    src = FileConfigSource(p)
    assert await src.tenant_ids() == [TENANT]
    assert (await src.load_tenant(TENANT)).version == 3
    tpl = await src.staff_templates(TENANT)
    assert [t.staff_id for t in tpl] == ["s1"]  # withdrawn consent excluded
    with pytest.raises(ConfigError):
        await src.load_tenant(OTHER_TENANT)


async def test_example_config_is_valid(repo_root):
    src = FileConfigSource(repo_root / "services" / "vision-worker" / "config.example.yaml")
    for tid in await src.tenant_ids():
        cfg = await src.load_tenant(tid)
        assert cfg.cameras
