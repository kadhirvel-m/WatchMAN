"""Replay harness: run tracker + rule engine over recorded / synthetic detection sequences and score
events against ground truth (precision, recall, false alerts per camera-day).

Used by ``ml/eval/run_replay.py`` (CLI, shadow evaluation of model/rule changes) and by the
regression tests that enforce ``ml/eval/thresholds.yaml``.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from vision_worker.config_store import CameraConfig, SiteConfig, TenantConfig
from vision_worker.domain import Candidate, Detection, FrameObservation, Severity
from vision_worker.geometry import iou
from vision_worker.rules.engine import CameraRuleEngine
from vision_worker.suppression import SuppressionConfig
from vision_worker.tracking.bytetrack import ByteTracker


@dataclass
class FrameRecord:
    t: float  # seconds from scenario start
    detections: list[tuple[Detection, dict[str, Any]]]  # detection + attributes (classifier outputs)
    signals: dict[str, Any] = field(default_factory=dict)


@dataclass
class GroundTruth:
    rule_id: str
    start_s: float
    end_s: float


@dataclass
class Scenario:
    name: str
    camera: CameraConfig
    site: SiteConfig
    start: datetime
    frames: list[FrameRecord]
    truth: list[GroundTruth]
    flags: dict[str, bool] = field(default_factory=dict)
    slice: str = "default"  # e.g. "day", "night", "glare" for slice metrics

    @property
    def duration_s(self) -> float:
        return self.frames[-1].t - self.frames[0].t if self.frames else 0.0


@dataclass
class RuleScore:
    tp: int = 0
    fp: int = 0
    fn: int = 0

    @property
    def precision(self) -> float:
        return self.tp / (self.tp + self.fp) if self.tp + self.fp else 1.0

    @property
    def recall(self) -> float:
        return self.tp / (self.tp + self.fn) if self.tp + self.fn else 1.0


@dataclass
class EvalReport:
    per_rule: dict[str, RuleScore]
    false_alerts: int
    camera_days: float
    events: dict[str, list[Candidate]]
    per_slice_fp: dict[str, int] = field(default_factory=dict)

    @property
    def false_alerts_per_camera_day(self) -> float:
        return self.false_alerts / self.camera_days if self.camera_days > 0 else 0.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "rules": {
                r: {
                    "tp": s.tp,
                    "fp": s.fp,
                    "fn": s.fn,
                    "precision": round(s.precision, 4),
                    "recall": round(s.recall, 4),
                }
                for r, s in sorted(self.per_rule.items())
            },
            "false_alerts": self.false_alerts,
            "camera_days": round(self.camera_days, 4),
            "false_alerts_per_camera_day": round(self.false_alerts_per_camera_day, 4),
            "per_slice_fp": dict(self.per_slice_fp),
        }


def run_scenario(
    sc: Scenario, supp: SuppressionConfig | None = None, tolerance_s: float = 5.0
) -> list[Candidate]:
    tenant = TenantConfig(
        tenant_id=sc.camera.tenant_id,
        flags=sc.flags,
        sites={sc.site.id: sc.site},
        cameras=[sc.camera],
    )
    ctx = tenant.context_for(sc.camera)
    engine = CameraRuleEngine(ctx, sc.camera.rules, supp or SuppressionConfig())
    tracker = ByteTracker()
    out: list[Candidate] = []
    for fr in sc.frames:
        ts = sc.start + timedelta(seconds=fr.t)
        tracks = tracker.update([d for d, _ in fr.detections], ts.timestamp())
        for tr in tracks:  # carry classifier attributes from the best-overlapping detection
            best = max(
                fr.detections, key=lambda da: iou(da[0].bbox, tr.bbox) if da[0].cls == tr.cls else -1.0
            )
            if best[0].cls == tr.cls and iou(best[0].bbox, tr.bbox) > 0.3:
                tr.attributes.update(best[1])
        obs = FrameObservation(
            tenant_id=tenant.tenant_id,
            site_id=sc.site.id,
            camera_id=sc.camera.id,
            ts=ts,
            tracks=tracks,
            signals=dict(fr.signals),
        )
        out.extend(engine.evaluate(obs).passed)
    return out


def score(
    scenarios: list[Scenario],
    supp: SuppressionConfig | None = None,
    tolerance_s: float = 10.0,
    alert_min_severity: Severity = Severity.LOW,
) -> EvalReport:
    per_rule: dict[str, RuleScore] = defaultdict(RuleScore)
    false_alerts = 0
    seconds = 0.0
    events: dict[str, list[Candidate]] = {}
    per_slice: dict[str, int] = defaultdict(int)
    for sc in scenarios:
        evs = run_scenario(sc, supp)
        events[sc.name] = evs
        seconds += max(sc.duration_s, 1.0)
        scored_rules = {g.rule_id for g in sc.truth} | {r.rule_id for r in sc.camera.rules}
        unmatched = list(sc.truth)
        for e in evs:
            if e.rule_id not in scored_rules:
                continue
            t = (e.detected_at - sc.start).total_seconds()
            hit = next(
                (
                    g
                    for g in unmatched
                    if g.rule_id == e.rule_id and g.start_s - tolerance_s <= t <= g.end_s + tolerance_s
                ),
                None,
            )
            if hit is not None:
                unmatched.remove(hit)
                per_rule[e.rule_id].tp += 1
            elif any(
                g.rule_id == e.rule_id and g.start_s - tolerance_s <= t <= g.end_s + tolerance_s
                for g in sc.truth
            ):
                continue  # duplicate of an already-matched incident: neither TP nor FP
            else:
                per_rule[e.rule_id].fp += 1
                if e.severity >= alert_min_severity:
                    false_alerts += 1
                    per_slice[sc.slice] += 1
        for g in unmatched:
            per_rule[g.rule_id].fn += 1
    return EvalReport(dict(per_rule), false_alerts, seconds / 86400.0, events, dict(per_slice))


@dataclass(frozen=True)
class Thresholds:
    min_precision: dict[str, float]
    min_recall: dict[str, float]
    max_false_alerts_per_camera_day: float = 2.0
    default_min_precision: float = 0.9
    default_min_recall: float = 0.9


def gate(report: EvalReport, th: Thresholds) -> list[str]:
    """Return human-readable gate failures (empty list == pass). Fails closed on missing rules."""
    fails = []
    for rule, s in report.per_rule.items():
        p_min = th.min_precision.get(rule, th.default_min_precision)
        r_min = th.min_recall.get(rule, th.default_min_recall)
        if s.precision < p_min:
            fails.append(f"{rule}: precision {s.precision:.3f} < {p_min}")
        if s.recall < r_min:
            fails.append(f"{rule}: recall {s.recall:.3f} < {r_min}")
    for rule in set(th.min_recall) - set(report.per_rule):
        fails.append(f"{rule}: no ground truth in replay set (gate requires coverage)")
    if report.false_alerts_per_camera_day > th.max_false_alerts_per_camera_day:
        fa = report.false_alerts_per_camera_day
        fails.append(f"false alerts/camera-day {fa:.2f} > {th.max_false_alerts_per_camera_day}")
    return fails


def promotion_gate(
    candidate: EvalReport, baseline: EvalReport, max_recall_drop: float = 0.02, max_fa_increase: float = 0.25
) -> list[str]:
    """A08 shadow evaluation: a new model/rule version may not regress recall on any rule by more
    than ``max_recall_drop`` nor raise false alerts/camera-day by more than ``max_fa_increase``."""
    fails = []
    for rule, b in baseline.per_rule.items():
        c = candidate.per_rule.get(rule)
        if c is None:
            fails.append(f"{rule}: missing in candidate run")
            continue
        if b.recall - c.recall > max_recall_drop:
            fails.append(f"{rule}: recall {c.recall:.3f} vs baseline {b.recall:.3f}")
    delta = candidate.false_alerts_per_camera_day - baseline.false_alerts_per_camera_day
    if delta > max_fa_increase:
        fails.append(f"false alerts/camera-day +{delta:.2f} vs baseline")
    return fails


def scenario_to_dict(sc: Scenario) -> dict[str, Any]:
    """Recorded-scenario JSON format (see ml/README.md#replay-format)."""
    return {
        "name": sc.name,
        "slice": sc.slice,
        "start": sc.start.isoformat(),
        "flags": sc.flags,
        "site": sc.site.model_dump(mode="json"),
        "camera": sc.camera.model_dump(mode="json"),
        "frames": [
            {
                "t": f.t,
                "detections": [
                    {"cls": d.cls, "bbox": list(d.bbox), "score": d.score, "attributes": a}
                    for d, a in f.detections
                ],
                "signals": f.signals,
            }
            for f in sc.frames
        ],
        "truth": [{"rule_id": g.rule_id, "start_s": g.start_s, "end_s": g.end_s} for g in sc.truth],
    }


def scenario_from_dict(d: dict[str, Any]) -> Scenario:
    frames = [
        FrameRecord(
            t=float(f["t"]),
            detections=[
                (Detection(x["cls"], tuple(x["bbox"]), float(x["score"])), dict(x.get("attributes") or {}))
                for x in f.get("detections", [])
            ],
            signals=dict(f.get("signals") or {}),
        )
        for f in d["frames"]
    ]
    return Scenario(
        name=str(d["name"]),
        camera=CameraConfig.model_validate(d["camera"]),
        site=SiteConfig.model_validate(d["site"]),
        start=datetime.fromisoformat(str(d["start"]).replace("Z", "+00:00")),
        frames=frames,
        truth=[
            GroundTruth(str(g["rule_id"]), float(g["start_s"]), float(g["end_s"])) for g in d.get("truth", [])
        ],
        flags=dict(d.get("flags") or {}),
        slice=str(d.get("slice", "default")),
    )


def utc(year: int, month: int, day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=UTC)
