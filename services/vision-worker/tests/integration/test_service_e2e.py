"""End-to-end: fake stream-gateway (MJPEG over HTTP) -> Service (fake detector) -> fake NATS server.

Covers: intake + reconnect, batching, rules, verification fallback, clip request, event publication,
P04 spool + replay across a NATS restart, hot reload on wm.cmd.config.changed, emergency pause, health.
"""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta

import cv2
import numpy as np
import pytest
import yaml

from tests.fakes.mjpeg_server import FakeMjpegServer
from tests.fakes.nats_server import FakeNatsServer
from tests.helpers import CAM, SITE, TENANT, ist
from vision_worker.app import Service
from vision_worker.config import Settings
from vision_worker.domain import iso_ms
from vision_worker.verification import VerifierUnavailable

pytestmark = pytest.mark.integration


def _jpeg(person: bool) -> bytes:
    img = np.full((240, 320, 3), 70, np.uint8)
    cv2.rectangle(img, (200, 20), (300, 60), (150, 130, 110), -1)
    cv2.rectangle(img, (10, 150), (90, 230), (120, 160, 100), -1)
    if person:
        cv2.rectangle(img, (60, 60), (110, 200), (0, 0, 230), -1)
    return cv2.imencode(".jpg", img)[1].tobytes()


JPEG_PERSON, JPEG_EMPTY = _jpeg(True), _jpeg(False)


class Scene:
    """Controls what the fake gateway shows; frame timestamps are gateway time (V07) at night IST."""

    def __init__(self) -> None:
        self.person = True
        self.offset = 0.0
        self.base = ist(23)
        self.i = 0

    def frame(self, cam: str, idx: int):
        self.i += 1
        ts = self.base + timedelta(seconds=self.offset + self.i * 0.2)
        return (JPEG_PERSON if self.person else JPEG_EMPTY), iso_ms(ts)


def config(version: int, rules: list[dict]) -> dict:
    return {
        "tenants": [
            {
                "tenant_id": TENANT,
                "version": version,
                "sites": {
                    SITE: {"id": SITE, "business_hours": {"windows": [{"start": "10:00", "end": "21:00"}]}}
                },
                "cameras": [
                    {
                        "id": CAM,
                        "tenant_id": TENANT,
                        "site_id": SITE,
                        "name": "Front",
                        "fps": 5,
                        "zones": [
                            {"id": "floor", "kind": "generic", "polygon": [[0, 0], [1, 0], [1, 1], [0, 1]]}
                        ],
                        "rules": rules,
                    }
                ],
            }
        ]
    }


class DownVerifier:
    calls = 0

    async def verify(self, event, frames, policy):
        DownVerifier.calls += 1
        raise VerifierUnavailable("ai-brain down")


async def wait_for(cond, timeout=15.0, step=0.05):
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while loop.time() < end:
        if cond():
            return True
        await asyncio.sleep(step)
    return False


@pytest.fixture
async def env(tmp_path):
    nats = FakeNatsServer()
    await nats.start()
    scene = Scene()
    mjpeg = FakeMjpegServer(scene.frame)
    mjpeg.fail_next = 1  # first connection fails: exercises intake reconnect/backoff
    await mjpeg.start()
    cfg = tmp_path / "config.yaml"
    cfg.write_text(yaml.safe_dump(config(1, [{"rule_id": "jewellery.security.after_hours_intrusion"}])))
    settings = Settings(
        env="test",
        nats_url=[nats.url],
        stream_gateway_url=mjpeg.url,
        config_source="file",
        config_file=cfg,
        inference_backend="fake",
        spool_dir=tmp_path / "spool",
        state_dir=tmp_path / "state",
        event_schema_path=tmp_path / "missing.json",
        metrics_port=0,
        http_host="127.0.0.1",
        intake_backoff_initial_s=0.1,
        intake_backoff_max_s=0.5,
        batch_timeout_ms=5,
        tamper_check_interval_s=1,
        worker_count=1,
        worker_index=0,
    )
    svc = Service(settings, verifier=DownVerifier())
    await svc.start()
    yield svc, nats, mjpeg, scene, cfg
    await svc.stop()
    await mjpeg.stop()
    await nats.stop()


def events(nats):
    return [json.loads(d) for s, d, _ in nats.messages if s == f"wm.event.detected.{TENANT}"]


