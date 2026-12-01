from __future__ import annotations

import numpy as np

from vision_worker.domain import Detection
from vision_worker.tracking.assignment import linear_assignment
from vision_worker.tracking.bytetrack import ByteTrackConfig, ByteTracker


def test_hungarian_optimal_vs_greedy_trap():
    cost = np.array([[0.1, 0.2], [0.15, 0.9]])
    m, ur, uc = linear_assignment(cost, thresh=1.0)
    assert m == [(0, 1), (1, 0)]  # greedy would take (0,0) and leave 1 with 0.9
    assert ur == [] and uc == []


def test_hungarian_rectangular_and_threshold():
    cost = np.array([[0.1, 0.9, 0.8], [0.7, 0.95, 0.2]])
    m, _ur, uc = linear_assignment(cost, thresh=0.5)
    assert m == [(0, 0), (1, 2)] and uc == [1]
    m2, ur2, _uc2 = linear_assignment(cost.T, thresh=0.5)
    assert m2 == [(0, 0), (2, 1)] and ur2 == [1]
    m3, ur3, _ = linear_assignment(np.array([[0.9]]), thresh=0.5)
    assert m3 == [] and ur3 == [0]


def _walk(tracker, n, start_x, dx, cls="person", score=0.9, t0=0.0, step=0.5, extra=None):
    ids = []
    for i in range(n):
        x = start_x + dx * i
        dets = [Detection(cls, (x, 0.3, x + 0.1, 0.7), score)] + (extra(i) if extra else [])
        tracks = tracker.update(dets, t0 + i * step)
        ids.append([t.track_id for t in tracks if t.cls == cls])
    return ids


def test_track_id_stable_and_confirmed_after_min_hits():
    trk = ByteTracker(ByteTrackConfig(min_hits=2))
    ids = _walk(trk, 10, 0.1, 0.02)
    assert ids[0] == []  # tentative on first frame
    assert len({i[0] for i in ids[1:]}) == 1


def test_two_crossing_people_keep_identities():
    trk = ByteTracker()
    seen = {"a": set(), "b": set()}
    for i in range(20):
        xa, xb = 0.1 + 0.03 * i, 0.7 - 0.03 * i
        tracks = trk.update(
            [
                Detection("person", (xa, 0.2, xa + 0.08, 0.6), 0.9),
                Detection("person", (xb, 0.25, xb + 0.08, 0.7), 0.9),
            ],
            i * 0.5,
        )
        for t in tracks:
            seen["a" if abs(t.bbox[1] - 0.2) < abs(t.bbox[1] - 0.25) else "b"].add(t.track_id)
    assert len(seen["a"]) == 1 and len(seen["b"]) == 1 and seen["a"] != seen["b"]


def test_low_score_detections_extend_tracks_byte_association():
    trk = ByteTracker()
    ids = []
    for i in range(12):
        score = 0.9 if i < 4 or i > 8 else 0.3  # occlusion: score drops
        x = 0.1 + 0.01 * i
        tracks = trk.update([Detection("person", (x, 0.3, x + 0.1, 0.7), score)], i * 0.5)
        ids.extend(t.track_id for t in tracks)
    assert len(set(ids)) == 1


def test_lost_track_recovered_within_buffer_and_removed_after():
    trk = ByteTracker(ByteTrackConfig(track_buffer_s=3.0))
    d = Detection("tray", (0.4, 0.4, 0.5, 0.5), 0.9)
    trk.update([d], 0.0)
    first = trk.update([d], 0.5)[0].track_id
    trk.update([], 1.0)
    assert trk.update([d], 2.0)[0].track_id == first  # recovered
    trk.update([], 2.5)
    trk.update([], 6.0)
    trk.update([d], 6.5)
    later = trk.update([d], 7.0)
    assert later[0].track_id != first


def test_class_aware_association_and_velocity_estimate():
    trk = ByteTracker()
    for i in range(6):
        x = 0.1 + 0.05 * i
        out = trk.update(
            [
                Detection("person", (x, 0.3, x + 0.1, 0.7), 0.9),
                Detection("tray", (x, 0.3, x + 0.1, 0.7), 0.9),
            ],
            i * 1.0,
        )
    assert {t.cls for t in out} == {"person", "tray"}
    assert len({t.track_id for t in out}) == 2
    assert all(abs(t.velocity[0] - 0.05) < 0.02 for t in out)


def test_out_of_order_frames_ignored():
    trk = ByteTracker()
    d = Detection("person", (0.1, 0.1, 0.2, 0.5), 0.9)
    trk.update([d], 10.0)
    trk.update([d], 10.5)
    assert trk.update([d], 5.0) == []  # stale timestamp: no corruption, no output
    assert len(trk.update([d], 11.0)) == 1
