from __future__ import annotations

import pytest

from vision_worker.plates import PlateVoter, is_valid_plate, parse_plate


@pytest.mark.parametrize(
    ("raw", "expected", "kind"),
    [
        ("TN01AB1234", "TN01AB1234", "standard"),
        ("tn 01 ab 1234", "TN01AB1234", "standard"),
        ("TN-01-AB-1234", "TN01AB1234", "standard"),
        ("TNO1AB1234", "TN01AB1234", "standard"),  # O -> 0 in district
        ("7N01AB1234", "TN01AB1234", "standard"),  # 7 -> T in state
        ("TN01A81234", "TN01AB1234", "standard"),  # 8 -> B in series
        ("TN01ABI234", "TN01AB1234", "standard"),  # I -> 1 in number
        ("TN0lAB1234", "TN01AB1234", "standard"),  # lowercase l
        ("DL3CAB1234", "DL3CAB1234", "standard"),  # Delhi single-digit RTO, 3-letter series
        ("MH12A1234", "MH12A1234", "standard"),
        ("IND TN01AB1234", "TN01AB1234", "standard"),  # hologram text
        ("22BH1234AB", "22BH1234AB", "bh"),
        ("22 8H 1234 AB", "22BH1234AB", "bh"),
        ("21BH0001A", "21BH0001A", "bh"),
    ],
)
def test_plate_parse_and_correct(raw, expected, kind):
    p = parse_plate(raw)
    assert p is not None and p.text == expected and p.kind == kind


@pytest.mark.parametrize(
    "raw", ["XX01AB1234", "TN01AB12345", "TN00AB1234", "TN01AB0000", "HELLO", "", "12345678"]
)
def test_plate_rejects_invalid(raw):
    assert parse_plate(raw) is None


def test_bh_series_rejects_i_and_o_letters():
    assert parse_plate("22BH1234IO", max_corrections=0) is None


def test_formatted_and_strict_validity():
    assert parse_plate("TN01AB1234").formatted == "TN 01 AB 1234"
    assert parse_plate("22BH1234AB").formatted == "22 BH 1234 AB"
    assert is_valid_plate("TN01AB1234")
    assert not is_valid_plate("TNO1AB1234")


def test_plate_voter_majority_across_frames():
    v = PlateVoter(min_votes=2)
    v.add("TN01AB1234", 0.9)
    assert v.best() is None  # one read is not enough
    v.add("TN01A81234", 0.8)  # corrected to the same plate
    v.add("TN07AB1234", 0.6)
    v.add("garbage", 0.99)
    v.add("TN01AB1234", 0.2)  # below min confidence: ignored
    best = v.best()
    assert best is not None and best[0] == "TN01AB1234" and best[1] > 0.6
