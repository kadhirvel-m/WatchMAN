#!/usr/bin/env python3
"""Replay harness CLI.

Examples
  # score the built-in synthetic set and enforce thresholds (CI)
  python ml/eval/run_replay.py --gate
  # A08 shadow evaluation: compare a candidate run against the production baseline report
  python ml/eval/run_replay.py --scenarios ml/eval/scenarios/*.json --out candidate.json \
      --baseline reports/prod-baseline.json --gate

Recorded scenarios are JSON files produced from real (consented, retention-compliant) site replays:
{"name", "slice", "start": RFC3339, "flags": {}, "site": SiteConfig, "camera": CameraConfig,
 "frames": [{"t": s, "detections": [{"cls","bbox":[x1,y1,x2,y2],"score","attributes":{}}], "signals": {}}],
 "truth": [{"rule_id","start_s","end_s"}]}
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services" / "vision-worker" / "src"))

from vision_worker.eval.replay import (  # noqa: E402
    EvalReport,
    RuleScore,
    Scenario,
    Thresholds,
    gate,
    promotion_gate,
    scenario_from_dict,
    scenario_to_dict,
    score,
)
from vision_worker.eval.synthetic import scenarios as synthetic  # noqa: E402


def load_scenario(p: Path) -> Scenario:
    return scenario_from_dict(json.loads(p.read_text(encoding="utf-8")))


def load_thresholds(p: Path) -> tuple[Thresholds, dict[str, float]]:
    d = yaml.safe_load(p.read_text(encoding="utf-8"))
    th = Thresholds(
        min_precision=d.get("min_precision", {}),
        min_recall=d.get("min_recall", {}),
        max_false_alerts_per_camera_day=float(d.get("max_false_alerts_per_camera_day", 2.0)),
        default_min_precision=float(d.get("default_min_precision", 0.9)),
        default_min_recall=float(d.get("default_min_recall", 0.9)),
    )
    return th, d.get("promotion", {})


def report_from_dict(d: dict) -> EvalReport:
    rules = {r: RuleScore(v["tp"], v["fp"], v["fn"]) for r, v in d["rules"].items()}
    return EvalReport(rules, int(d["false_alerts"]), float(d["camera_days"]), {})


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scenarios", nargs="*", type=Path, help="recorded scenario JSON (default: synthetic)")
    ap.add_argument("--thresholds", type=Path, default=Path(__file__).with_name("thresholds.yaml"))
    ap.add_argument("--baseline", type=Path, help="baseline report JSON for A08 promotion gate")
    ap.add_argument("--out", type=Path, help="write report JSON here")
    ap.add_argument("--gate", action="store_true", help="exit 1 if any gate fails")
    ap.add_argument("--export-synthetic", type=Path, help="write the synthetic set as recorded JSON here")
    args = ap.parse_args()

    if args.export_synthetic:
        args.export_synthetic.mkdir(parents=True, exist_ok=True)
        for sc in synthetic():
            (args.export_synthetic / f"{sc.name}.json").write_text(json.dumps(scenario_to_dict(sc)))
        return 0
    scs = [load_scenario(p) for p in args.scenarios] if args.scenarios else synthetic()
    rep = score(scs)
    out = rep.as_dict()
    th, promo = load_thresholds(args.thresholds)
    fails = gate(rep, th)
    if args.baseline:
        fails += promotion_gate(
            rep,
            report_from_dict(json.loads(args.baseline.read_text())),
            float(promo.get("max_recall_drop", 0.02)),
            float(promo.get("max_false_alerts_increase", 0.25)),
        )
    out["gate_failures"] = fails
    text = json.dumps(out, indent=2)
    if args.out:
        args.out.write_text(text)
    print(text)
    return 1 if (args.gate and fails) else 0


if __name__ == "__main__":
    raise SystemExit(main())
