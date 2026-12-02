"""A01/R3: verifier unavailable => severity >= high still published as 'unverified'; never drop critical."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import httpx
import pytest

from vision_worker.domain import Candidate, Severity, VerificationStatus
from vision_worker.verification import (
    CircuitBreaker,
    HttpVerifier,
    VerificationResult,
    VerifierUnavailable,
    verify_candidate,
)

T0 = datetime(2026, 12, 1, tzinfo=UTC)


def cand(sev, require=None):
    return Candidate("a.b.c", "a.b", sev, T0, T0, 0.8, require_verification=require)


class Down:
    calls = 0

    async def verify(self, event, frames, policy):
        Down.calls += 1
        raise VerifierUnavailable("timeout")


class Fixed:
    def __init__(self, status):
        self.status = status
        self.seen = None

    async def verify(self, event, frames, policy):
        self.seen = (event, frames, policy)
        return VerificationResult(self.status, provider="vertex-gemini", model="m", score=0.9)


async def kw(c, v, **extra):
    base = dict(min_severity=Severity.MEDIUM, publish_rejected=False, on_unavailable=None)
    base.update(extra)
    return await verify_candidate(c, v, {"event_id": "e"}, [b"\xff\xd8x"], **base)


@pytest.mark.parametrize("sev", [Severity.HIGH, Severity.CRITICAL])
async def test_A01_verifier_down_high_and_critical_published_unverified(sev):
    out = await kw(cand(sev), Down())
    assert out.publish is True
    assert out.result.status is VerificationStatus.UNVERIFIED and out.result.reason == "verifier_unavailable"


async def test_A01_verifier_down_medium_dropped_by_default_or_published_by_policy():
    assert (await kw(cand(Severity.MEDIUM), Down())).publish is False
    assert (await kw(cand(Severity.MEDIUM), Down(), on_unavailable="publish")).publish is True


async def test_A01_no_verifier_configured_critical_still_published():
    out = await kw(cand(Severity.CRITICAL), None)
    assert out.publish and out.result.reason == "no_verifier"


async def test_low_severity_not_verified_and_forced_verification():
    out = await kw(cand(Severity.LOW), Down())
    assert out.publish and out.result.reason == "not_required"
    v = Fixed(VerificationStatus.VERIFIED)
    out2 = await kw(cand(Severity.LOW, require=True), v)
    assert out2.result.status is VerificationStatus.VERIFIED and v.seen is not None


async def test_rejected_dropped_unless_publish_rejected_but_critical_always_published():
    rej = Fixed(VerificationStatus.REJECTED)
    assert (await kw(cand(Severity.HIGH), rej)).publish is False
    assert (await kw(cand(Severity.HIGH), rej, publish_rejected=True)).publish is True
    crit = await kw(cand(Severity.CRITICAL), rej)
    assert crit.publish is True and crit.result.status is VerificationStatus.REJECTED


async def test_http_verifier_contract_and_frame_cap():
    captured = {}

    def handler(req: httpx.Request) -> httpx.Response:
        captured["url"] = str(req.url)
        captured["body"] = json.loads(req.content)
        return httpx.Response(
            200,
            json={
                "status": "verified",
                "score": 0.93,
                "reason": "person visible",
                "provider": "vertex-gemini",
                "model": "gemini",
                "latency_ms": 900,
                "cost_paise": 4,
            },
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    v = HttpVerifier("http://ai-brain:8070", 5, CircuitBreaker(3, 30), client=client)
    res = await v.verify({"event_id": "e"}, [b"\xff\xd8%d" % i for i in range(12)], {"p": 1})
    assert captured["url"] == "http://ai-brain:8070/v1/verify"
    assert len(captured["body"]["frames"]) == 8
    assert res.status is VerificationStatus.VERIFIED and res.score == pytest.approx(0.93)
    assert res.to_wire()["provider"] == "vertex-gemini"


async def test_A01_http_verifier_breaker_opens_after_failures():
    calls = {"n": 0}

    def handler(req):
        calls["n"] += 1
        return httpx.Response(503)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    v = HttpVerifier("http://ai-brain:8070", 5, CircuitBreaker(2, 60), client=client)
    for _ in range(2):
        with pytest.raises(VerifierUnavailable):
            await v.verify({}, [b"x"], {})
    with pytest.raises(VerifierUnavailable, match="circuit open"):
        await v.verify({}, [b"x"], {})
    assert calls["n"] == 2


async def test_A01_http_verifier_malformed_and_timeout_are_unavailable():
    def bad(req):
        return httpx.Response(200, json={"status": "maybe"})

    v = HttpVerifier(
        "http://x", 5, CircuitBreaker(5, 60), client=httpx.AsyncClient(transport=httpx.MockTransport(bad))
    )
    with pytest.raises(VerifierUnavailable):
        await v.verify({}, [b"x"], {})

    def slow(req):
        raise httpx.ReadTimeout("slow", request=req)

    v2 = HttpVerifier(
        "http://x", 5, CircuitBreaker(5, 60), client=httpx.AsyncClient(transport=httpx.MockTransport(slow))
    )
    out = await verify_candidate(
        cand(Severity.CRITICAL),
        v2,
        {},
        [b"x"],
        min_severity=Severity.MEDIUM,
        publish_rejected=False,
        on_unavailable=None,
    )
    assert out.publish and out.result.status is VerificationStatus.UNVERIFIED


class Crashes:
    async def verify(self, event, frames, policy):
        raise RuntimeError("bug in provider adapter")


@pytest.mark.parametrize("sev", [Severity.HIGH, Severity.CRITICAL])
async def test_A01_SF05_unexpected_verifier_crash_still_publishes_high(sev):
    out = await kw(cand(sev), Crashes())
    assert out.publish is True
    assert out.result.status is VerificationStatus.UNVERIFIED and out.result.reason == "verifier_error"


async def test_A01_SF05_unexpected_verifier_crash_medium_follows_policy():
    assert (await kw(cand(Severity.MEDIUM), Crashes())).publish is False
    assert (await kw(cand(Severity.MEDIUM), Crashes(), on_unavailable="publish")).publish is True
