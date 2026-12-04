#!/usr/bin/env python3
"""Fetch the third-party model weights pinned in ml/models.yaml and verify them (size + sha256).

Which entries: every registry entry with a ``url`` (commit-pinned third-party artifacts that are used
as published, e.g. the OpenCV Zoo face models). Our own exported models are not fetched from the
internet. They reach the models volume through the release flow (ml/README.md).

For each selected entry:
1. Refuse it if its sha256 is ``TBD``, it has no ``size_bytes``, its URL is not https, or its code or
   weights licence is not on the permissive allow-list (same list as check_licences.py).
2. Serve it from the content-addressed cache ``<cache>/sha256/<digest>`` if that file verifies.
   Otherwise download it with retries and exponential backoff into a temp file, stopping early if it
   grows past ``size_bytes``. Then verify size + sha256. On a mismatch the file is deleted and the run
   fails (exit 1). A tampered or changed upstream file is never installed.
3. Install it atomically at ``<dest>/<file>``, the layout vision-worker expects under
   WM_MODELS_DIR / WM_MODELS_EXTRA_DIRS.

Modes
    --offline        no network: install from the cache (or keep a verified existing file), else fail
    --verify-only    only verify what is already at <dest> (no cache, no network)
    --mirror URL     fetch ``<URL>/<file>`` instead of the upstream URL (air-gapped / internal mirror);
                     the registry sha256 still decides
    --name NAME      limit to these registry names (repeatable)

Exit code 0 = all selected artifacts installed and verified, 1 = failure, 2 = usage error.

Examples
    python ml/scripts/fetch_models.py --dest /app/models                  # Docker build stage
    python ml/scripts/fetch_models.py --dest ~/.cache/watchman/models     # dev / integration tests
    python ml/scripts/fetch_models.py --dest /models --offline --cache /mnt/model-cache
"""

from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from check_licences import ALLOWED, BAD_LICENCE, DENIED_FAMILIES  # noqa: E402

DEFAULT_REGISTRY = HERE.parent / "models.yaml"
DEFAULT_CACHE = Path(os.environ.get("WM_MODELS_CACHE") or Path.home() / ".cache" / "watchman" / "model-blobs")
USER_AGENT = "watchman-fetch-models/1"
CHUNK = 1 << 20


class FetchError(RuntimeError):
    pass


@dataclass(frozen=True)
class Artifact:
    name: str
    version: str
    url: str
    file: str
    sha256: str
    size: int

    @property
    def key(self) -> str:
        return f"{self.name}@{self.version}"


def load_artifacts(registry: Path, names: set[str] | None = None) -> list[Artifact]:
    data: Any = yaml.safe_load(registry.read_text(encoding="utf-8"))
    out: list[Artifact] = []
    for m in data.get("models", []):
        if not m.get("url") or (names and m.get("name") not in names):
            continue
        key = f"{m.get('name')}@{m.get('version')}"
        for field in ("licence", "weights_licence"):
            lic = str(m.get(field))
            if lic not in ALLOWED or BAD_LICENCE.search(lic):
                raise FetchError(f"{key}: {field} {lic!r} is not on the permissive allow-list; refusing")
        blob = " ".join(str(m.get(k, "")) for k in ("family", "source", "file", "url", "name"))
        if DENIED_FAMILIES.search(blob):
            raise FetchError(f"{key}: references a denied model family; refusing")
        sha = str(m.get("sha256", ""))
        if len(sha) != 64 or any(c not in "0123456789abcdef" for c in sha):
            raise FetchError(f"{key}: sha256 not recorded ({sha!r}); refusing to fetch an unpinned artifact")
        size = m.get("size_bytes")
        if not isinstance(size, int) or size <= 0:
            raise FetchError(f"{key}: size_bytes missing; refusing to fetch an unpinned artifact")
        url = str(m["url"])
        if not url.startswith("https://"):
            raise FetchError(f"{key}: url must be https")
        rel = Path(str(m["file"]))
        if rel.is_absolute() or ".." in rel.parts:
            raise FetchError(f"{key}: file must be a relative path inside the models dir")
        out.append(Artifact(str(m["name"]), str(m["version"]), url, str(rel), sha, size))
    if names:
        missing = names - {a.name for a in out}
        if missing:
            raise FetchError(f"no fetchable registry entry (with url) named: {', '.join(sorted(missing))}")
    return out


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(CHUNK), b""):
            h.update(chunk)
    return h.hexdigest()


def verified(path: Path, art: Artifact) -> bool:
    return path.is_file() and path.stat().st_size == art.size and sha256_of(path) == art.sha256


def _download_once(url: str, art: Artifact, tmp: Path, timeout: float) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})  # noqa: S310 - https only
    h = hashlib.sha256()
    n = 0
    with urllib.request.urlopen(req, timeout=timeout) as r, tmp.open("wb") as f:  # noqa: S310
        while chunk := r.read(CHUNK):
            n += len(chunk)
            if n > art.size:
                raise FetchError(f"{art.key}: download exceeds pinned size {art.size} bytes; refusing")
            h.update(chunk)
            f.write(chunk)
    if n != art.size:
        raise FetchError(f"{art.key}: size mismatch (got {n}, pinned {art.size} bytes)")
    digest = h.hexdigest()
    if digest != art.sha256:
        raise FetchError(
            f"{art.key}: sha256 mismatch (got {digest}, pinned {art.sha256}); refusing tampered/changed weights"
        )


