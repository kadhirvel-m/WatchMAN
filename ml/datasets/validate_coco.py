#!/usr/bin/env python3
"""Validate a CVAT "COCO 1.0" export against ml/datasets/spec.yaml.

Checks: category ids/names match the spec, boxes inside the image and >= min size, attribute names
known, plate text is a valid Indian plate (via vision-worker's parser), no duplicate image ids, and
that no (site, date) group appears in more than one split (leakage).

  python ml/datasets/validate_coco.py --spec ml/datasets/spec.yaml export/train.json export/val.json
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services" / "vision-worker" / "src"))

from vision_worker.plates import parse_plate  # noqa: E402


def group_of(file_name: str) -> str:
    # convention: <site_id>/<camera_id>/<YYYY-MM-DD>/<frame>.jpg
    parts = Path(file_name).parts
    return f"{parts[0]}/{parts[2]}" if len(parts) >= 3 else file_name


def validate(spec: dict, files: list[Path]) -> list[str]:
    errs: list[str] = []
    cats = {int(k): v for k, v in spec["categories"].items()}
    min_px = spec["limits"]["min_box_px"]
    groups: dict[str, set[str]] = defaultdict(set)
    for f in files:
        d = json.loads(f.read_text(encoding="utf-8"))
        images = {im["id"]: im for im in d["images"]}
        if len(images) != len(d["images"]):
            errs.append(f"{f.name}: duplicate image ids")
        for c in d["categories"]:
            if cats.get(c["id"]) != c["name"]:
                errs.append(f"{f.name}: category {c['id']}={c['name']!r} does not match spec")
        for im in d["images"]:
            groups[group_of(im["file_name"])].add(f.stem)
        for a in d["annotations"]:
            im = images.get(a["image_id"])
            if im is None:
                errs.append(f"{f.name}: annotation {a['id']} references missing image")
                continue
            x, y, w, h = a["bbox"]
            if w < min_px or h < min_px:
                errs.append(f"{f.name}: annotation {a['id']} smaller than {min_px}px")
            if x < -1 or y < -1 or x + w > im["width"] + 1 or y + h > im["height"] + 1:
                errs.append(f"{f.name}: annotation {a['id']} outside image")
            name = cats.get(a["category_id"], "?")  # spec names are authoritative
            allowed = set(spec["attributes"].get(name, []))
            for k in a.get("attributes") or {}:
                if k not in allowed:
                    errs.append(f"{f.name}: annotation {a['id']} unknown attribute {k!r} for {name}")
            text = (a.get("attributes") or {}).get("text")
            if name == "license_plate" and text and parse_plate(text, max_corrections=0) is None:
                errs.append(f"{f.name}: annotation {a['id']} invalid plate text {text!r}")
    for g, splits in groups.items():
        if len(splits) > 1:
            errs.append(f"leakage: group {g} appears in splits {sorted(splits)}")
    return errs


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--spec", type=Path, default=Path(__file__).with_name("spec.yaml"))
    ap.add_argument("files", nargs="+", type=Path)
    args = ap.parse_args()
    errs = validate(yaml.safe_load(args.spec.read_text(encoding="utf-8")), args.files)
    for e in errs[:200]:
        print("ERROR:", e)
    print("dataset:", "INVALID" if errs else "OK", f"({len(errs)} issues)")
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(main())
