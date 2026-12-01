from __future__ import annotations

from tests.helpers import CAM, OTHER_TENANT, SITE, TENANT
from vision_worker.emergency import EmergencyState


def test_pause_resume_tenant_scope_and_isolation():
    e = EmergencyState()
    assert e.apply(TENANT, {"action": "pause_analysis", "scope": {"type": "tenant"}, "reason": "drill"})
    assert e.is_paused(TENANT, SITE, CAM)
    assert not e.is_paused(OTHER_TENANT, SITE, CAM)
    e.apply(TENANT, {"action": "resume_analysis", "scope": {"type": "tenant"}})
    assert not e.is_paused(TENANT, SITE, CAM)


def test_tenant_cannot_issue_global_or_cross_tenant_commands():
    e = EmergencyState()
    e.apply(TENANT, {"action": "pause_analysis", "scope": "global"})
    assert not e.is_paused(OTHER_TENANT, SITE, CAM)
    e.apply(TENANT, {"action": "pause_analysis", "scope": {"type": "tenant", "id": OTHER_TENANT}})
    assert not e.is_paused(OTHER_TENANT, SITE, CAM)


def test_global_site_and_camera_scopes_and_expiry():
    e = EmergencyState()
    e.apply("global", {"action": "pause_analysis", "scope": "global", "until": "2099-01-01T00:00:00Z"})
    assert e.is_paused(OTHER_TENANT, "s", "c", now=0)
    assert not e.is_paused(OTHER_TENANT, "s", "c", now=4_200_000_000)  # auto-expired
    e.apply(TENANT, {"action": "lockdown", "scope": {"type": "site", "id": SITE}})
    assert e.is_lockdown(TENANT, SITE, CAM) and not e.is_lockdown(TENANT, "other-site", CAM)
    e.apply(TENANT, {"action": "pause_analysis", "scope": "camera:" + CAM})
    assert e.is_paused(TENANT, SITE, CAM) and not e.is_paused(TENANT, SITE, "other")


def test_unrelated_actions_ignored():
    e = EmergencyState()
    assert e.apply(TENANT, {"action": "mute", "scope": "global"}) is False
    assert e.apply(TENANT, {"action": "force_escalate"}) is False
