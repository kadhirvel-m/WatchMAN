from __future__ import annotations

import numpy as np
import pytest
from pydantic import ValidationError

from vision_worker.geometry import (
    Zone,
    ZoneKind,
    bbox_fraction_in_polygon,
    crossing_direction,
    ground_distance,
    iou,
    iou_matrix,
    point_in_polygon,
)

SQUARE = ((0.2, 0.2), (0.6, 0.2), (0.6, 0.6), (0.2, 0.6))
CONCAVE = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.5, 0.4), (0.0, 1.0))


def test_point_in_polygon_convex_concave_and_edges():
    assert point_in_polygon((0.4, 0.4), SQUARE)
    assert not point_in_polygon((0.7, 0.4), SQUARE)
    assert point_in_polygon((0.2, 0.4), SQUARE)  # on edge counts as inside
    assert point_in_polygon((0.5, 0.2), CONCAVE)
    assert not point_in_polygon((0.5, 0.8), CONCAVE)  # inside the notch


def test_zone_validation_rejects_out_of_range_degenerate_and_bad_lines():
    with pytest.raises(ValidationError):
        Zone(id="a", polygon=((0, 0), (1.2, 0), (1, 1)))
    with pytest.raises(ValidationError):
        Zone(id="a", polygon=((0, 0), (0.5, 0.5), (1, 1)))  # zero area
    with pytest.raises(ValidationError):
        Zone(id="a", kind=ZoneKind.LINE, polygon=((0, 0), (0.5, 0.5), (1, 1)))
    with pytest.raises(ValidationError):
        Zone(id="a", polygon=((0, 0), (1, 0), (float("nan"), 1)))


def test_zone_accepts_jsonb_point_dicts():
    zz = Zone(id="a", polygon={"points": [{"x": 0, "y": 0}, {"x": 1, "y": 0}, {"x": 1, "y": 1}]})
    assert zz.contains((0.9, 0.1))


def test_bbox_fraction():
    assert bbox_fraction_in_polygon((0.2, 0.2, 0.6, 0.6), SQUARE) == pytest.approx(1.0)
    assert bbox_fraction_in_polygon((0.4, 0.2, 0.8, 0.6), SQUARE) == pytest.approx(0.5)
    assert bbox_fraction_in_polygon((0.7, 0.7, 0.9, 0.9), SQUARE) == 0.0


def test_line_crossing_direction_and_on_line_step_counted_once():
    line = Zone(id="l", kind=ZoneKind.LINE, polygon=((0.0, 0.5), (1.0, 0.5)))
    assert crossing_direction((0.5, 0.6), (0.5, 0.4), line) == 1
    assert crossing_direction((0.5, 0.4), (0.5, 0.6), line) == -1
    assert crossing_direction((0.5, 0.4), (0.5, 0.45), line) == 0
    # stepping exactly onto the line counts once; stepping off it does not count again
    assert crossing_direction((0.5, 0.46), (0.5, 0.5), line) == -1
    assert crossing_direction((0.5, 0.5), (0.5, 0.54), line) == 0
    flipped = Zone(id="l", kind=ZoneKind.LINE, polygon=((0.0, 0.5), (1.0, 0.5)), in_direction=-1)
    assert crossing_direction((0.5, 0.6), (0.5, 0.4), flipped) == -1
    # outside the segment's extent: no crossing
    short = Zone(id="s", kind=ZoneKind.LINE, polygon=((0.0, 0.5), (0.3, 0.5)))
    assert crossing_direction((0.5, 0.6), (0.5, 0.4), short) == 0


def test_iou_scalar_and_matrix_agree():
    a = [(0, 0, 0.5, 0.5), (0.25, 0.25, 0.75, 0.75)]
    b = [(0, 0, 0.5, 0.5), (0.5, 0.5, 1, 1), (0.9, 0.9, 1, 1)]
    mat = iou_matrix(np.array(a, np.float32), np.array(b, np.float32))
    for i, x in enumerate(a):
        for j, y in enumerate(b):
            assert mat[i, j] == pytest.approx(iou(x, y), abs=1e-6)
    assert iou_matrix(np.zeros((0, 4)), np.array(b)).shape == (0, 3)


def test_ground_distance_is_scale_relative():
    near = ground_distance((0.0, 0.5, 0.1, 0.9), (0.15, 0.5, 0.25, 0.9))
    far = ground_distance((0.0, 0.1, 0.02, 0.18), (0.03, 0.1, 0.05, 0.18))
    assert near == pytest.approx(far, rel=0.05)
