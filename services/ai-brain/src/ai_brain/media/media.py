"""WhatsApp media download (voice notes), Supabase Storage upload (TTS replies), audio duration."""

from __future__ import annotations

import struct
from typing import Protocol
from urllib.parse import quote

import httpx

from ai_brain.observability import get_logger

log = get_logger(__name__)


class MediaTooLarge(Exception):
    pass


class MediaUnavailable(Exception):
    pass


class MediaFetcher(Protocol):
    async def fetch(self, tenant_id: str, media_id: str, max_bytes: int) -> tuple[bytes, str]: ...


class Storage(Protocol):
    async def upload(self, bucket: str, key: str, data: bytes, mime: str) -> str: ...

    async def download(self, bucket: str, key: str, max_bytes: int) -> tuple[bytes, str]: ...


class HttpMediaFetcher:
    """Downloads media through the gateway (which holds the WhatsApp token), streaming with a byte cap."""

    def __init__(self, url_template: str, token: str | None, client: httpx.AsyncClient | None = None) -> None:
        if "{media_id}" not in url_template:
            raise ValueError("media URL template must contain {media_id}")
        self._tpl = url_template
        self._token = token
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=5.0), follow_redirects=False
        )

    async def fetch(self, tenant_id: str, media_id: str, max_bytes: int) -> tuple[bytes, str]:
        if not media_id.replace("-", "").replace("_", "").isalnum() or len(media_id) > 256:
            raise MediaUnavailable("invalid media id")
        url = self._tpl.format(media_id=media_id, tenant_id=tenant_id)
        headers = {"X-WM-Tenant-Id": tenant_id}
        if self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        try:
            async with self._client.stream("GET", url, headers=headers) as resp:
                if resp.status_code != 200:
                    raise MediaUnavailable(f"http {resp.status_code}")
                declared = int(resp.headers.get("content-length") or 0)
                if declared > max_bytes:
                    raise MediaTooLarge(str(declared))
                buf = bytearray()
                async for chunk in resp.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > max_bytes:
                        raise MediaTooLarge(str(len(buf)))
                return bytes(buf), resp.headers.get("content-type", "application/octet-stream").split(";")[0]
        except httpx.HTTPError as exc:
            raise MediaUnavailable(type(exc).__name__) from exc

    async def aclose(self) -> None:
        await self._client.aclose()


class SupabaseStorage:
    def __init__(self, base_url: str, service_key: str, client: httpx.AsyncClient | None = None) -> None:
        self._base = base_url.rstrip("/")
        self._key = service_key
        self._client = client or httpx.AsyncClient(timeout=20.0, follow_redirects=False)

    async def upload(self, bucket: str, key: str, data: bytes, mime: str) -> str:
        resp = await self._client.post(
            f"{self._base}/storage/v1/object/{bucket}/{key}",
            content=data,
            headers={
                "Authorization": f"Bearer {self._key}",
                "apikey": self._key,
                "Content-Type": mime,
                "x-upsert": "false",
            },
        )
        if resp.status_code >= 300:
            raise MediaUnavailable(f"storage upload http {resp.status_code}")
        return key

    async def download(self, bucket: str, key: str, max_bytes: int) -> tuple[bytes, str]:
        """Streams a private object (service role) with a byte cap."""
        url = f"{self._base}/storage/v1/object/authenticated/{bucket}/{quote(key, safe='/')}"
        headers = {"Authorization": f"Bearer {self._key}", "apikey": self._key}
        try:
            async with self._client.stream("GET", url, headers=headers) as resp:
                if resp.status_code != 200:
                    raise MediaUnavailable(f"storage download http {resp.status_code}")
                declared = int(resp.headers.get("content-length") or 0)
                if declared > max_bytes:
                    raise MediaTooLarge(str(declared))
                buf = bytearray()
                async for chunk in resp.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > max_bytes:
                        raise MediaTooLarge(str(len(buf)))
                mime = resp.headers.get("content-type", "application/octet-stream").split(";")[0].strip()
                return bytes(buf), mime
        except httpx.HTTPError as exc:
            raise MediaUnavailable(type(exc).__name__) from exc

    async def aclose(self) -> None:
        await self._client.aclose()


class MemoryStorage:
    def __init__(self) -> None:
        self.objects: dict[str, tuple[bytes, str]] = {}

    async def upload(self, bucket: str, key: str, data: bytes, mime: str) -> str:
        self.objects[f"{bucket}/{key}"] = (data, mime)
        return key

    async def download(self, bucket: str, key: str, max_bytes: int) -> tuple[bytes, str]:
        obj = self.objects.get(f"{bucket}/{key}")
        if obj is None:
            raise MediaUnavailable("not found")
        if len(obj[0]) > max_bytes:
            raise MediaTooLarge(str(len(obj[0])))
        return obj


class MemoryMediaFetcher:
    def __init__(self) -> None:
        self.media: dict[str, tuple[bytes, str]] = {}

    async def fetch(self, tenant_id: str, media_id: str, max_bytes: int) -> tuple[bytes, str]:
        if media_id not in self.media:
            raise MediaUnavailable("not found")
        data, mime = self.media[media_id]
        if len(data) > max_bytes:
            raise MediaTooLarge(str(len(data)))
        return data, mime


def ogg_duration_s(data: bytes) -> float | None:
    """Duration of an Ogg (Opus/Vorbis) file from the last page's granule position."""
    if not data.startswith(b"OggS"):
        return None
    idx = data.rfind(b"OggS")
    if idx < 0 or idx + 14 > len(data):
        return None
    granule = struct.unpack_from("<q", data, idx + 6)[0]
    if granule <= 0:
        return None
    rate = 48000.0
    if b"OpusHead" in data[:200]:
        head = data.find(b"OpusHead")
        pre_skip = int(struct.unpack_from("<H", data, head + 10)[0]) if head + 12 <= len(data) else 0
        return max(0.0, (int(granule) - pre_skip) / rate)
    if b"\x01vorbis" in data[:200]:
        v = data.find(b"\x01vorbis")
        rate = float(struct.unpack_from("<I", data, v + 12)[0] or 48000)
    return float(granule) / rate


def estimate_duration_s(data: bytes, mime: str, declared: float | None) -> float:
    if declared is not None and declared > 0:
        return declared
    d = ogg_duration_s(data)
    if d is not None:
        return d
    # Conservative fallback: assume 16 kbit/s voice codec.
    return len(data) / 2000.0
