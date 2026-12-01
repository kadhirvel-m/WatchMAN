from __future__ import annotations

import asyncio
import json

import vision_worker.metrics  # noqa: F401  (registers wm_vw_* collectors)
from vision_worker.health import HealthServer
from vision_worker.logging_setup import scrub


def test_log_scrubbing_masks_phone_and_redacts_secrets():
    ev = scrub(
        None,
        "info",
        {
            "msg": "call +91 98765 43210 now",
            "service_role_key": "eyJ...",
            "embedding": [1, 2],
            "ts": "2026-12-01T10:00:00Z",
        },
    )
    assert ev["msg"] == "call ***3210 now"
    assert ev["service_role_key"] == "[redacted]" and ev["embedding"] == "[redacted]"
    assert ev["ts"] == "2026-12-01T10:00:00Z"


async def _get(port, path):
    r, w = await asyncio.open_connection("127.0.0.1", port)
    w.write(f"GET {path} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
    await w.drain()
    data = await r.read()
    w.close()
    head, _, body = data.partition(b"\r\n\r\n")
    return int(head.split()[1]), body


async def test_health_endpoints():
    state = {"ready": False}
    srv = HealthServer("127.0.0.1", 0, lambda: (True, {}), lambda: (state["ready"], {"x": 1}))
    await srv.start()
    assert (await _get(srv.port, "/healthz"))[0] == 200
    code, body = await _get(srv.port, "/readyz")
    assert code == 503 and json.loads(body)["status"] == "fail"
    state["ready"] = True
    assert (await _get(srv.port, "/readyz"))[0] == 200
    code, body = await _get(srv.port, "/metrics")
    assert code == 200 and b"wm_vw_" in body
    assert (await _get(srv.port, "/nope"))[0] == 404
    await srv.stop()


def test_log_scrubbing_never_mangles_ids():
    ev = scrub(
        None,
        "info",
        {
            "tenant_id": "00000000-0000-4000-8000-000000000001",
            "msg": "camera 00000000-0000-4000-8000-0000000000c1 phone 9876543210",
        },
    )
    assert ev["tenant_id"] == "00000000-0000-4000-8000-000000000001"
    assert ev["msg"] == "camera 00000000-0000-4000-8000-0000000000c1 phone ***3210"
