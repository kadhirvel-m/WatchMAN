"""Consented staff faces only: tenant isolation, consent withdrawal (P10), no customer matching."""

from __future__ import annotations

import numpy as np
import pytest

from vision_worker.models.faces import StaffGallery, StaffTemplate


def vec(seed):
    v = np.random.default_rng(seed).normal(size=128).astype(np.float32)
    return v / np.linalg.norm(v)


def test_match_only_within_same_tenant():
    g = StaffGallery()
    g.set("tenant-a", [StaffTemplate.from_raw("s1", vec(1).tolist())])
    g.set("tenant-b", [StaffTemplate.from_raw("s9", vec(2).tolist())])
    assert g.match("tenant-a", vec(1) + 0.05 * vec(3))[0] == "s1"
    assert g.match("tenant-b", vec(1)) is None  # tenant-a's staff never visible to tenant-b
    assert g.match("tenant-c", vec(1)) is None


def test_unknown_faces_customers_do_not_match():
    g = StaffGallery()
    g.set("t", [StaffTemplate.from_raw(f"s{i}", vec(i).tolist()) for i in range(20)])
    misses = sum(g.match("t", vec(1000 + k)) is None for k in range(200))
    assert misses == 200


def test_P10_consent_withdrawal_revokes_template():
    g = StaffGallery()
    g.set("t", [StaffTemplate.from_raw("s1", vec(1).tolist()), StaffTemplate.from_raw("s2", vec(2).tolist())])
    g.revoke("t", "s1")
    assert g.match("t", vec(1)) is None and g.match("t", vec(2))[0] == "s2"
    g.clear("t")
    assert g.size("t") == 0 and g.is_stale("t", 3600)


def test_template_validation_and_base64():
    import base64

    raw = base64.b64encode(vec(5).tobytes()).decode()
    assert StaffTemplate.from_raw("s", raw).embedding.shape == (128,)
    with pytest.raises(ValueError):
        StaffTemplate.from_raw("s", [0.0] * 128)
    with pytest.raises(ValueError):
        StaffTemplate.from_raw("s", [float("nan")] * 128)