def download(art: Artifact, url: str, cache: Path, retries: int, timeout: float, backoff: float) -> Path:
    """Download into the content-addressed cache; returns the verified cache path."""
    blob = cache / "sha256" / art.sha256
    blob.parent.mkdir(parents=True, exist_ok=True)
    last: Exception | None = None
    for attempt in range(1, retries + 1):
        fd, name = tempfile.mkstemp(prefix=".partial-", dir=blob.parent)
        os.close(fd)
        tmp = Path(name)
        try:
            _download_once(url, art, tmp, timeout)
            os.replace(tmp, blob)
            return blob
        except FetchError as e:
            # size / digest mismatch: retrying the same URL cannot fix a tampered or changed file
            tmp.unlink(missing_ok=True)
            if "mismatch" in str(e) or "exceeds" in str(e):
                raise
            last = e
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            tmp.unlink(missing_ok=True)
            if isinstance(e, urllib.error.HTTPError) and e.code in (401, 403, 404, 410):
                raise FetchError(f"{art.key}: HTTP {e.code} from {url}") from e
            last = e
        if attempt < retries:
            delay = backoff * 2 ** (attempt - 1)
            print(f"  retry {attempt}/{retries - 1} for {art.key} in {delay:.0f}s ({last})", file=sys.stderr)
            time.sleep(delay)
    raise FetchError(f"{art.key}: download failed after {retries} attempts: {last}")


def install(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".install-", dir=dest.parent)
    os.close(fd)
    tmp = Path(name)
    try:
        shutil.copyfile(src, tmp)
        tmp.chmod(0o444)
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)


def fetch(
    art: Artifact,
    dest_root: Path,
    cache: Path,
    *,
    offline: bool,
    mirror: str | None,
    retries: int,
    timeout: float,
    backoff: float,
) -> str:
    dest = dest_root / art.file
    if verified(dest, art):
        return "present"
    if dest.exists():
        print(f"  {art.key}: existing {dest} does not verify; replacing", file=sys.stderr)
    blob = cache / "sha256" / art.sha256
    if verified(blob, art):
        install(blob, dest)
        return "cache"
    if blob.exists():
        blob.unlink()  # corrupt cache entry
    if offline:
        raise FetchError(f"{art.key}: not in cache {cache} and --offline set")
    url = f"{mirror.rstrip('/')}/{art.file}" if mirror else art.url
    blob = download(art, url, cache, retries, timeout, backoff)
    install(blob, dest)
    return "downloaded"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--models", type=Path, default=DEFAULT_REGISTRY, help="registry (ml/models.yaml)")
    ap.add_argument("--dest", type=Path, help="models root to install into (WM_MODELS_DIR layout)")
    ap.add_argument("--cache", type=Path, default=DEFAULT_CACHE, help="content-addressed download cache")
    ap.add_argument("--name", action="append", default=[], help="only these registry names (repeatable)")
    ap.add_argument("--offline", action="store_true", help="never touch the network")
    ap.add_argument("--verify-only", action="store_true", help="only verify files already at --dest")
    ap.add_argument("--mirror", default=os.environ.get("WM_MODELS_MIRROR") or None)
    ap.add_argument("--retries", type=int, default=4)
    ap.add_argument("--timeout", type=float, default=60.0, help="per-request socket timeout (s)")
    ap.add_argument("--backoff", type=float, default=2.0, help="first retry delay (s), doubled each time")
    ap.add_argument("--list", action="store_true", help="print the selected artifacts and exit")
    args = ap.parse_args(argv)
    if not args.models.is_file():
        print(f"registry not found: {args.models}", file=sys.stderr)
        return 2
    if args.mirror and not args.mirror.startswith("https://"):
        print("--mirror must be an https URL", file=sys.stderr)
        return 2
    try:
        arts = load_artifacts(args.models, set(args.name) or None)
    except FetchError as e:
        print(f"FETCH REFUSED: {e}", file=sys.stderr)
        return 1
    if args.list:
        for a in arts:
            print(f"{a.key}\t{a.size}\t{a.sha256}\t{a.file}\t{a.url}")
        return 0
    if args.dest is None:
        print("--dest is required", file=sys.stderr)
        return 2
    failed = 0
    for a in arts:
        try:
            if args.verify_only:
                ok = verified(args.dest / a.file, a)
                print(f"{'OK  ' if ok else 'FAIL'} {a.key} {args.dest / a.file}")
                failed += not ok
                continue
            how = fetch(
                a,
                args.dest,
                args.cache,
                offline=args.offline,
                mirror=args.mirror,
                retries=max(1, args.retries),
                timeout=args.timeout,
                backoff=args.backoff,
            )
            print(f"OK   {a.key} sha256={a.sha256[:16]}... size={a.size} ({how}) -> {args.dest / a.file}")
        except FetchError as e:
            failed += 1
            print(f"FAIL {e}", file=sys.stderr)
    print("fetch models:", "FAILED" if failed else "OK", f"({len(arts) - failed}/{len(arts)})")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
