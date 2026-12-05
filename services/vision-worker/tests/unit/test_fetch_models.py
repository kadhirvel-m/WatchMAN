"""ml/scripts/fetch_models.py: pinned download, sha256/size refusal, retries, cache and offline mode."""

from __future__ import annotations

import hashlib
import importlib.util
import io
import sys
import urllib.error
from pathlib import Path
from typing import Any

import pytest
import yaml

SCRIPT = Path(__file__).resolve().parents[4] / "ml" / "scripts" / "fetch_models.py"
REPO_REGISTRY = SCRIPT.parents[1] / "models.yaml"
PAYLOAD = b"onnx-weights-" * 1000


@pytest.fixture(scope="module")
def fm() -> Any:
    spec = importlib.util.spec_from_file_location("wm_fetch_models", SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["wm_fetch_models"] = mod
    spec.loader.exec_module(mod)
    return mod


def registry(tmp_path: Path, **over: Any) -> Path:
    entry = {
        "name": "face-yunet",
        "task": "face_detection",
        "family": "yunet",
        "version": "1.0.0",
        "licence": "MIT",
        "weights_licence": "MIT",
        "url": "https://media.example.test/yunet.onnx",
        "file": "face-yunet/1.0.0/yunet.onnx",
        "sha256": hashlib.sha256(PAYLOAD).hexdigest(),
        "size_bytes": len(PAYLOAD),
        "input_size": [320, 320],
    }
    entry.update(over)
    unpinned = {**entry, "name": "own-model", "url": None, "sha256": "TBD"}  # never fetched
    p = tmp_path / "models.yaml"
    p.write_text(yaml.safe_dump({"schema_version": 1, "models": [entry, unpinned]}))
    return p


class FakeNet:
    def __init__(self, body: bytes = PAYLOAD, fail_first: int = 0, status: int | None = None) -> None:
        self.body, self.fail_first, self.status = body, fail_first, status
        self.urls: list[str] = []

    def __call__(self, req: Any, timeout: float = 0) -> Any:
        self.urls.append(req.full_url)
        if self.status:
            raise urllib.error.HTTPError(req.full_url, self.status, "nope", {}, None)  # type: ignore[arg-type]
        if len(self.urls) <= self.fail_first:
            raise urllib.error.URLError("connection reset")
        return io.BytesIO(self.body)


def run(fm: Any, monkeypatch: Any, net: FakeNet, *args: str) -> int:
    monkeypatch.setattr(fm.urllib.request, "urlopen", net)
    monkeypatch.setattr(fm.time, "sleep", lambda _s: None)
    return int(fm.main(list(args)))


def test_repo_registry_lists_exactly_the_pinned_face_models(fm):
    arts = fm.load_artifacts(REPO_REGISTRY)
    assert {a.key for a in arts} == {"face-yunet@2023.3.0", "face-sface@2021.12.0"}
    assert all(a.url.startswith("https://media.githubusercontent.com/") and len(a.sha256) == 64 for a in arts)


def test_download_verify_install_and_cache_reuse(fm, monkeypatch, tmp_path):
    reg, dest, cache = registry(tmp_path), tmp_path / "models", tmp_path / "cache"
    net = FakeNet(fail_first=2)  # transient errors are retried
    assert run(fm, monkeypatch, net, "--models", str(reg), "--dest", str(dest), "--cache", str(cache)) == 0
    out = dest / "face-yunet/1.0.0/yunet.onnx"
    assert out.read_bytes() == PAYLOAD and len(net.urls) == 3
    assert (cache / "sha256" / hashlib.sha256(PAYLOAD).hexdigest()).is_file()
    assert not list(cache.glob("sha256/.partial-*"))
    # present + verified: no network at all
    net2 = FakeNet(status=500)
    assert run(fm, monkeypatch, net2, "--models", str(reg), "--dest", str(dest), "--cache", str(cache)) == 0
    assert net2.urls == []
    # offline into a fresh dest: served from the cache
    dest2 = tmp_path / "models2"
    assert (
        run(
            fm,
            monkeypatch,
            net2,
            "--models",
            str(reg),
            "--dest",
            str(dest2),
            "--cache",
            str(cache),
            "--offline",
        )
        == 0
    )
    assert (dest2 / "face-yunet/1.0.0/yunet.onnx").read_bytes() == PAYLOAD and net2.urls == []
    assert run(fm, monkeypatch, net2, "--models", str(reg), "--dest", str(dest2), "--verify-only") == 0


def test_tampered_or_resized_download_is_refused_without_retry(fm, monkeypatch, tmp_path):
    reg, dest, cache = registry(tmp_path), tmp_path / "models", tmp_path / "cache"
    tampered = bytearray(PAYLOAD)
    tampered[10] ^= 1
    net = FakeNet(body=bytes(tampered))
    assert run(fm, monkeypatch, net, "--models", str(reg), "--dest", str(dest), "--cache", str(cache)) == 1
    assert len(net.urls) == 1 and not (dest / "face-yunet/1.0.0/yunet.onnx").exists()
    assert not list((cache / "sha256").iterdir())  # nothing partial or wrong left in the cache
    bigger = FakeNet(body=PAYLOAD + b"x")
    assert run(fm, monkeypatch, bigger, "--models", str(reg), "--dest", str(dest), "--cache", str(cache)) == 1
    short = FakeNet(body=PAYLOAD[:-1])
    assert run(fm, monkeypatch, short, "--models", str(reg), "--dest", str(dest), "--cache", str(cache)) == 1


def test_existing_tampered_install_is_replaced_and_verify_only_flags_it(fm, monkeypatch, tmp_path):
    reg, dest, cache = registry(tmp_path), tmp_path / "models", tmp_path / "cache"
    out = dest / "face-yunet/1.0.0/yunet.onnx"
    out.parent.mkdir(parents=True)
    out.write_bytes(b"evil")
    assert run(fm, monkeypatch, FakeNet(), "--models", str(reg), "--dest", str(dest), "--verify-only") == 1
    assert (
        run(fm, monkeypatch, FakeNet(), "--models", str(reg), "--dest", str(dest), "--cache", str(cache)) == 0
    )
    assert out.read_bytes() == PAYLOAD


def test_offline_without_cache_fails_and_permanent_http_errors_are_not_retried(fm, monkeypatch, tmp_path):
    reg, dest, cache = registry(tmp_path), tmp_path / "models", tmp_path / "cache"
    assert (
        run(
            fm,
            monkeypatch,
            FakeNet(),
            "--models",
            str(reg),
            "--dest",
            str(dest),
            "--cache",
            str(cache),
            "--offline",
        )
        == 1
    )
    net = FakeNet(status=404)
    assert run(fm, monkeypatch, net, "--models", str(reg), "--dest", str(dest), "--cache", str(cache)) == 1
    assert len(net.urls) == 1
    flaky = FakeNet(fail_first=99)
    args = ["--models", str(reg), "--dest", str(dest), "--cache", str(cache), "--retries", "3"]
    assert run(fm, monkeypatch, flaky, *args) == 1 and len(flaky.urls) == 3


def test_mirror_replaces_upstream_but_hash_still_decides(fm, monkeypatch, tmp_path):
    reg, dest, cache = registry(tmp_path), tmp_path / "models", tmp_path / "cache"
    net = FakeNet()
    args = [
        "--models",
        str(reg),
        "--dest",
        str(dest),
        "--cache",
        str(cache),
        "--mirror",
        "https://mirror.internal/m/",
    ]
    assert run(fm, monkeypatch, net, *args) == 0
    assert net.urls == ["https://mirror.internal/m/face-yunet/1.0.0/yunet.onnx"]
    assert (
        run(fm, monkeypatch, net, "--models", str(reg), "--dest", str(dest), "--mirror", "http://insecure")
        == 2
    )


@pytest.mark.parametrize(
    ("over", "why"),
    [
        ({"sha256": "TBD"}, "sha256 not recorded"),
        ({"size_bytes": None}, "size_bytes missing"),
        ({"url": "http://insecure.example/x.onnx"}, "https"),
        ({"weights_licence": "CC-BY-NC-4.0"}, "permissive"),
        ({"weights_licence": "AGPL-3.0"}, "permissive"),
        ({"source": "insightface buffalo_l"}, "denied model family"),
        ({"file": "../../etc/passwd"}, "relative path"),
    ],
)
def test_unpinned_or_non_permissive_entries_are_refused(fm, tmp_path, over, why):
    with pytest.raises(fm.FetchError, match=why):
        fm.load_artifacts(registry(tmp_path, **over))
