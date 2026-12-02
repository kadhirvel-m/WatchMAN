"""MJPEG intake from stream-gateway (contracts §2):
``GET /v1/cameras/{camera_id}/mjpeg?fps=&width=`` -> ``multipart/x-mixed-replace`` with
``X-WM-Frame-Ts`` per part. Reconnects with capped exponential backoff + jitter; detects stalls.
"""

from __future__ import annotations

import asyncio
import random
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime

import httpx
import structlog

from vision_worker import metrics as m

log = structlog.get_logger(__name__)

_BOUNDARY_RE = re.compile(r'boundary="?([^";,]+)"?', re.I)


@dataclass(frozen=True, slots=True)
class JpegFrame:
    jpeg: bytes
    ts: datetime  # gateway receive time (V07: gateway clock is truth)
    received_mono: float


class StreamError(RuntimeError):
    pass


def parse_frame_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    v = value.strip()
    try:
        if re.fullmatch(r"\d{10,16}(\.\d+)?", v):
            f = float(v)
            if f > 1e14:  # microseconds
                f /= 1e6
            elif f > 1e11:  # milliseconds
                f /= 1e3
            return datetime.fromtimestamp(f, UTC)
        dt = datetime.fromisoformat(v.replace("Z", "+00:00"))
        return dt.astimezone(UTC) if dt.tzinfo else dt.replace(tzinfo=UTC)
    except (ValueError, OverflowError, OSError):
        return None


class MultipartParser:
    """Incremental ``multipart/x-mixed-replace`` parser (tolerant of missing Content-Length)."""

    def __init__(self, boundary: str, max_part_bytes: int) -> None:
        self._delim = b"--" + boundary.encode()
        self._buf = bytearray()
        self._max = max_part_bytes

    def feed(self, chunk: bytes) -> list[tuple[dict[str, str], bytes]]:
        self._buf.extend(chunk)
        out: list[tuple[dict[str, str], bytes]] = []
        while True:
            start = self._buf.find(self._delim)
            if start < 0:
                if len(self._buf) > self._max + 4096:
                    raise StreamError("no boundary within max part size")
                return out
            hdr_end = self._buf.find(b"\r\n\r\n", start)
            if hdr_end < 0:
                if len(self._buf) - start > 16384:
                    raise StreamError("part headers too large")
                return out
            header_block = bytes(self._buf[start + len(self._delim) : hdr_end]).decode("latin-1")
            headers: dict[str, str] = {}
            for line in header_block.split("\r\n"):
                k, sep, v = line.partition(":")
                if sep:
                    headers[k.strip().lower()] = v.strip()
            body_start = hdr_end + 4
            clen = headers.get("content-length")
            if clen is not None and clen.isdigit():
                n = int(clen)
                if n > self._max:
                    raise StreamError(f"frame too large ({n} bytes)")
                if len(self._buf) < body_start + n:
                    return out
                body = bytes(self._buf[body_start : body_start + n])
                del self._buf[: body_start + n]
            else:
                nxt = self._buf.find(self._delim, body_start)
                if nxt < 0:
                    if len(self._buf) - body_start > self._max:
                        raise StreamError("frame too large (no content-length)")
                    return out
                body = bytes(self._buf[body_start:nxt]).rstrip(b"\r\n")
                del self._buf[:nxt]
            out.append((headers, body))


class Backoff:
    def __init__(self, initial: float, maximum: float, jitter: float = 0.2) -> None:
        self.initial = initial
        self.maximum = maximum
        self.jitter = jitter
        self.attempt = 0

    def next(self) -> float:
        d = float(min(self.maximum, self.initial * (2.0 ** min(self.attempt, 30))))
        self.attempt += 1
        return d * (1.0 + random.uniform(-self.jitter, self.jitter))

    def reset(self) -> None:
        self.attempt = 0


class MjpegSource:
    def __init__(
        self,
        client: httpx.AsyncClient,
        base_url: str,
        camera_id: str,
        fps: float,
        width: int,
        read_timeout_s: float = 10.0,
        connect_timeout_s: float = 5.0,
        backoff_initial_s: float = 1.0,
        backoff_max_s: float = 60.0,
        max_frame_bytes: int = 8 * 1024 * 1024,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.client = client
        self.headers = dict(headers or {})
        self.camera_id = camera_id
        self.url = f"{base_url.rstrip('/')}/v1/cameras/{camera_id}/mjpeg"
        self.fps = max(1, min(15, round(fps)))
        self.width = width
        self.read_timeout_s = read_timeout_s
        self.connect_timeout_s = connect_timeout_s
        self.backoff = Backoff(backoff_initial_s, backoff_max_s)
        self.max_frame_bytes = max_frame_bytes
        self.connected = False

    async def frames(self) -> AsyncIterator[JpegFrame]:
        """Yields frames forever, reconnecting on any failure. Cancel the consumer task to stop."""
        loop = asyncio.get_running_loop()
        while True:
            reason = "eof"
            try:
                async for fr in self._stream_once(loop):
                    self.backoff.reset()
                    yield fr
            except StreamError as e:
                reason = "protocol"
                log.warning("mjpeg_protocol_error", camera_id=self.camera_id, error=str(e))
            except httpx.HTTPStatusError as e:
                reason = f"http_{e.response.status_code}"
                log.warning("mjpeg_http_error", camera_id=self.camera_id, status=e.response.status_code)
                if e.response.status_code in (401, 403, 404):
                    self.backoff.attempt = max(self.backoff.attempt, 5)  # long wait: config problem
            except (httpx.TransportError, TimeoutError) as e:
                reason = "transport"
                log.warning("mjpeg_transport_error", camera_id=self.camera_id, error=type(e).__name__)
            finally:
                if self.connected:
                    self.connected = False
                    m.INTAKE_STATE.labels(camera_id=self.camera_id).set(0)
            m.INTAKE_RECONNECTS.labels(camera_id=self.camera_id, reason=reason).inc()
            await asyncio.sleep(self.backoff.next())

    async def _stream_once(self, loop: asyncio.AbstractEventLoop) -> AsyncIterator[JpegFrame]:
        timeout = httpx.Timeout(connect=self.connect_timeout_s, read=self.read_timeout_s, write=5.0, pool=5.0)
        params = {"fps": str(self.fps), "width": str(self.width)}
        async with self.client.stream(
            "GET", self.url, params=params, timeout=timeout, headers=self.headers
        ) as resp:
            resp.raise_for_status()
            ctype = resp.headers.get("content-type", "")
            mb = _BOUNDARY_RE.search(ctype)
            if "multipart" not in ctype.lower() or not mb:
                raise StreamError(f"unexpected content-type {ctype!r}")
            parser = MultipartParser(mb.group(1).lstrip("-"), self.max_frame_bytes)
            self.connected = True
            m.INTAKE_STATE.labels(camera_id=self.camera_id).set(1)
            log.info("mjpeg_connected", camera_id=self.camera_id, fps=self.fps)
            async for chunk in resp.aiter_bytes():
                for headers, body in parser.feed(chunk):
                    if not body.startswith(b"\xff\xd8"):
                        m.FRAMES_DROPPED.labels(reason="not_jpeg").inc()
                        continue
                    ts = parse_frame_ts(headers.get("x-wm-frame-ts")) or datetime.now(UTC)
                    m.FRAMES_IN.labels(camera_id=self.camera_id).inc()
                    yield JpegFrame(body, ts, loop.time())
