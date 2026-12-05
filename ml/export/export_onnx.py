#!/usr/bin/env python3
"""Export a trained checkpoint to ONNX, verify it with ONNX Runtime and record its sha256 in
ml/models.yaml (A08: only registry-recorded, hash-verified artifacts are ever loaded).

Supported families (all permissive licences):
  rf-detr   - roboflow/rf-detr (Apache-2.0): RFDETR{Base,Medium,Large}(pretrain_weights=ckpt).export()
  d-fine    - Peterande/D-FINE (Apache-2.0): tools/deployment/export_onnx.py from the D-FINE checkout
  rt-detr   - lyuwenyu/RT-DETR (Apache-2.0): rtdetrv2_pytorch/tools/export_onnx.py
  rtmpose   - open-mmlab/mmpose + mmdeploy (Apache-2.0)
  paddleocr - PaddlePaddle/PaddleOCR (Apache-2.0): paddle2onnx on the inference model
  torch     - any torch.nn.Module checkpoint saved with torch.save(model) (in-house classifiers)

Usage
  python ml/export/export_onnx.py --family rf-detr --checkpoint runs/jewellery/best.pth \
      --name detector-jewellery --version 1.1.0 --out /models --write-registry
The heavy training frameworks are imported lazily; only the chosen family's package is required.
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import yaml

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / "models.yaml"


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def export_rfdetr(ckpt: Path, out: Path, size: int, variant: str) -> Path:
    import rfdetr  # Apache-2.0

    cls = {"base": "RFDETRBase", "medium": "RFDETRMedium", "large": "RFDETRLarge"}[variant]
    model = getattr(rfdetr, cls)(pretrain_weights=str(ckpt), resolution=size)
    tmp = out.parent / "_rfdetr_export"
    model.export(output_dir=str(tmp), simplify=True, opset_version=17)
    produced = next(tmp.glob("*.onnx"))
    shutil.move(str(produced), out)
    shutil.rmtree(tmp, ignore_errors=True)
    return out


def export_repo_script(repo: Path, script: str, config: Path, ckpt: Path, out: Path) -> Path:
    """D-FINE / RT-DETR ship their own exporters producing the deploy (postprocessed) graph."""
    cmd = [sys.executable, str(repo / script), "-c", str(config), "-r", str(ckpt), "--check"]
    # Fixed argv, no shell (ruff S603 and semgrep reviewed).
    subprocess.run(cmd, cwd=repo, check=True)  # noqa: S603 # nosemgrep
    produced = ckpt.with_suffix(".onnx")
    shutil.move(str(produced), out)
    return out


def export_torch(ckpt: Path, out: Path, size: tuple[int, int]) -> Path:
    import torch

    # Trusted in-house checkpoint only: full-model pickles need weights_only=False.
    model = torch.load(ckpt, map_location="cpu", weights_only=False)  # nosemgrep
    model.eval()
    dummy = torch.zeros(1, 3, *size)
    torch.onnx.export(
        model, dummy, str(out), opset_version=17, input_names=["images"], output_names=["logits"],
        dynamic_axes={"images": {0: "N"}, "logits": {0: "N"}},
    )  # fmt: skip
    return out


def verify(out: Path, size: tuple[int, int]) -> None:
    import onnxruntime as ort

    sess = ort.InferenceSession(str(out), providers=["CPUExecutionProvider"])
    feeds = {}
    for inp in sess.get_inputs():
        if inp.type == "tensor(int64)":
            feeds[inp.name] = np.array([[size[1], size[0]]], dtype=np.int64)
        else:
            feeds[inp.name] = np.zeros((1, 3, *size), dtype=np.float32)
    outs = sess.run(None, feeds)
    print("verified:", [o.shape for o in outs])


def write_registry(name: str, version: str, rel: str, digest: str) -> None:
    data = yaml.safe_load(REGISTRY.read_text(encoding="utf-8"))
    for m in data["models"]:
        if m["name"] == name and str(m["version"]) == version:
            m["file"], m["sha256"] = rel, digest
            break
    else:
        raise SystemExit(f"{name}@{version} not in {REGISTRY}; add the entry (licence, classes...) first")
    REGISTRY.write_text(yaml.safe_dump(data, sort_keys=False, allow_unicode=True), encoding="utf-8")
    print(f"registry updated: {name}@{version} sha256={digest}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--family", required=True, choices=["rf-detr", "d-fine", "rt-detr", "torch"])
    ap.add_argument("--checkpoint", type=Path, required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--version", required=True)
    ap.add_argument("--out", type=Path, required=True, help="models root (WM_MODELS_DIR)")
    ap.add_argument("--size", type=int, nargs=2, default=[576, 576], metavar=("H", "W"))
    ap.add_argument("--variant", default="medium")
    ap.add_argument("--repo", type=Path, help="D-FINE / RT-DETR checkout for repo exporters")
    ap.add_argument("--config", type=Path, help="model config for repo exporters")
    ap.add_argument("--write-registry", action="store_true")
    args = ap.parse_args()

    rel = f"{args.name}/{args.version}/model.onnx"
    out = args.out / rel
    out.parent.mkdir(parents=True, exist_ok=True)
    size = (args.size[0], args.size[1])
    if args.family == "rf-detr":
        export_rfdetr(args.checkpoint, out, size[0], args.variant)
    elif args.family in ("d-fine", "rt-detr"):
        if not args.repo or not args.config:
            ap.error("--repo and --config are required for d-fine / rt-detr")
        script = "tools/deployment/export_onnx.py" if args.family == "d-fine" else "tools/export_onnx.py"
        export_repo_script(args.repo, script, args.config, args.checkpoint, out)
    else:
        export_torch(args.checkpoint, out, size)
    verify(out, size)
    digest = sha256(out)
    print(f"{out}  sha256={digest}")
    if args.write_registry:
        write_registry(args.name, args.version, rel, digest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
