"""Two-stage verification through ai-brain ``POST /v1/verify`` (contracts §3) with A01 fallback.

Policy
- Verification is requested for severity >= ``verify_min_severity`` (default medium) unless the rule
  forces it on/off. At most 8 JPEG frames are sent.
- Verification not required -> ``verification.status = "skipped"``.
- All verifiers failed (timeout, 5xx, breaker open, malformed reply, or ai-brain itself answering
  ``unverified``) -> ``verification.status = "unverified"`` (contract v1.1 R3):
  * severity >= high  -> always published; the gateway alerts with an "Unverified" title prefix
    (never drop critical, A01)
  * lower severities  -> rule policy ``on_verifier_unavailable`` (default: drop, protects the
    <= 2 false alerts / camera / day target); if published, the gateway does not alert on them.
- ``rejected`` events are still published (status=rejected) when ``publish_rejected`` (default) so
  they feed the false-alert training set; the gateway NEVER raises alerts for them (R3). Critical
  events are always published.
- Requests carry ``Authorization: Bearer <WM_INTERNAL_API_TOKEN>`` (R5).
"""

from __future__ import annotations

import asyncio
import base64
import time
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx
import structlog

from vision_worker import metrics as m
from vision_worker.domain import Candidate, Severity, VerificationStatus

log = structlog.get_logger(__name__)


class VerifierUnavailable(RuntimeError):
    pass


@dataclass(frozen=True)
class VerificationResult:
    status: VerificationStatus
    provider: str | None = None
    model: str | None = None
    score: float | None = None
    reason: str | None = None
    # VLM spend reported by ai-brain (``cost_paise`` in the /v1/verify reply, BL-11 custom-rule cap).
    # Internal only: never part of the event payload.
    cost_paise: int | None = field(default=None, compare=False)

    def to_wire(self) -> dict[str, Any]:
        d: dict[str, Any] = {"status": self.status.value}
        for k in ("provider", "model", "score", "reason"):
            v = getattr(self, k)
            if v is not None:
                d[k] = v
        return d


class Verifier(Protocol):
    async def verify(
        self, event: dict[str, Any], frames: list[bytes], policy: dict[str, Any]
    ) -> VerificationResult: ...


class CircuitBreaker:
    def __init__(self, failures: int, reset_s: float) -> None:
        self.max_failures = failures
        self.reset_s = reset_s
        self.failures = 0
        self.opened_at: float | None = None

    def allow(self) -> bool:
        if self.opened_at is None:
            return True
        return time.monotonic() - self.opened_at >= self.reset_s  # half-open: one probe through

    def success(self) -> None:
        self.failures = 0
        self.opened_at = None

    def failure(self) -> None:
        self.failures += 1
        if self.failures >= self.max_failures:
            self.opened_at = time.monotonic()


