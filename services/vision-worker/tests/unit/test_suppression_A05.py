"""A05 alert storm: per-rule cooldown, per-camera rate limit, storm collapse into a summary."""

from __future__ import annotations

from datetime import UTC, datetime

from vision_worker.domain import Candidate, Severity
from vision_worker.rules.platform import STORM_RULE_ID
from vision_worker.suppression import SuppressionConfig, Suppressor

T0 = datetime(2026, 12, 1, tzinfo=UTC)


def cand(rule="r.a.b", sev=Severity.HIGH, key="", bypass=False):
    return Candidate(rule, "r.a", sev, T0, T0, 0.9, dedupe_key=key, bypass_suppression=bypass)


def test_A05_cooldown_per_rule_and_dedupe_key():
    s = Suppressor(SuppressionConfig(), cooldowns={"r.a.b": 60})
    assert len(s.process([cand(key="z1")], 0).passed) == 1
    d = s.process([cand(key="z1")], 30)
    assert d.passed == [] and d.suppressed[0][1] == "cooldown"
    assert len(s.process([cand(key="z2")], 31).passed) == 1  # different zone = different incident
    assert len(s.process([cand(key="z1")], 61).passed) == 1


def test_A05_rate_limit_per_camera_folds_excess():
    s = Suppressor(SuppressionConfig(rate_limit_per_hour=3, storm_threshold=100))
    passed = sum(len(s.process([cand(key=str(i))], i * 100).passed) for i in range(6))
    assert passed == 3
    assert len(s.process([cand(key="late")], 3700).passed) == 1  # window rolled


def test_A05_storm_collapses_into_single_summary_and_closes_after_quiet():
    s = Suppressor(
        SuppressionConfig(storm_threshold=5, storm_window_s=60, storm_quiet_s=120, rate_limit_per_hour=1000)
    )
    out = []
    for i in range(40):  # lights flicker: 40 alerts in 40 s
        out += s.process([cand(rule=f"r.a.{i % 3}", key=str(i), sev=Severity.MEDIUM)], float(i)).passed
    normal = [c for c in out if c.rule_id != STORM_RULE_ID]
    summaries = [c for c in out if c.rule_id == STORM_RULE_ID]
    assert len(normal) == 4  # below threshold
    assert len(summaries) == 1 and summaries[0].attributes["phase"] == "started"
    assert s.in_storm
    assert s.tick(100.0) == []
    closing = s.tick(200.0)
    assert len(closing) == 1 and closing[0].attributes["phase"] == "ended"
    assert closing[0].attributes["suppressed_total"] == 36
    assert not s.in_storm


def test_A05_critical_never_collapsed_and_info_not_counted():
    s = Suppressor(SuppressionConfig(storm_threshold=3, rate_limit_per_hour=2))
    for i in range(5):
        s.process([cand(key=str(i), sev=Severity.MEDIUM)], float(i))
    assert s.in_storm
    assert len(s.process([cand(rule="fire.x.y", sev=Severity.CRITICAL)], 10).passed) == 1
    info = s.process([cand(rule="footfall.x.y", sev=Severity.INFO, key=str(k)) for k in range(50)], 11).passed
    assert len(info) == 50
    assert len(s.process([cand(rule="log.x.y", sev=Severity.HIGH, bypass=True)], 12).passed) == 1
