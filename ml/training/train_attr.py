#!/usr/bin/env python3
"""Train a crop-level multi-label attribute classifier (helmet/mask/covered-face, PPE, phone-in-hand).

Data: COCO export with person boxes + boolean attributes (ml/datasets/spec.yaml). Crops are cut with
the same padding as vision-worker's ``secondary.crop`` (train/serve parity). Backbone MobileNetV3-Small
(torchvision, BSD-3-Clause). Saves the full module for ml/export/export_onnx.py --family torch.
"""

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

    import numpy as np
    import torch
    from PIL import Image
    from torch import nn
    from torch.utils.data import DataLoader, Dataset
    from torchvision import models, transforms

    seed = int(cfg["train"]["seed"])
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    labels: list[str] = list(cfg["labels"])
    h, w = cfg["model"]["input_size"]

    class Crops(Dataset):  # type: ignore[type-arg]
        def __init__(self, split: str, train: bool) -> None:
            root = Path(cfg["dataset"]["root"])
            coco = json.loads((root / f"{split}.json").read_text())
            imgs = {i["id"]: i for i in coco["images"]}
            self.items = [
                (
                    root / "images" / imgs[a["image_id"]]["file_name"],
                    a["bbox"],
                    [float(bool((a.get("attributes") or {}).get(lb))) for lb in labels],
                )
                for a in coco["annotations"]
                if a["category_id"] == 1
            ]
            aug = [transforms.ColorJitter(0.3, 0.3, 0.3), transforms.RandomHorizontalFlip()] if train else []
            self.tf = transforms.Compose(
                [
                    transforms.Resize((h, w)),
                    *aug,
                    transforms.ToTensor(),
                    transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
                ]
            )

        def __len__(self) -> int:
            return len(self.items)

        def __getitem__(self, i: int):  # type: ignore[no-untyped-def]
            path, (x, y, bw, bh), target = self.items[i]
            img = Image.open(path).convert("RGB")
            pad_w, pad_h = 0.05 * bw, 0.05 * bh  # == secondary.crop(pad=0.05)
            img = img.crop((max(x - pad_w, 0), max(y - pad_h, 0), x + bw + pad_w, y + bh + pad_h))
            return self.tf(img), torch.tensor(target)  # (3,H,W), (L,)

    train_dl = DataLoader(
        Crops("train", True),
        batch_size=cfg["train"]["batch_size"],
        shuffle=True,
        num_workers=4,
        pin_memory=device.type == "cuda",
    )
    val_dl = DataLoader(Crops("val", False), batch_size=256, num_workers=4)

    model = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.IMAGENET1K_V1)
    model.classifier[-1] = nn.Linear(model.classifier[-1].in_features, len(labels))
    model.to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=cfg["train"]["lr"])
    loss_fn = nn.BCEWithLogitsLoss()
    scaler = torch.amp.GradScaler(enabled=device.type == "cuda")
    best = float("inf")
    out = args.output / cfg["export"]["registry_name"]
    out.mkdir(parents=True, exist_ok=True)
    for epoch in range(cfg["train"]["epochs"]):
        model.train()
        for xb, yb in train_dl:
            x, y = xb.to(device, non_blocking=True), yb.to(device, non_blocking=True)
            opt.zero_grad(set_to_none=True)
            with torch.autocast(device.type, enabled=device.type == "cuda"):
                loss = loss_fn(model(x), y)  # logits (B,L)
            scaler.scale(loss).backward()
            scaler.step(opt)
            scaler.update()
        model.eval()
        total, n = 0.0, 0
        with torch.no_grad():
            for x, y in val_dl:
                total += loss_fn(model(x.to(device)), y.to(device)).item() * len(x)
                n += len(x)
        val = total / max(n, 1)
        print(f"epoch {epoch} val_loss {val:.4f}")
        if val < best:
            best = val
            # Full-model checkpoint for in-house export tooling only (semgrep reviewed).
            torch.save(model.cpu(), out / "best.pt")  # nosemgrep
            model.to(device)
    (out / "training_record.json").write_text(json.dumps({"config": cfg, "best_val_loss": best}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
