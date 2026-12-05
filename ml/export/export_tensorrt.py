#!/usr/bin/env python3
"""Build a TensorRT engine from a registry ONNX model (optional; ONNX Runtime's TensorRT EP can also
build + cache engines at first load under WM_TRT_CACHE_DIR).

Engines are GPU-architecture and TensorRT-version specific: build them on the target node image
(nvcr.io/nvidia/tensorrt, same major version as the runtime), never commit them.

  python ml/export/export_tensorrt.py --name detector-jewellery --version 1.0.0 --models /models \
      --min-batch 1 --opt-batch 8 --max-batch 16 --fp16
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name", required=True)
    ap.add_argument("--version", required=True)
    ap.add_argument("--models", type=Path, required=True)
    ap.add_argument("--min-batch", type=int, default=1)
    ap.add_argument("--opt-batch", type=int, default=8)
    ap.add_argument("--max-batch", type=int, default=16)
    ap.add_argument("--fp16", action="store_true")
    ap.add_argument("--workspace-mb", type=int, default=4096)
    args = ap.parse_args()

    reg = yaml.safe_load((ROOT / "models.yaml").read_text(encoding="utf-8"))
    spec = next(
        (m for m in reg["models"] if m["name"] == args.name and str(m["version"]) == args.version), None
    )
    if spec is None:
        print(f"{args.name}@{args.version} not in registry", file=sys.stderr)
        return 2
    onnx_path = (args.models / spec["file"]).resolve()
    digest = hashlib.sha256(onnx_path.read_bytes()).hexdigest()
    if digest != spec["sha256"]:
        print(f"sha256 mismatch for {onnx_path}; refusing to build", file=sys.stderr)
        return 1
    trtexec = shutil.which("trtexec")
    if trtexec is None:
        print("trtexec not found (run inside the TensorRT container)", file=sys.stderr)
        return 2
    h, w = spec["input_size"]
    inp = "images"
    shapes = {
        "minShapes": f"{inp}:{args.min_batch}x3x{h}x{w}",
        "optShapes": f"{inp}:{args.opt_batch}x3x{h}x{w}",
        "maxShapes": f"{inp}:{args.max_batch}x3x{h}x{w}",
    }
    engine = onnx_path.with_suffix(".plan")
    cmd = [
        trtexec,
        f"--onnx={onnx_path}",
        f"--saveEngine={engine}",
        f"--memPoolSize=workspace:{args.workspace_mb}",
    ]
    cmd += [f"--{k}={v}" for k, v in shapes.items()]
    if args.fp16:
        cmd.append("--fp16")
    # Fixed argv, no shell (ruff S603 and semgrep reviewed).
    subprocess.run(cmd, check=True)  # noqa: S603 # nosemgrep
    print(f"engine: {engine} sha256={hashlib.sha256(engine.read_bytes()).hexdigest()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
