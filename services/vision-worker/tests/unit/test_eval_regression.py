"""Replay-harness regression gates (ml/eval/thresholds.yaml) and A08 promotion gate."""

from __future__ import annotations

import copy
import functools
import random

import yaml

from vision_worker.domain import Detection
from vision_worker.eval.replay import Thresholds, gate, promotion_gate, score
from vision_worker.eval.synthetic import scenarios


def thresholds(repo_root):
    d = yaml.safe_load((repo_root / "ml" / "eval" / "thresholds.yaml").read_text())
    return Thresholds(
        d["min_precision"],
        d["min_recall"],
        d["max_false_alerts_per_camera_day"],
        d["default_min_precision"],
        d["default_min_recall"],
    )


def test_A08_replay_set_meets_thresholds_and_false_alert_slo(repo_root):
    rep = baseline()
    fails = gate(rep, thresholds(repo_root))
    assert fails == [], fails
    assert rep.false_alerts_per_camera_day <= 2.0
    assert rep.camera_days > 0.05


@functools.lru_cache(maxsize=1)
def baseline():
    return score(scenarios())


def degrade(scs, drop=0.7, seed=0):
    """Simulate a regressed model: misses most detections."""
    rng = random.Random(seed)
    out = copy.deepcopy(scs)
    for sc in out:
        for fr in sc.frames:
            fr.detections = [d for d in fr.detections if rng.random() > drop]
    return out


def noisy(scs, seed=0):
    """Simulate a hallucinating model: persistent phantom person at night on the shop floor."""
    out = copy.deepcopy(scs)
    for sc in out:
        if sc.name == "intrusion_night":
            for fr in sc.frames:
                if 100 <= fr.t <= 140:
                    fr.detections.append((Detection("person", (0.8, 0.1, 0.9, 0.4), 0.8), {}))
    return out


def test_A08_promotion_gate_blocks_recall_regression():
    base = baseline()
    cand = score(degrade(scenarios()))
    assert promotion_gate(cand, base)


def test_A08_promotion_gate_blocks_false_alert_regression():
    base = baseline()
    cand = score(noisy(scenarios()))
    assert cand.false_alerts > base.false_alerts
    assert any("false alerts" in f for f in promotion_gate(cand, base, max_fa_increase=0.0))


def test_A08_promotion_gate_passes_identical_model():
    assert promotion_gate(score(scenarios()), baseline()) == []


def test_recorded_scenario_format_round_trip(tmp_path, repo_root):
    import json
    import subprocess
    import sys

    from vision_worker.eval.replay import scenario_from_dict, scenario_to_dict

    sc = next(s for s in scenarios() if s.name == "unauthorised_zone")
    back = scenario_from_dict(json.loads(json.dumps(scenario_to_dict(sc))))
    assert score([back]).as_dict()["rules"] == score([sc]).as_dict()["rules"]
    # CLI: export + replay recorded files + gate
    cli = repo_root / "ml" / "eval" / "run_replay.py"
    subprocess.run([sys.executable, str(cli), "--export-synthetic", str(tmp_path)], check=True)
    files = sorted(str(p) for p in tmp_path.glob("*.json"))
    cmd = [sys.executable, str(cli), "--gate", "--scenarios", *files]
    r = subprocess.run(cmd, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout[-2000:] + r.stderr[-2000:]
    assert json.loads(r.stdout)["gate_failures"] == []
