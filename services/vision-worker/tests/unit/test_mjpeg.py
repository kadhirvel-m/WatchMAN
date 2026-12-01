from __future__ import annotations

from datetime import UTC, datetime

import pytest

from vision_worker.intake.mjpeg import Backoff, MultipartParser, StreamError, parse_frame_ts

JPG = b"\xff\xd8" + b"x" * 100 + b"\xff\xd9"


def part(body, ts=None, clen=True):
    h = b"--frame\r\nContent-Type: image/jpeg\r\n"
    if clen:
        h += b"Content-Length: %d\r\n" % len(body)
    if ts:
        h += b"X-WM-Frame-Ts: " + ts.encode() + b"\r\n"
    return h + b"\r\n" + body + b"\r\n"


def test_parser_handles_chunk_boundaries_anywhere():
    stream = (
        part(JPG, "2026-12-01T10:00:00.500Z")
        + part(JPG + b"2", "1764583200123")
        + part(JPG, clen=False)
        + b"--frame"
    )
    for chunk in (1, 7, 64, len(stream)):
        p = MultipartParser("frame", 1 << 20)
        out = []
        for i in range(0, len(stream), chunk):
            out += p.feed(stream[i : i + chunk])
        assert len(out) == 3
        assert out[0][1] == JPG and out[1][1] == JPG + b"2" and out[2][1] == JPG
        assert out[0][0]["x-wm-frame-ts"] == "2026-12-01T10:00:00.500Z"


def test_parser_rejects_oversize_frames():
    p = MultipartParser("frame", 50)
    with pytest.raises(StreamError):
        p.feed(part(JPG))


def test_frame_ts_formats():
    assert parse_frame_ts("2026-12-01T10:00:00.500Z") == datetime(2026, 12, 1, 10, 0, 0, 500000, tzinfo=UTC)
    assert parse_frame_ts("1764583200123").year == 2025 or parse_frame_ts("1764583200123").year == 2026
    assert parse_frame_ts("1764583200").tzinfo is UTC
    assert parse_frame_ts("garbage") is None and parse_frame_ts(None) is None


def test_backoff_caps_and_resets():
    b = Backoff(1.0, 60.0, jitter=0.0)
    seq = [b.next() for _ in range(10)]
    assert seq[:4] == [1, 2, 4, 8] and max(seq) == 60
    b.reset()
    assert b.next() == 1
