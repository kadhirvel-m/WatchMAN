"""ByteTrack (Zhang et al., 2022, MIT) re-implemented in numpy.

Differences from the reference implementation, deliberate for CCTV at 2-15 fps:
- association is class-aware (a tray never inherits a person's id);
- track lifetime is measured in seconds, not frames, because per-camera fps changes with load;
- velocity for rules is an exponentially smoothed centre velocity in normalised units/second.
"""

from __future__ import annotations

import itertools
from dataclasses import dataclass, field
from enum import IntEnum

import numpy as np

from vision_worker.domain import BBox, Detection, Track
from vision_worker.geometry import iou_matrix
from vision_worker.tracking.assignment import linear_assignment


class KalmanFilterXYAH:
    """Constant-velocity Kalman filter on (cx, cy, aspect, h)."""

    _std_pos = 1.0 / 20
    _std_vel = 1.0 / 160

    def __init__(self) -> None:
        ndim = 4
        self._motion = np.eye(2 * ndim)
        for i in range(ndim):
            self._motion[i, ndim + i] = 1.0
        self._update = np.eye(ndim, 2 * ndim)

    def initiate(self, z: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        mean = np.r_[z, np.zeros_like(z)]
        h = z[3]
        std = [
            2 * self._std_pos * h,
            2 * self._std_pos * h,
            1e-2,
            2 * self._std_pos * h,
            10 * self._std_vel * h,
            10 * self._std_vel * h,
            1e-5,
            10 * self._std_vel * h,
        ]
        return mean, np.diag(np.square(std))

    def predict(self, mean: np.ndarray, cov: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        h = mean[3]
        std = np.r_[
            [self._std_pos * h, self._std_pos * h, 1e-2, self._std_pos * h],
            [self._std_vel * h, self._std_vel * h, 1e-5, self._std_vel * h],
        ]
        q = np.diag(np.square(std))
        mean = self._motion @ mean
        cov = self._motion @ cov @ self._motion.T + q
        return mean, cov

    def update(self, mean: np.ndarray, cov: np.ndarray, z: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        h = mean[3]
        r = np.diag(np.square([self._std_pos * h, self._std_pos * h, 1e-1, self._std_pos * h]))
        proj_mean = self._update @ mean
        proj_cov = self._update @ cov @ self._update.T + r
        gain = np.linalg.solve(proj_cov.T, (cov @ self._update.T).T).T
        innovation = z - proj_mean
        new_mean = mean + innovation @ gain.T
        new_cov = cov - gain @ proj_cov @ gain.T
        return new_mean, new_cov


def xyxy_to_xyah(b: BBox) -> np.ndarray:
    x1, y1, x2, y2 = b
    w, h = max(x2 - x1, 1e-6), max(y2 - y1, 1e-6)
    return np.array([(x1 + x2) / 2, (y1 + y2) / 2, w / h, h], dtype=np.float64)


def xyah_to_xyxy(m: np.ndarray) -> BBox:
    cx, cy, a, h = (float(v) for v in m[:4])
    h = max(h, 1e-6)
    w = a * h
    return (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)


class TrackState(IntEnum):
    TENTATIVE = 0
    TRACKED = 1
    LOST = 2
    REMOVED = 3


_ids = itertools.count(1)


@dataclass
class STrack:
    cls: str
    bbox: BBox
    score: float
    first_ts: float
    last_ts: float
    mean: np.ndarray
    cov: np.ndarray
    state: TrackState = TrackState.TENTATIVE
    hits: int = 1
    track_id: str = ""
    velocity: tuple[float, float] = (0.0, 0.0)
    attributes: dict[str, object] = field(default_factory=dict)

    def predicted_bbox(self) -> BBox:
        return xyah_to_xyxy(self.mean)


@dataclass(frozen=True)
class ByteTrackConfig:
    track_thresh: float = 0.5  # "high" detections
    low_thresh: float = 0.1  # "low" detections used in the second association
    new_track_thresh: float = 0.6
    match_iou: float = 0.2  # min IoU for first association (cost = 1-IoU <= 0.8)
    low_match_iou: float = 0.5
    unconfirmed_match_iou: float = 0.3
    min_hits: int = 2  # tentative -> tracked after this many hits
    track_buffer_s: float = 3.0  # keep LOST tracks for re-association this long
    velocity_alpha: float = 0.4


class ByteTracker:
    def __init__(self, cfg: ByteTrackConfig | None = None, id_prefix: str = "t") -> None:
        self.cfg = cfg or ByteTrackConfig()
        self.kf = KalmanFilterXYAH()
        self.tracked: list[STrack] = []
        self.lost: list[STrack] = []
        self._prefix = id_prefix
        self._last_ts: float | None = None

    def reset(self) -> None:
        self.tracked.clear()
        self.lost.clear()
        self._last_ts = None

    def update(self, detections: list[Detection], ts: float) -> list[Track]:
        """Advance one frame and return confirmed, currently-visible tracks."""
        cfg = self.cfg
        if self._last_ts is not None and ts < self._last_ts:
            # Out-of-order frame (V07 clock games): ignore rather than corrupt the filters.
            return self._visible(ts)
        self._last_ts = ts

        high = [d for d in detections if d.score >= cfg.track_thresh]
        low = [d for d in detections if cfg.low_thresh <= d.score < cfg.track_thresh]

        for t in itertools.chain(self.tracked, self.lost):
            t.mean, t.cov = self.kf.predict(t.mean, t.cov)

        confirmed = [t for t in self.tracked if t.state is TrackState.TRACKED]
        unconfirmed = [t for t in self.tracked if t.state is TrackState.TENTATIVE]
        pool = confirmed + self.lost

        # 1st association: high-score detections vs confirmed + lost tracks
        m1, u_trk1, u_det1 = self._associate(pool, high, 1.0 - cfg.match_iou)
        for ti, di in m1:
            self._apply(pool[ti], high[di], ts)
        # 2nd association: low-score detections vs still-unmatched *tracked* tracks (not lost)
        remain = [pool[i] for i in u_trk1 if pool[i].state is TrackState.TRACKED]
        m2, u_trk2, _ = self._associate(remain, low, 1.0 - cfg.low_match_iou)
        for ti, di in m2:
            self._apply(remain[ti], low[di], ts)
        for i in u_trk2:
            remain[i].state = TrackState.LOST
        # 3rd: unconfirmed vs remaining high detections
        rest_high = [high[i] for i in u_det1]
        m3, u_unc, u_det3 = self._associate(unconfirmed, rest_high, 1.0 - cfg.unconfirmed_match_iou)
        for ti, di in m3:
            self._apply(unconfirmed[ti], rest_high[di], ts)
        for i in u_unc:
            unconfirmed[i].state = TrackState.REMOVED
        # new tracks
        for i in u_det3:
            d = rest_high[i]
            if d.score < cfg.new_track_thresh:
                continue
            mean, cov = self.kf.initiate(xyxy_to_xyah(d.bbox))
            st = STrack(cls=d.cls, bbox=d.bbox, score=d.score, first_ts=ts, last_ts=ts, mean=mean, cov=cov)
            if cfg.min_hits <= 1:
                st.state = TrackState.TRACKED
                st.track_id = f"{self._prefix}{next(_ids)}"
            self.tracked.append(st)

        # bookkeeping
        all_tracks = [
            t for t in itertools.chain(self.tracked, self.lost) if t.state is not TrackState.REMOVED
        ]
        for t in all_tracks:
            if t.state is TrackState.LOST and ts - t.last_ts > cfg.track_buffer_s:
                t.state = TrackState.REMOVED
        self.tracked = [t for t in all_tracks if t.state in (TrackState.TRACKED, TrackState.TENTATIVE)]
        self.lost = [t for t in all_tracks if t.state is TrackState.LOST]
        return self._visible(ts)

    def _visible(self, ts: float) -> list[Track]:
        out: list[Track] = []
        for t in self.tracked:
            if t.state is TrackState.TRACKED and t.last_ts == ts:
                out.append(
                    Track(
                        track_id=t.track_id,
                        cls=t.cls,
                        bbox=t.bbox,
                        score=t.score,
                        age_s=ts - t.first_ts,
                        velocity=t.velocity,
                        attributes=t.attributes,
                    )
                )
        return out

    def _associate(
        self, tracks: list[STrack], dets: list[Detection], max_cost: float
    ) -> tuple[list[tuple[int, int]], list[int], list[int]]:
        if not tracks or not dets:
            return [], list(range(len(tracks))), list(range(len(dets)))
        tb = np.array([t.predicted_bbox() for t in tracks], dtype=np.float32)
        db = np.array([d.bbox for d in dets], dtype=np.float32)
        cost = 1.0 - iou_matrix(tb, db)
        cls_mismatch = np.array([[t.cls != d.cls for d in dets] for t in tracks])
        cost = np.where(cls_mismatch, np.inf, cost)
        # ByteTrack fuses detection score into the cost for the first association
        scores = np.array([d.score for d in dets], dtype=np.float32)[None, :]
        fused = 1.0 - (1.0 - cost) * scores
        fused = np.where(np.isfinite(cost) & (cost <= max_cost), fused, np.inf)
        return linear_assignment(fused, thresh=max_cost)

    def _apply(self, t: STrack, d: Detection, ts: float) -> None:
        prev_c = ((t.bbox[0] + t.bbox[2]) / 2, (t.bbox[1] + t.bbox[3]) / 2)
        dt = ts - t.last_ts
        t.mean, t.cov = self.kf.update(t.mean, t.cov, xyxy_to_xyah(d.bbox))
        t.bbox = d.bbox
        t.score = d.score
        if dt > 0:
            c = ((d.bbox[0] + d.bbox[2]) / 2, (d.bbox[1] + d.bbox[3]) / 2)
            inst = ((c[0] - prev_c[0]) / dt, (c[1] - prev_c[1]) / dt)
            a = self.cfg.velocity_alpha
            t.velocity = (a * inst[0] + (1 - a) * t.velocity[0], a * inst[1] + (1 - a) * t.velocity[1])
        t.last_ts = ts
        t.hits += 1
        if t.state is TrackState.LOST:
            t.state = TrackState.TRACKED
        elif t.state is TrackState.TENTATIVE and t.hits >= self.cfg.min_hits:
            t.state = TrackState.TRACKED
            t.track_id = f"{self._prefix}{next(_ids)}"
