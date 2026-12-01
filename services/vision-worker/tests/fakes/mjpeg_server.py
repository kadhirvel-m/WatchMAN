"""Fake stream-gateway serving ``GET /v1/cameras/{id}/mjpeg`` as multipart/x-mixed-replace."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable
from urllib.parse import parse_qs, urlparse

FrameFn = Callable[[str, int], tuple[bytes, str] | None]  # (camera_id, index) -> (jpeg, X-WM-Frame-Ts)


class FakeMjpegServer:
    def __init__(self, frame_fn: FrameFn) -> None:
        self.frame_fn = frame_fn
        self.port = 0
        self.connections: dict[str, int] = {}
        self.requests: list[str] = []
        self._server: asyncio.base_events.Server | None = None
        self.fail_next: int = 0  # respond 503 to the next N connections (reconnect tests)

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        self.port = self._server.sockets[0].getsockname()[1]

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    async def stop(self) -> None:
        if self._server:
            self._server.close()
            with contextlib.suppress(Exception):
                await self._server.wait_closed()

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            line = (await reader.readline()).decode()
            while (await reader.readline()) not in (b"\r\n", b""):
                pass
            path = line.split()[1]
            self.requests.append(path)
            u = urlparse(path)
            parts = u.path.strip("/").split("/")
            if len(parts) != 4 or parts[:2] != ["v1", "cameras"] or parts[3] != "mjpeg":
                writer.write(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                return
            if self.fail_next > 0:
                self.fail_next -= 1
                writer.write(
                    b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                return
            cam = parts[2]
            fps = float(parse_qs(u.query).get("fps", ["5"])[0])
            self.connections[cam] = self.connections.get(cam, 0) + 1
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n"
                b"Cache-Control: no-store\r\nConnection: close\r\n\r\n"
            )
            i = 0
            while True:
                fr = self.frame_fn(cam, i)
                if fr is None:
                    break
                jpg, ts = fr
                writer.write(
                    b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\nX-WM-Frame-Ts: %s\r\n\r\n"
                    % (len(jpg), ts.encode())
                    + jpg
                    + b"\r\n"
                )
                await writer.drain()
                i += 1
                await asyncio.sleep(1.0 / fps)
        except (ConnectionError, asyncio.CancelledError):
            pass
        finally:
            with contextlib.suppress(Exception):
                writer.close()
