#!/usr/bin/env python3
"""Fine-tune RF-DETR (Apache-2.0) from a config in ml/training/configs/. Requires ``pip install rfdetr``
on a GPU training node (not part of the vision-worker image)."""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

import yaml


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--config", type=Path, required=True)
    ap.add_argument("--output", type=Path, default=Path("runs"))
    args = ap.parse_args()
    cfg = yaml.safe_load(args.config.read_text(encoding="utf-8"))
    seed = int(cfg["train"]["seed"])
    random.seed(seed)
    import numpy as np
    import torch

    np.random.seed(seed)
    torch.manual_seed(seed)
    import rfdetr

    variant = {"base": "RFDETRBase", "medium": "RFDETRMedium", "large": "RFDETRLarge"}[
        cfg["model"]["variant"]
    ]
    model = getattr(rfdetr, variant)(
        pretrain_weights=cfg["model"]["pretrain_weights"], resolution=cfg["model"]["resolution"]
    )
    out = args.output / cfg["export"]["registry_name"]
    out.mkdir(parents=True, exist_ok=True)
    t = cfg["train"]
    model.train(
        dataset_dir=cfg["dataset"]["root"],
        epochs=t["epochs"],
        batch_size=t["batch_size"],
        grad_accum_steps=t["grad_accum_steps"],
        lr=t["lr"],
        lr_encoder=t.get("lr_encoder", t["lr"]),
        weight_decay=t["weight_decay"],
        output_dir=str(out),
        early_stopping=True,
        early_stopping_patience=t.get("early_stopping_patience", 10),
        seed=seed,
    )
    # Reproducibility record next to the checkpoint (dataset version + config hash), see mle-workflow.
    (out / "training_record.json").write_text(json.dumps({"config": cfg, "seed": seed}, indent=2))
    ckpt = out / "checkpoint_best_ema.pth"
    print(f"done: {out}; next: ml/export/export_onnx.py --family rf-detr --checkpoint {ckpt}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
