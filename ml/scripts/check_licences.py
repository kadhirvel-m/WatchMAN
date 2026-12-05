#!/usr/bin/env python3
"""Licence gate (blueprint ADR 6): fail on AGPL / GPL / non-commercial code or weights.

Checks
1. ml/models.yaml: every entry's ``licence`` and ``weights_licence`` must be on the permissive
   allow-list, and no entry may reference a denied model family (Ultralytics YOLOv5/8/11, YOLO-NAS,
   InsightFace weights, ...).
2. Installed Python distributions (the vision-worker environment): licence metadata / trove
   classifiers must not be AGPL, GPL (LGPL is allowed: dynamic linking) or non-commercial.

Exit code 0 = pass, 1 = violation(s), 2 = usage error. Run in CI:
    python ml/scripts/check_licences.py --models ml/models.yaml --python-env
"""

from __future__ import annotations

import argparse
import re
import sys
from importlib import metadata
from pathlib import Path

import yaml

ALLOWED = {
    "Apache-2.0", "MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Zlib", "CC0-1.0", "CC-BY-4.0",
    "Proprietary-WatchMAN",
}  # fmt: skip
DENIED_FAMILIES = re.compile(
    r"ultralytics|yolov5|yolov8|yolo11|yolov11|yolo-?nas|insightface|arcface-insight", re.I
)
BAD_LICENCE = re.compile(
    r"\bAGPL|Affero|(?<!L)GPL|GNU General Public|Non-?Commercial|\bNC\b|CC-BY-NC|research[- ]only|SSPL|BUSL",
    re.I,
)
# Distributions whose metadata is ambiguous but whose licence was reviewed manually.
REVIEWED_OK = {
    "pyyaml": "MIT",
    "certifi": "MPL-2.0 (file-level copyleft, data only; allowed)",
    "typing-extensions": "PSF-2.0",
}


def check_models(path: Path) -> list[str]:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    errs = []
    for m in data.get("models", []):
        key = f"{m.get('name')}@{m.get('version')}"
        for field in ("licence", "weights_licence"):
            lic = m.get(field)
            if lic is None and field == "weights_licence":
                continue
            if lic not in ALLOWED:
                errs.append(f"model {key}: {field} {lic!r} not on permissive allow-list")
            elif BAD_LICENCE.search(str(lic)):
                errs.append(f"model {key}: {field} {lic!r} is copyleft / non-commercial")
        if m.get("url"):
            # third-party artifact used as published: must be pinned so fetch_models.py can verify it
            if not re.fullmatch(r"[0-9a-f]{64}", str(m.get("sha256", ""))):
                errs.append(f"model {key}: has a url but no pinned sha256")
            if not isinstance(m.get("size_bytes"), int):
                errs.append(f"model {key}: has a url but no size_bytes")
            if not str(m["url"]).startswith("https://"):
                errs.append(f"model {key}: url must be https")
        blob = " ".join(str(m.get(k, "")) for k in ("family", "source", "file", "notes", "name", "url"))
        denied = DENIED_FAMILIES.search(blob)
        if denied:
            errs.append(f"model {key}: references a denied model family ({denied.group()})")
    return errs


def dist_licence(d: metadata.Distribution) -> str:
    md = d.metadata
    parts = [md.get("License-Expression") or "", md.get("License") or ""]
    parts += [c for c in (md.get_all("Classifier") or []) if c.startswith("License ::")]
    return " | ".join(p for p in parts if p)[:500]


def _norm(n: str) -> str:
    return re.sub(r"[-_.]+", "-", n).lower()


def dependency_closure(roots: list[str]) -> set[str]:
    """Installed distributions reachable from ``roots`` (runtime requirements, no extras)."""
    seen: set[str] = set()
    stack = [_norm(r) for r in roots]
    while stack:
        n = stack.pop()
        if n in seen:
            continue
        try:
            d = metadata.distribution(n)
        except metadata.PackageNotFoundError:
            continue
        seen.add(n)
        for req in d.requires or []:
            if "extra ==" in req:
                continue
            m = re.match(r"\s*([A-Za-z0-9_.\-]+)", req)
            if m:
                stack.append(_norm(m.group(1)))
    return seen


def pyproject_roots(path: Path) -> list[str]:
    import tomllib

    deps = tomllib.loads(path.read_text(encoding="utf-8"))["project"]["dependencies"]
    return [re.match(r"\s*([A-Za-z0-9_.\-]+)", d).group(1) for d in deps]  # type: ignore[union-attr]


def check_python_env(only: set[str] | None = None) -> list[str]:
    errs = []
    for d in metadata.distributions():
        name = _norm(d.metadata.get("Name") or "")
        if not name or name in REVIEWED_OK or (only is not None and name not in only):
            continue
        lic = dist_licence(d)
        if BAD_LICENCE.search(lic) and not re.search(r"LGPL|Lesser General", lic, re.I):
            errs.append(f"python dist {name}: {lic}")
    return errs


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--models", type=Path, default=Path(__file__).resolve().parents[1] / "models.yaml")
    ap.add_argument("--python-env", action="store_true", help="also scan installed Python distributions")
    ap.add_argument(
        "--pyproject",
        type=Path,
        help="limit the Python scan to the runtime dependency closure of this pyproject.toml",
    )
    args = ap.parse_args(argv)
    if not args.models.is_file():
        print(f"models file not found: {args.models}", file=sys.stderr)
        return 2
    errs = check_models(args.models)
    if args.python_env:
        only = dependency_closure(pyproject_roots(args.pyproject)) if args.pyproject else None
        errs += check_python_env(only)
    for e in errs:
        print(f"LICENCE VIOLATION: {e}")
    print("licence check:", "FAILED" if errs else "OK")
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(main())
