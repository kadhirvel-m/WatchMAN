"""Footfall heat-map (BL-19), evidence-escrow keyframes (BL-01) and appearance descriptors without
face identity (BL-12 re-entry, BL-15 opt-in search)."""

from __future__ import annotations

import hashlib
from datetime import timedelta

import numpy as np
import pytest

from tests.helpers import ist, tr, z
from vision_worker.analytics import HeatmapAccumulator, HeatmapConfig
from vision_worker.appearance import (
    EMBED_DIM,
    AppearanceIndexer,
    HistogramEmbedder,
    IndexerConfig,
    cosine,
    describe,
    dominant_colour,
    strip_head,
    track_ref,
)
from vision_worker.escrow import EscrowConfig, KeyframeSelector
from vision_worker.geometry import ZoneKind


# ------------------------------------------------------------------ heat-map / footfall
def test_heatmap_hourly_buckets_with_k_anonymity_and_line_counts():
    cfg = HeatmapConfig(enabled=True, grid_w=4, grid_h=4, min_visits_per_cell=2)
    hm = HeatmapAccumulator(cfg)
    line = z("door", ZoneKind.LINE, ((0.5, 0.0), (0.5, 1.0)))
    cust = z("cust", ZoneKind.CUSTOMER, ((0.0, 0.0), (0.5, 0.0), (0.5, 1.0), (0.0, 1.0)))
    out = []
    start = ist(11, 50)
    for i in range(0, 15 * 60, 1):
        ts = start + timedelta(seconds=i)
        tracks = []
        if i < 120:  # two customers browsing the left counter for 2 minutes
            tracks += [tr("a", "person", (0.1, 0.2, 0.2, 0.7)), tr("b", "person", (0.15, 0.2, 0.25, 0.7))]
        if 200 <= i < 210:  # a lone passer-by on the right: k-anonymity hides its cell
            tracks.append(tr("c", "person", (0.80, 0.5, 0.9, 0.95)))
        if 300 <= i < 304:  # someone walks in across the door line (right -> left)
            x = 0.7 - 0.1 * (i - 300)
            tracks.append(tr("d", "person", (x - 0.05, 0.3, x + 0.05, 0.6)))
        out += hm.observe(tracks, ts, [line, cust])
    assert len(out) == 1  # the 11:00 bucket closed at 12:00
    b = out[0]
    assert b["hour_start_local"].startswith("2026-12-01T11:00") and b["partial"] is False
    assert b["people"] == 4 and b["counter_visits"] == 2 and b["suppressed_cells"] >= 1
    assert b["entries"] + b["exits"] == 1
    assert all(c[2] >= 2 for c in b["cells"])
    rest = hm.flush()
    assert rest is None or rest["partial"] is True


def test_heatmap_excludes_staff():
    cfg = HeatmapConfig(enabled=True, min_visits_per_cell=1, exclude_staff=True)
    hm = HeatmapAccumulator(cfg)
    for i in range(10):
        hm.observe(
            [tr("s", "person", (0.1, 0.2, 0.2, 0.7), staff_id="st1")], ist(12) + timedelta(seconds=i), []
        )
    assert hm.flush() is None


# ------------------------------------------------------------------ evidence escrow
def test_escrow_selects_best_frame_per_window_only_while_armed():
    sel = KeyframeSelector(EscrowConfig(interval_s=10))
    t0 = ist(23).timestamp()
    assert sel.offer(t0, b"a", [], armed=False) is None
    outs = []
    for i in range(25):
        tracks = [tr("p", "person", (0.4, 0.3, 0.5, 0.9))] if i == 4 else []
        r = sel.offer(t0 + i, b"frame%d" % i, tracks, armed=True)
        if r:
            outs.append(r)
    assert len(outs) == 2
    first = outs[0]
    assert first["frame_ts"] == t0 + 4 and first["persons"] == 1 and first["reason"] == "armed_interval"
    assert first["sha256"] == hashlib.sha256(b"frame4").hexdigest()
    # disarming resets the window
    assert sel.offer(t0 + 30, b"x", [], armed=False) is None
    assert sel.offer(t0 + 31, b"y", [], armed=True) is None


