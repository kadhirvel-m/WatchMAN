from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "src"))
sys.path.insert(0, str(ROOT.parent))

import vision_worker.rules  # noqa: E402,F401  (registers all rules)

REPO = ROOT.parents[2]


@pytest.fixture
def repo_root() -> Path:
    return REPO
