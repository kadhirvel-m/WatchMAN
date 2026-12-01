"""Alert hygiene (A05): per-rule cooldown, per-camera rate limit and storm collapse.

Policy
- ``info`` events are analytics records (footfall, attendance, dock state): cooldown only.
- Cooldown is keyed by (rule_id, dedupe_key) and applies to every severity (it removes duplicates
  of the *same* incident; distinct incidents have distinct keys).
- Rate limit: at most N alerting events per camera per rolling hour. Excess is collapsed into the
  storm summary instead of being silently dropped.
- Storm: >= ``storm_threshold`` alerting events inside ``storm_window_s`` => one summary event
  (``platform.health.alert_storm``) and further non-critical events are folded into counters until
  the camera has been quiet for ``storm_quiet_s``; then a closing summary is emitted.
- ``critical`` events (fire, intrusion) always pass rate-limit/storm collapse (never drop critical).
"""

from __future__ import annotations

from collections import Counter, deque
from dataclasses import dataclass
from datetime import UTC, datetime

from vision_worker.domain import Candidate, Severity
from vision_worker.rules.platform import STORM_RULE_ID


@dataclass(frozen=True)
class SuppressionConfig:
    rate_limit_per_hour: int = 30
    storm_threshold: int = 12
    storm_window_s: float = 300.0
    storm_quiet_s: float = 300.0


@dataclass
class Decision:
    passed: list[Candidate]
    suppressed: list[tuple[Candidate, str]]  # (candidate, reason)


class Suppressor:
    """One per camera."""

    def __init__(self, cfg: SuppressionConfig, cooldowns: dict[str, float] | None = None) -> None:
        self.cfg = cfg
        self.cooldowns = cooldowns or {}
        self._last: dict[tuple[str, str], float] = {}
        self._recent: deque[float] = deque()  # alert timestamps in storm window
        self._hour: deque[float] = deque()  # alert timestamps in rate-limit window
        self.storm_since: float | None = None
        self._storm_last_event = 0.0
        self._folded: Counter[str] = Counter()
        self._folded_max_sev = Severity.INFO

    @property
    def in_storm(self) -> bool:
        return self.storm_since is not None

    def process(self, cands: list[Candidate], now: float) -> Decision:
        passed: list[Candidate] = []
        dropped: list[tuple[Candidate, str]] = []
        for c in cands:
            key = (c.rule_id, c.dedupe_key)
            cd = self.cooldowns.get(c.rule_id, 0.0)
            last = self._last.get(key)
            if cd > 0 and last is not None and now - last < cd:
                dropped.append((c, "cooldown"))
                continue
            self._last[key] = now
            if c.severity is Severity.INFO or c.bypass_suppression:
                passed.append(c)
                continue
            self._prune(now)
            self._recent.append(now)
            self._storm_last_event = now
            if c.severity is Severity.CRITICAL:
                self._hour.append(now)
                passed.append(c)
                continue
            if self.storm_since is None and len(self._recent) >= self.cfg.storm_threshold:
                self.storm_since = now
                self._fold(c)
                passed.append(self._summary(now, closing=False))
                dropped.append((c, "storm"))
                continue
            if self.storm_since is not None:
                self._fold(c)
                dropped.append((c, "storm"))
                continue
            if len(self._hour) >= self.cfg.rate_limit_per_hour:
                self._fold(c)
                dropped.append((c, "rate_limit"))
                continue
            self._hour.append(now)
            passed.append(c)
        passed.extend(self.tick(now))
        return Decision(passed, dropped)

    def tick(self, now: float) -> list[Candidate]:
        """Close a storm after the quiet period (call every frame)."""
        if self.storm_since is None or now - self._storm_last_event < self.cfg.storm_quiet_s:
            return []
        out = [self._summary(now, closing=True)]
        self.storm_since = None
        self._folded.clear()
        self._folded_max_sev = Severity.INFO
        self._recent.clear()
        return out

    def _fold(self, c: Candidate) -> None:
        self._folded[c.rule_id] += 1
        self._folded_max_sev = max(self._folded_max_sev, c.severity)

    def _prune(self, now: float) -> None:
        while self._recent and now - self._recent[0] > self.cfg.storm_window_s:
            self._recent.popleft()
        while self._hour and now - self._hour[0] > 3600:
            self._hour.popleft()

    def _summary(self, now: float, closing: bool) -> Candidate:
        ts = datetime.fromtimestamp(now, UTC)
        started = datetime.fromtimestamp(self.storm_since or now, UTC)
        return Candidate(
            rule_id=STORM_RULE_ID,
            pack="platform.health",
            severity=Severity.INFO if closing else Severity.MEDIUM,
            started_at=started,
            detected_at=ts,
            ended_at=ts if closing else None,
            confidence=1.0,
            zone_ids=[],
            objects=[],
            attributes={
                "phase": "ended" if closing else "started",
                "suppressed_by_rule": dict(self._folded),
                "suppressed_total": sum(self._folded.values()),
                "max_suppressed_severity": self._folded_max_sev.value,
                "window_s": self.cfg.storm_window_s,
            },
            dedupe_key="closing" if closing else "start",
            require_verification=False,
            bypass_suppression=True,
        )