async def test_e2e_intrusion_event_published_with_clip_and_A01_unverified(env):
    svc, nats, mjpeg, _scene, _ = env
    assert await wait_for(lambda: events(nats)), f"no event; msgs={nats.subjects()}"
    ev = events(nats)[0]
    assert ev["rule_id"] == "jewellery.security.after_hours_intrusion"
    assert ev["severity"] == "critical"
    assert ev["verification"]["status"] == "unverified"  # A01/R3: verifier down, critical delivered
    assert ev["camera_id"] == CAM and ev["tenant_id"] == TENANT
    assert ev["clip_request_id"]
    clips = [json.loads(d) for s, d, _ in nats.messages if s == f"wm.cmd.clip.request.{TENANT}.{CAM}"]
    assert clips and clips[0]["event_id"] == ev["event_id"]
    assert mjpeg.connections.get(CAM, 0) >= 1  # reconnected after the initial 503
    ok, detail = svc.readiness()
    assert ok and detail["nats_connected"] and detail["cameras"] == 1


async def test_e2e_P04_nats_outage_spools_and_replays(env):
    svc, nats, _mjpeg, scene, _ = env
    assert await wait_for(lambda: events(nats))
    port = nats.port
    await nats.stop()
    assert await wait_for(lambda: not svc.bus.connected, timeout=10)
    # new episode beyond the rule cooldown while NATS is down
    scene.person = False
    await asyncio.sleep(0.5)
    scene.offset += 1200
    scene.person = True
    assert await wait_for(lambda: svc.spool.size_bytes > 0, timeout=15), "event not spooled"
    ok, detail = svc.readiness()
    assert ok and not detail["nats_connected"]  # degraded but ready (keeps detecting)
    nats2 = FakeNatsServer(port)
    await nats2.start()
    try:
        assert await wait_for(lambda: events(nats2), timeout=20), "spooled event not replayed"
        assert await wait_for(lambda: svc.spool.size_bytes == 0, timeout=10)
        assert events(nats2)[0]["rule_id"] == "jewellery.security.after_hours_intrusion"
    finally:
        await nats2.stop()


async def test_e2e_config_reload_and_emergency_pause(env):
    svc, nats, _mjpeg, _scene, cfg = env
    assert await wait_for(lambda: events(nats))
    # P13: a bad config is rejected and the last good one stays
    bad = config(2, [{"rule_id": "jewellery.security.after_hours_intrusion", "thresholds": {"min_score": 7}}])
    cfg.write_text(yaml.safe_dump(bad))
    await nats.inject(f"wm.cmd.config.changed.{TENANT}", {"tenant_id": TENANT, "kind": "rule", "version": 2})
    await asyncio.sleep(1.2)
    assert svc.tenants[TENANT].version == 1
    # good config hot-reloads without restarting the camera task
    task_before = svc.tasks[CAM]
    good = config(3, [{"rule_id": "logistics.safety.intrusion"}])
    cfg.write_text(yaml.safe_dump(good))
    await nats.inject(f"wm.cmd.config.changed.{TENANT}", {"tenant_id": TENANT, "kind": "rule", "version": 3})
    assert await wait_for(lambda: svc.tenants[TENANT].version == 3, timeout=5)
    assert svc.tasks[CAM] is task_before
    assert await wait_for(
        lambda: (
            [r.rule_id for r in svc.workers[CAM].engine.rules][-2:]
            == ["platform.health.camera_tamper", "platform.health.image_quality"]
        )
    )
    assert "logistics.safety.intrusion" in [r.rule_id for r in svc.workers[CAM].engine.rules]
    # emergency pause stops analysis for this tenant
    await nats.inject(
        f"wm.cmd.emergency.{TENANT}",
        {"action": "pause_analysis", "scope": {"type": "tenant"}, "reason": "test", "actor_id": "u1"},
    )
    await asyncio.sleep(0.3)
    n0 = svc.workers[CAM].frames_analysed
    await asyncio.sleep(1.0)
    assert svc.workers[CAM].frames_analysed == n0
    await nats.inject(
        f"wm.cmd.emergency.{TENANT}", {"action": "resume_analysis", "scope": {"type": "tenant"}}
    )
    assert await wait_for(lambda: svc.workers[CAM].frames_analysed > n0, timeout=5)


async def test_e2e_cross_tenant_config_message_ignored(env):
    svc, nats, *_ = env
    await nats.inject(f"wm.cmd.config.changed.{TENANT}", {"tenant_id": "someone-else", "kind": "rule"})
    await asyncio.sleep(0.8)
    assert svc.tenants[TENANT].version == 1