def test_escrow_disabled_and_immediate_selection():
    sel = KeyframeSelector(EscrowConfig(enabled=False))
    t0 = ist(23).timestamp()
    assert all(sel.offer(t0 + i, b"f", [], armed=True) is None for i in range(30))
    imm = KeyframeSelector.immediate(t0, b"crit", [tr("v", "truck", (0, 0, 1, 1))], "critical_event")
    assert imm["vehicles"] == 1 and imm["reason"] == "critical_event"
    with pytest.raises(ValueError):
        EscrowConfig(interval_s=0.5)


# ------------------------------------------------------------------ appearance descriptors
def person_crop(top_bgr, bottom_bgr, face_bgr=(200, 180, 160), h=128, w=48):
    img = np.zeros((h, w, 3), np.uint8)
    img[: int(h * 0.18)] = face_bgr  # a standing person's head is ~1/7 of the box
    img[int(h * 0.18) : int(h * 0.55)] = top_bgr
    img[int(h * 0.55) :] = bottom_bgr
    return img


def test_descriptor_ignores_the_head_region():
    e = HistogramEmbedder()
    a = person_crop((0, 0, 200), (200, 0, 0), face_bgr=(255, 255, 255))
    b = person_crop((0, 0, 200), (200, 0, 0), face_bgr=(0, 0, 0))
    va, vb = e.embed([a, b], ["person", "person"])
    assert va.shape == (EMBED_DIM,) and abs(float(np.linalg.norm(va)) - 1.0) < 1e-5
    assert cosine(va, vb) > 0.999  # face pixels never influence the descriptor
    c = person_crop((0, 200, 0), (200, 200, 200))
    (vc,) = e.embed([c], ["person"])
    assert cosine(va, vc) < 0.6
    assert strip_head(a).shape[0] < a.shape[0]


def test_describe_colours_bag_and_vehicle():
    crop = person_crop((0, 0, 220), (220, 0, 0))
    t = tr("p", "person", (0.4, 0.2, 0.5, 0.9), helmet=0.9)
    bag = tr("b", "backpack", (0.45, 0.5, 0.5, 0.6))
    d = describe(crop, t, [t, bag])
    assert d["upper_color"] == "red" and d["lower_color"] == "blue"
    assert d["carrying"] == "bag" and d["headwear"] == "helmet"
    v = describe(np.full((40, 80, 3), (255, 255, 255), np.uint8), tr("v", "truck", (0, 0, 1, 1)), [])
    assert v == {"vehicle_type": "truck", "vehicle_color": "white"}
    assert dominant_colour(np.zeros((0, 0, 3), np.uint8)) == "unknown"


def test_indexer_records_and_counts_reentry_without_identity():
    cfg = IndexerConfig(sample_every_s=0.5, min_samples=2, min_age_s=1.0, end_after_s=3.0)
    idx = AppearanceIndexer(HistogramEmbedder(), cfg)
    img = np.zeros((360, 640, 3), np.uint8)
    img[90:330, 300:360] = person_crop((0, 0, 200), (200, 0, 0), h=240, w=60)
    box = (300 / 640, 90 / 360, 360 / 640, 330 / 360)
    t0 = ist(12).timestamp()
    for i in range(6):
        idx.observe(img, [tr("t1", "person", box)], t0 + i * 0.5)
    recs = idx.finalize(t0 + 10)
    assert len(recs) == 1 and recs[0].samples >= 2 and recs[0].model == "hsv-parts-v1@1.0.0"
    assert recs[0].attributes["upper_color"] == "red"
    # the same clothing comes back as a new track a few minutes later -> visits == 2
    t1 = t0 + 300
    second = tr("t2", "person", box)
    for i in range(4):
        idx.observe(img, [second], t1 + i * 0.5)
    assert second.attributes["appearance_visits"] == 2


def test_track_ref_is_per_day_and_opaque():
    a = track_ref("cam", "t1", "2026-12-01")
    assert a != track_ref("cam", "t1", "2026-12-02") and len(a) == 16 and "t1" not in a
