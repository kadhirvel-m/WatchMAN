"""FastAPI endpoints (TestClient, full lifespan) incl. MCP server at /mcp."""

from __future__ import annotations

import base64
import json
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_brain.app import Services, build_services, create_app
from ai_brain.auth import hash_api_key, mint_hs256
from ai_brain.bus.bus import InMemoryBus
from ai_brain.config import Settings
from ai_brain.evals import fixtures as fx
from ai_brain.observability import Metrics
from ai_brain.repo.memory import InMemoryStore
from ai_brain.repo.models import ApiKeyRow
from ai_brain.router.providers.fake import FakeProvider, RulesProvider
from tests.conftest import ADMIN, INTERNAL, JWT_SECRET, PEPPER

JPEG = base64.b64encode(b"\xff\xd8\xff" + b"\x00" * 32).decode()
API_KEY = "wm_live_abcdef123456_secretpart"
MCP_HEADERS = {
    "accept": "application/json, text/event-stream",
    "content-type": "application/json",
    "mcp-protocol-version": "2025-06-18",
}


@pytest.fixture
def env(settings: Settings) -> Iterator[tuple[TestClient, Services, InMemoryStore]]:
    store = fx.build_store()
    store.api_keys[hash_api_key(API_KEY, PEPPER)] = ApiKeyRow(
        "k1",
        fx.TENANT_A,
        frozenset({"assistant:use", "event:read", "camera:read", "alert:read"}),
        None,
        datetime.now(UTC) + timedelta(days=30),
        False,
    )
    store.api_keys[hash_api_key("wm_live_revoked0001", PEPPER)] = ApiKeyRow(
        "k2", fx.TENANT_A, frozenset({"event:read"}), None, datetime.now(UTC) + timedelta(days=30), True
    )
    svc = build_services(
        settings,
        store=store,
        bus=InMemoryBus(),
        providers={"fake": FakeProvider(), "rules": RulesProvider()},
        metrics=Metrics(),
    )
    with TestClient(create_app(settings, svc)) as client:
        yield client, svc, store


def jwt(sub: str, tenant: str, **extra: Any) -> str:
    claims = {"sub": sub, "tenant_id": tenant, "aud": "authenticated", "exp": int(time.time()) + 600, **extra}
    return mint_hs256(claims, JWT_SECRET)