class HttpVerifier:
    def __init__(
        self,
        base_url: str,
        timeout_s: float,
        breaker: CircuitBreaker,
        client: httpx.AsyncClient | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        self._url = f"{base_url.rstrip('/')}/v1/verify"
        self._timeout = timeout_s
        self.breaker = breaker
        self._client = client or httpx.AsyncClient(timeout=timeout_s)
        self._headers = headers or {}

    async def verify(
        self, event: dict[str, Any], frames: list[bytes], policy: dict[str, Any]
    ) -> VerificationResult:
        if not self.breaker.allow():
            raise VerifierUnavailable("circuit open")
        policy = dict(policy)
        body: dict[str, Any] = {
            "event": event,
            "frames": [base64.b64encode(f).decode() for f in frames[:8]],
        }
        # BL-11: rule-specific yes/no question (custom / premises rules) travels top-level.
        question = policy.pop("vlm_question", None)
        source = policy.pop("rule_source", None)
        if question:
            body["vlm_question"] = str(question)[:300]
        if source:
            body["rule_source"] = source
        body["policy"] = policy
        t0 = time.perf_counter()
        try:
            r = await self._client.post(self._url, json=body, timeout=self._timeout, headers=self._headers)
            m.VERIFY_LATENCY.observe(time.perf_counter() - t0)
            if r.status_code >= 500 or r.status_code == 429:
                raise VerifierUnavailable(f"HTTP {r.status_code}")
            if r.status_code in (401, 403):
                raise VerifierUnavailable(f"HTTP {r.status_code}: check WM_INTERNAL_API_TOKEN (R5)")
            if r.status_code >= 400:
                # our request was rejected (bad payload): not an outage, but cannot verify
                raise VerifierUnavailable(f"HTTP {r.status_code} (client error)")
            data = r.json()
            status = VerificationStatus(data["status"])
            cost = _cost(data.get("cost_paise"))
            if status in (VerificationStatus.UNVERIFIED, VerificationStatus.SKIPPED):
                # ai-brain is up but all of its providers failed: not a breaker failure.
                self.breaker.success()
                return VerificationResult(
                    VerificationStatus.UNVERIFIED,
                    provider=data.get("provider"),
                    reason=str(data.get("reason") or "all_verifiers_failed")[:500],
                    cost_paise=cost,
                )
            if status not in (VerificationStatus.VERIFIED, VerificationStatus.REJECTED):
                raise VerifierUnavailable(f"verifier returned {status.value}")
            score = data.get("score")
            res = VerificationResult(
                status=status,
                provider=data.get("provider"),
                model=data.get("model"),
                score=float(score) if score is not None else None,
                reason=(str(data["reason"])[:500] if data.get("reason") else None),
                cost_paise=cost,
            )
        except (httpx.HTTPError, ValueError, KeyError, TypeError, VerifierUnavailable) as e:
            self.breaker.failure()
            raise VerifierUnavailable(str(e) or type(e).__name__) from e
        self.breaker.success()
        return res

    async def aclose(self) -> None:
        await self._client.aclose()


def _cost(v: Any) -> int | None:
    if isinstance(v, bool) or not isinstance(v, int | float) or v < 0:
        return None
    return round(v)


@dataclass(frozen=True)
class VerificationOutcome:
    result: VerificationResult
    publish: bool
    drop_reason: str | None = None


async def verify_candidate(
    cand: Candidate,
    verifier: Verifier | None,
    event_payload: dict[str, Any],
    frames: list[bytes],
    *,
    min_severity: Severity,
    publish_rejected: bool,
    on_unavailable: str | None,
    policy: dict[str, Any] | None = None,
) -> VerificationOutcome:
    need = (
        cand.require_verification if cand.require_verification is not None else cand.severity >= min_severity
    )
    if not need:
        m.VERIFY_RESULTS.labels(status="not_required").inc()
        return VerificationOutcome(
            VerificationResult(VerificationStatus.SKIPPED, reason="not_required"), True
        )
    if verifier is None or not frames:
        return _unavailable(cand, "no_verifier" if verifier is None else "no_frames", on_unavailable)
    try:
        res = await verifier.verify(event_payload, frames, policy or {})
    except VerifierUnavailable as e:
        log.warning("verifier_unavailable", rule_id=cand.rule_id, severity=cand.severity.value, error=str(e))
        return _unavailable(cand, "verifier_unavailable", on_unavailable)
    except asyncio.CancelledError:
        raise
    except Exception:
        # Silent-failure hunt SF-05: an unexpected verifier bug must not drop a
        # high/critical candidate (A01: unverified but delivered). Logged with traceback.
        log.exception("verifier_crashed", rule_id=cand.rule_id, severity=cand.severity.value)
        return _unavailable(cand, "verifier_error", on_unavailable)
    if res.status is VerificationStatus.UNVERIFIED:
        log.warning("all_verifiers_failed", rule_id=cand.rule_id, severity=cand.severity.value)
        return _unavailable(cand, res.reason or "all_verifiers_failed", on_unavailable, res.provider)
    m.VERIFY_RESULTS.labels(status=res.status.value).inc()
    if (
        res.status is VerificationStatus.REJECTED
        and not publish_rejected
        and cand.severity < Severity.CRITICAL
    ):
        return VerificationOutcome(res, False, "rejected")
    return VerificationOutcome(res, True)


def _unavailable(
    cand: Candidate, reason: str, on_unavailable: str | None, provider: str | None = None
) -> VerificationOutcome:
    m.VERIFY_RESULTS.labels(status="unverified").inc()
    res = VerificationResult(VerificationStatus.UNVERIFIED, provider=provider, reason=reason)
    if cand.severity >= Severity.HIGH:
        return VerificationOutcome(res, True)  # A01: unverified but delivered
    if (on_unavailable or "drop") == "publish":
        return VerificationOutcome(res, True)
    return VerificationOutcome(res, False, reason)
