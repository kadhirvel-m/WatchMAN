"""Minimal in-process NATS server speaking enough of the protocol for nats-py core + JetStream publish.

Supports INFO/CONNECT/PING/PONG/SUB/UNSUB/PUB/HPUB, wildcard routing, and JetStream-style PubAcks for
any publish with a reply subject on ``wm.>`` (with Nats-Msg-Id de-duplication). Every message is
recorded in ``messages`` for assertions.
"""

from __future__ import annotations

import asyncio
import contextlib
import json

from vision_worker.bus import subject_matches


class FakeNatsServer:
    def __init__(self, port: int = 0) -> None:
        self.port = port
        self.messages: list[tuple[str, bytes, dict[str, str]]] = []
        self._server: asyncio.base_events.Server | None = None
        self._clients: set[_Client] = set()
        self._seq = 0
        self._msg_ids: set[str] = set()

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._accept, "127.0.0.1", self.port)
        self.port = self._server.sockets[0].getsockname()[1]

    async def stop(self) -> None:
        if self._server:
            self._server.close()
        for c in list(self._clients):
            c.writer.close()
        self._clients.clear()
        if self._server:
            with contextlib.suppress(Exception):
                await self._server.wait_closed()
        self._server = None

    @property
    def url(self) -> str:
        return f"nats://127.0.0.1:{self.port}"

    def subjects(self, prefix: str = "") -> list[str]:
        return [s for s, _, _ in self.messages if s.startswith(prefix)]

    async def inject(self, subject: str, payload: dict) -> None:
        """Publish from the 'server side' (e.g. gateway commands)."""
        await self._route(subject, json.dumps(payload).encode(), b"", None)

    async def _accept(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        c = _Client(reader, writer)
        self._clients.add(c)
        info = {
            "server_id": "fake",
            "version": "2.10.22",
            "proto": 1,
            "headers": True,
            "max_payload": 8 << 20,
            "host": "127.0.0.1",
            "port": self.port,
            "jetstream": True,
        }
        writer.write(f"INFO {json.dumps(info)}\r\n".encode())
        await writer.drain()
        try:
            while True:
                line = await reader.readline()
                if not line:
                    break
                parts = line.decode().strip().split()
                if not parts:
                    continue
                op = parts[0].upper()
                if op == "PING":
                    writer.write(b"PONG\r\n")
                elif op in ("CONNECT", "PONG"):
                    pass
                elif op == "SUB":
                    c.subs[parts[-1]] = parts[1]
                elif op == "UNSUB":
                    c.subs.pop(parts[1], None)
                elif op == "PUB":
                    subject, reply, n = parts[1], (parts[2] if len(parts) == 4 else None), int(parts[-1])
                    data = (await reader.readexactly(n + 2))[:-2]
                    await self._route(subject, data, b"", reply)
                elif op == "HPUB":
                    subject = parts[1]
                    reply = parts[2] if len(parts) == 5 else None
                    hlen, total = int(parts[-2]), int(parts[-1])
                    blob = (await reader.readexactly(total + 2))[:-2]
                    await self._route(subject, blob[hlen:], blob[:hlen], reply)
                await writer.drain()
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            self._clients.discard(c)
            with contextlib.suppress(Exception):
                writer.close()

    async def _route(self, subject: str, data: bytes, hdr: bytes, reply: str | None) -> None:
        headers = _parse_headers(hdr)
        is_stream = subject.startswith("wm.")
        if is_stream:
            self.messages.append((subject, data, headers))
        for c in list(self._clients):
            for sid, pattern in list(c.subs.items()):
                if subject_matches(pattern, subject):
                    c.send(subject, sid, data, hdr, None if is_stream else reply)
        if reply and is_stream:
            mid = headers.get("Nats-Msg-Id")
            dup = bool(mid and mid in self._msg_ids)
            if mid:
                self._msg_ids.add(mid)
            if dup:
                self.messages.pop()
            else:
                self._seq += 1
            ack = {"stream": "WM_EVENTS", "seq": self._seq, **({"duplicate": True} if dup else {})}
            await self._route(reply, json.dumps(ack).encode(), b"", None)


class _Client:
    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.reader = reader
        self.writer = writer
        self.subs: dict[str, str] = {}

    def send(self, subject: str, sid: str, data: bytes, hdr: bytes, reply: str | None) -> None:
        r = f" {reply}" if reply else ""
        if hdr:
            self.writer.write(
                f"HMSG {subject} {sid}{r} {len(hdr)} {len(hdr) + len(data)}\r\n".encode()
                + hdr
                + data
                + b"\r\n"
            )
        else:
            self.writer.write(f"MSG {subject} {sid}{r} {len(data)}\r\n".encode() + data + b"\r\n")


def _parse_headers(hdr: bytes) -> dict[str, str]:
    out: dict[str, str] = {}
    if not hdr:
        return out
    for line in hdr.decode().split("\r\n")[1:]:
        k, sep, v = line.partition(":")
        if sep:
            out[k.strip()] = v.strip()
    return out