def test_health_ready_metrics(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, _, store = env
    assert client.get("/healthz").json() == {"status": "ok"}
    r = client.get("/readyz")
    assert r.status_code == 200 and r.json()["checks"]["db"]["status"] == "ok"
    store.fail_ping = True
    r = client.get("/readyz")
    assert r.status_code == 503  # P03: DB down -> not ready
    assert "wm_ai_requests_total" in client.get("/metrics").text


def test_verify_requires_internal_token(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, _, _ = env
    body = {
        "event": {"tenant_id": fx.TENANT_A, "rule_id": "logistics.safety.fire_smoke", "severity": "critical"},
        "frames": [JPEG],
        "policy": {},
    }
    assert client.post("/v1/verify", json=body).status_code == 401
    assert client.post("/v1/verify", json=body, headers={"authorization": "Bearer wrong"}).status_code == 401
    r = client.post("/v1/verify", json=body, headers={"authorization": f"Bearer {INTERNAL}"})
    assert r.status_code == 200 and r.json()["status"] == "verified" and r.json()["provider"] == "fake"
    bad = client.post(
        "/v1/verify", json={**body, "frames": ["abc"]}, headers={"authorization": f"Bearer {INTERNAL}"}
    )
    assert bad.status_code == 422 and bad.headers["content-type"].startswith("application/problem+json")
    assert "base64" not in bad.json()["title"] and "frame 0" not in bad.json()["detail"]  # no exception text


def test_body_size_limit(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, _, _ = env
    r = client.post(
        "/v1/assistant/query",
        content=b"x" * 300_000,
        headers={"content-type": "application/json", "authorization": f"Bearer {INTERNAL}"},
    )
    assert r.status_code == 413


def test_R5_assistant_query_requires_internal_bearer(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, _, store = env
    owner = fx.owner_a(store)
    r = client.post(
        "/v1/assistant/query",
        headers={"authorization": f"Bearer {INTERNAL}"},
        json={"tenant_id": fx.TENANT_A, "user_id": owner.user_id, "text": "show open alerts"},
    )
    assert r.status_code == 200 and "alert" in r.json()["answer"].lower()
    # R5: end-user JWTs / API keys are not accepted on /v1/* (the gateway proxies POST /assistant/query)
    tok = jwt(owner.user_id or "", fx.TENANT_A)
    r = client.post(
        "/v1/assistant/query", headers={"authorization": f"Bearer {tok}"}, json={"text": "show open alerts"}
    )
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"
    r = client.post("/v1/assistant/query", json={"text": "hi"})
    assert r.status_code == 401
    # missing user context on a service call
    r = client.post(
        "/v1/assistant/query",
        headers={"authorization": f"Bearer {INTERNAL}"},
        json={"tenant_id": fx.TENANT_A, "text": "hi"},
    )
    assert r.status_code == 422
    # internal call for a user outside the tenant
    r = client.post(
        "/v1/assistant/query",
        headers={"authorization": f"Bearer {INTERNAL}"},
        json={"tenant_id": fx.TENANT_C, "user_id": owner.user_id, "text": "hi"},
    )
    assert r.status_code == 403


def test_jwt_validation(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, _, store = env
    owner = fx.owner_a(store)
    expired = mint_hs256(
        {
            "sub": owner.user_id,
            "tenant_id": fx.TENANT_A,
            "aud": "authenticated",
            "exp": int(time.time()) - 3600,
        },
        JWT_SECRET,
    )
    forged = mint_hs256(
        {
            "sub": owner.user_id,
            "tenant_id": fx.TENANT_A,
            "aud": "authenticated",
            "exp": int(time.time()) + 600,
        },
        "another-secret-xxxxxxxx",
    )
    for tok in (expired, forged, "a.b.c", "garbage"):
        r = client.post(
            "/v1/assistant/query", headers={"authorization": f"Bearer {tok}"}, json={"text": "hi"}
        )
        assert r.status_code == 401
    none_alg = base64.urlsafe_b64encode(json.dumps({"alg": "none"}).encode()).decode().rstrip("=")
    r = client.post(
        "/v1/assistant/query", headers={"authorization": f"Bearer {none_alg}.e30."}, json={"text": "x"}
    )
    assert r.status_code == 401


def test_provider_admin_endpoints(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, svc, store = env
    assert client.get("/v1/providers").status_code == 401
    h = {"authorization": f"Bearer {ADMIN}"}
    r = client.get("/v1/providers", headers=h)
    names = {p["provider"] for p in r.json()["providers"]}
    assert {"fake", "rules"} <= names and r.json()["policy"]["chat"][0].startswith("fake:")
    r = client.post("/v1/providers/test", headers=h, json={"provider": "fake", "capability": "chat"})
    assert r.json()["ok"] is True
    r = client.post("/v1/providers/test", headers=h, json={"provider": "nope", "capability": "chat"})
    assert r.json()["ok"] is False
    # the gateway proxies provider tests with the internal bearer (read-only operation) ...
    hi = {"authorization": f"Bearer {INTERNAL}"}
    r = client.post("/v1/providers/test", headers=hi, json={"provider": "fake", "capability": "chat"})
    assert r.status_code == 200 and r.json()["ok"] is True
    # ... but policy changes and listings still need the admin token
    assert client.get("/v1/providers", headers=hi).status_code == 401
    r = client.post(
        "/v1/providers/default", headers=hi, json={"task": "chat", "provider": "rules", "model": "r"}
    )
    assert r.status_code == 401
    r = client.post(
        "/v1/providers/test", headers={"authorization": "Bearer wrong"}, json={"provider": "fake"}
    )
    assert r.status_code == 401
    r = client.post(
        "/v1/providers/default",
        headers=h,
        json={"task": "chat", "provider": "rules", "model": "rules-1", "tenant_id": fx.TENANT_A},
    )
    assert r.status_code == 200 and r.json()["chain"][0] == "rules:rules-1"
    assert store.policy_rows[-1]["tenant_id"] == fx.TENANT_A
    r = client.post(
        "/v1/providers/default", headers=h, json={"task": "chat", "provider": "ghost", "model": "x"}
    )
    assert r.status_code == 422
    r = client.get(f"/v1/usage/{fx.TENANT_A}", headers=h)
    assert r.json()["daily_budget_paise"] == svc.settings.tenant_daily_budget_paise


# --------------------------------------------------------------------------------------- MCP
def rpc(
    client: TestClient, method: str, params: dict[str, Any], headers: dict[str, str], id_: int = 1
) -> Any:
    r = client.post(
        "/mcp",
        headers={**MCP_HEADERS, **headers},
        json={"jsonrpc": "2.0", "id": id_, "method": method, "params": params},
    )
    return r


def test_mcp_requires_auth(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, _, _ = env
    r = rpc(client, "tools/list", {}, {})
    assert r.status_code == 401
    r = rpc(client, "tools/list", {}, {"x-api-key": "wm_live_revoked0001"})
    assert r.status_code == 401


def test_mcp_tool_listing_filtered_by_scope(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, _, _ = env
    init = rpc(
        client,
        "initialize",
        {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}},
        {"x-api-key": API_KEY},
    )
    assert init.status_code == 200
    r = rpc(client, "tools/list", {}, {"x-api-key": API_KEY}, 2)
    tools = {t["name"]: t for t in r.json()["result"]["tools"]}
    assert {"search_events", "summarize_period", "camera_status", "list_alerts"} <= set(tools)
    assert "get_clip" not in tools and "ack_alert" not in tools  # key lacks clip:read / alert:ack
    assert tools["search_events"]["inputSchema"]["additionalProperties"] is False
    # support JWT with gateway-minted wm_scope gets the full read set
    tok = jwt(fx.uid("support"), fx.TENANT_A, wm_scope={"tenant_id": fx.TENANT_A, "roles": ["support_agent"]})
    r = rpc(client, "tools/list", {}, {"authorization": f"Bearer {tok}"}, 3)
    assert "get_clip" in {t["name"] for t in r.json()["result"]["tools"]}


def test_mcp_tool_call_is_tenant_scoped(env: tuple[TestClient, Services, InMemoryStore]) -> None:
    client, _, _ = env
    start = (fx.NOW - timedelta(days=3)).isoformat()
    end = fx.NOW.isoformat()
    r = rpc(
        client,
        "tools/call",
        {
            "name": "search_events",
            "arguments": {"start": start, "end": end, "rule_prefix": ["jewellery.security.safe_opening"]},
        },
        {"x-api-key": API_KEY},
    )
    res = r.json()["result"]
    payload = json.loads(res["content"][0]["text"])
    ids = {c["event_id"] for c in payload["citations"]}
    assert fx.uid("e-locker") in ids and fx.uid("e-c-locker") not in ids
    assert res["isError"] is False
    # A03: tenant_id argument is rejected
    r = rpc(
        client,
        "tools/call",
        {"name": "search_events", "arguments": {"tenant_id": fx.TENANT_C}},
        {"x-api-key": API_KEY},
        2,
    )
    res = r.json()["result"]
    assert res["isError"] is True and "tenant_id" in res["content"][0]["text"]
    # permission not in key scopes
    r = rpc(
        client,
        "tools/call",
        {"name": "get_clip", "arguments": {"event_ref": fx.ref("e-locker")}},
        {"x-api-key": API_KEY},
        3,
    )
    assert r.json()["result"]["isError"] is True
