#!/usr/bin/env python3
"""WatchMAN fake-DVR RTSP front-end (dev/test only).

Real cheap DVRs/NVRs expose RTSP URLs that a stock media server cannot host:

  XMEye / XiongMai:  rtsp://host:554/user=<u>&password=<p>&channel=<n>&stream=<0|1>.sdp
  Dahua / CP Plus:   rtsp://<u>:<p>@host:554/cam/realmonitor?channel=<n>&subtype=<0|1>   (Digest auth)

This proxy accepts those vendor URL styles, authenticates them the way the
real devices do, then rewrites the request to an internal mediamtx path
(`<vendor>/ch<n>/<main|sub>`) and pipes the RTSP-over-TCP session through.

It also reproduces the device misbehaviour that the stream-gateway must
survive (see docs/enterprise/failure-modes.md):

  V02  wrong password -> 401; after DVR_LOCKOUT_FAILS failures the account is
       locked for DVR_LOCKOUT_SECONDS and even the right password gets 401.
  V03  more than DVR_MAX_SESSIONS concurrent sessions per channel -> 453
       "Not Enough Bandwidth" (what XMEye/Dahua return when out of slots).

Only RTP-over-TCP (interleaved) is supported; mediamtx is configured to refuse
UDP so the whole session flows through this proxy.

Stdlib only. Not for production use.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import signal
import sys
import time
from dataclasses import dataclass, field
from urllib.parse import parse_qs, unquote, urlsplit

LOG = logging.getLogger("dvr-sim")

XMEYE_RE = re.compile(
    r"^/user=(?P<user>[^&]*)&password=(?P<password>[^&]*)&channel=(?P<channel>\d+)&stream=(?P<stream>[01])\.sdp(?P<rest>/.*)?$"
)
DAHUA_PATH = "/cam/realmonitor"
MAX_HEADER_BYTES = 16 * 1024


@dataclass
class Config:
    listen_host: str = "0.0.0.0"
    listen_port: int = 554
    upstream_host: str = "mediamtx"
    upstream_port: int = 8554
    vendor: str = "xmeye"  # xmeye | dahua
    username: str = "admin"
    password: str = "admin123"
    max_sessions: int = 2
    lockout_fails: int = 3
    lockout_seconds: int = 300
    realm: str = "Login to WatchMAN-DVR-SIM"

    @classmethod
    def from_env(cls) -> "Config":
        c = cls(
            listen_host=os.environ.get("DVR_LISTEN_HOST", "0.0.0.0"),
            listen_port=int(os.environ.get("DVR_LISTEN_PORT", "554")),
            upstream_host=os.environ.get("DVR_UPSTREAM_HOST", "mediamtx"),
            upstream_port=int(os.environ.get("DVR_UPSTREAM_PORT", "8554")),
            vendor=os.environ.get("DVR_VENDOR", "xmeye").lower(),
            username=os.environ.get("DVR_USERNAME", "admin"),
            password=os.environ.get("DVR_PASSWORD", "admin123"),
            max_sessions=int(os.environ.get("DVR_MAX_SESSIONS", "2")),
            lockout_fails=int(os.environ.get("DVR_LOCKOUT_FAILS", "3")),
            lockout_seconds=int(os.environ.get("DVR_LOCKOUT_SECONDS", "300")),
        )
        if c.vendor not in ("xmeye", "dahua"):
            raise SystemExit(f"DVR_VENDOR must be xmeye or dahua, got {c.vendor!r}")
        if c.max_sessions < 1 or c.lockout_fails < 1:
            raise SystemExit("DVR_MAX_SESSIONS and DVR_LOCKOUT_FAILS must be >= 1")
        return c


@dataclass
class State:
    sessions: dict[int, int] = field(default_factory=dict)  # channel -> active count
    fails: int = 0
    locked_until: float = 0.0

    def locked(self) -> bool:
        return time.monotonic() < self.locked_until


class Denied(Exception):
    def __init__(self, code: int, reason: str, headers: dict[str, str] | None = None):
        super().__init__(reason)
        self.code = code
        self.reason = reason
        self.headers = headers or {}


def parse_request(raw: bytes) -> tuple[str, str, str, list[tuple[str, str]]]:
    text = raw.decode("latin-1")
    lines = text.split("\r\n")
    method, uri, version = lines[0].split(" ", 2)
    headers: list[tuple[str, str]] = []
    for line in lines[1:]:
        if not line:
            continue
        k, _, v = line.partition(":")
        headers.append((k.strip(), v.strip()))
    return method, uri, version, headers


def header(headers: list[tuple[str, str]], name: str) -> str | None:
    for k, v in headers:
        if k.lower() == name.lower():
            return v
    return None


def build_request(method: str, uri: str, version: str, headers: list[tuple[str, str]]) -> bytes:
    out = [f"{method} {uri} {version}"]
    out += [f"{k}: {v}" for k, v in headers if k.lower() != "authorization"]
    return ("\r\n".join(out) + "\r\n\r\n").encode("latin-1")


def response(code: int, reason: str, cseq: str | None, extra: dict[str, str] | None = None) -> bytes:
    lines = [f"RTSP/1.0 {code} {reason}"]
    if cseq is not None:
        lines.append(f"CSeq: {cseq}")
    lines.append("Server: WatchMAN-DVR-SIM")
    for k, v in (extra or {}).items():
        lines.append(f"{k}: {v}")
    return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1")


def parse_digest(value: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for m in re.finditer(r'(\w+)=(?:"([^"]*)"|([^,\s]*))', value):
        out[m.group(1)] = m.group(2) if m.group(2) is not None else m.group(3)
    return out


class Proxy:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.state = State()
        self.nonce = secrets.token_hex(16)

    # --- auth -----------------------------------------------------------
    def _record_fail(self) -> None:
        self.state.fails += 1
        if self.state.fails >= self.cfg.lockout_fails:
            self.state.locked_until = time.monotonic() + self.cfg.lockout_seconds
            LOG.warning(json.dumps({"msg": "account locked", "fails": self.state.fails}))

    def _ok(self) -> None:
        self.state.fails = 0

    def check_xmeye(self, user: str, password: str) -> None:
        if self.state.locked():
            raise Denied(401, "Unauthorized")
        if user != self.cfg.username or password != self.cfg.password:
            self._record_fail()
            raise Denied(401, "Unauthorized")
        self._ok()

    def check_dahua(self, method: str, uri: str, auth: str | None) -> None:
        challenge = {"WWW-Authenticate": f'Digest realm="{self.cfg.realm}", nonce="{self.nonce}"'}
        if self.state.locked():
            raise Denied(401, "Unauthorized", challenge)
        if not auth:
            raise Denied(401, "Unauthorized", challenge)  # first leg of the handshake, not a failure
        if auth.lower().startswith("basic "):
            import base64

            try:
                user, _, pw = base64.b64decode(auth[6:]).decode().partition(":")
            except Exception:  # noqa: BLE001 - malformed header is a failed login
                user, pw = "", ""
            if user == self.cfg.username and pw == self.cfg.password:
                self._ok()
                return
            self._record_fail()
            raise Denied(401, "Unauthorized", challenge)
        d = parse_digest(auth[7:] if auth.lower().startswith("digest ") else auth)
        ha1 = hashlib.md5(f"{self.cfg.username}:{self.cfg.realm}:{self.cfg.password}".encode()).hexdigest()  # noqa: S324 - RTSP digest is MD5 by spec
        ha2 = hashlib.md5(f"{method}:{d.get('uri', uri)}".encode()).hexdigest()  # noqa: S324
        expected = hashlib.md5(f"{ha1}:{d.get('nonce', '')}:{ha2}".encode()).hexdigest()  # noqa: S324
        if d.get("username") == self.cfg.username and d.get("nonce") == self.nonce and secrets.compare_digest(
            d.get("response", ""), expected
        ):
            self._ok()
            return
        self._record_fail()
        raise Denied(401, "Unauthorized", challenge)

    # --- routing --------------------------------------------------------
    def route(self, method: str, uri: str, headers: list[tuple[str, str]]) -> tuple[str, int] | None:
        """Return (internal uri, channel) for vendor-style URIs, None for pass-through."""
        parts = urlsplit(uri)
        path = unquote(parts.path)
        base = f"rtsp://{self.cfg.upstream_host}:{self.cfg.upstream_port}"
        if self.cfg.vendor == "xmeye":
            m = XMEYE_RE.match(path)
            if not m:
                return None
            self.check_xmeye(m["user"], m["password"])
            ch = int(m["channel"])
            quality = "sub" if m["stream"] == "1" else "main"
            return f"{base}/xmeye/ch{ch}/{quality}{m['rest'] or ''}", ch
        if path.rstrip("/") == DAHUA_PATH or path.startswith(DAHUA_PATH + "/"):
            self.check_dahua(method, uri, header(headers, "Authorization"))
            q = parse_qs(parts.query)
            ch = int(q.get("channel", ["1"])[0])
            quality = "sub" if q.get("subtype", ["0"])[0] == "1" else "main"
            rest = path[len(DAHUA_PATH):].lstrip("/")
            return f"{base}/dahua/ch{ch}/{quality}" + (f"/{rest}" if rest else ""), ch
        return None

    # --- connection handling -------------------------------------------
    async def handle(self, creader: asyncio.StreamReader, cwriter: asyncio.StreamWriter) -> None:
        peer = cwriter.get_extra_info("peername")
        upstream: tuple[asyncio.StreamReader, asyncio.StreamWriter] | None = None
        channel: int | None = None
        authed = False
        try:
            while True:
                try:
                    raw = await asyncio.wait_for(creader.readuntil(b"\r\n\r\n"), timeout=60)
                except (asyncio.IncompleteReadError, asyncio.TimeoutError, ConnectionError):
                    return
                except asyncio.LimitOverrunError:
                    cwriter.write(response(400, "Bad Request", None))
                    return
                if raw.startswith(b"$"):
                    return  # interleaved data before PLAY is a protocol error
                method, uri, version, headers = parse_request(raw)
                cseq = header(headers, "CSeq")
                body = b""
                clen = int(header(headers, "Content-Length") or 0)
                if clen:
                    body = await creader.readexactly(clen)
                try:
                    routed = self.route(method, uri, headers)
                except Denied as d:
                    LOG.info(json.dumps({"msg": "auth denied", "peer": str(peer), "method": method}))
                    cwriter.write(response(d.code, d.reason, cseq, d.headers))
                    await cwriter.drain()
                    continue
                if routed is None:
                    if not authed:
                        cwriter.write(response(404, "Stream Not Found", cseq))
                        await cwriter.drain()
                        continue
                    new_uri = uri
                    if "transport" in [k.lower() for k, _ in headers] and "TCP" not in (header(headers, "Transport") or ""):
                        cwriter.write(response(461, "Unsupported Transport", cseq))
                        await cwriter.drain()
                        continue
                else:
                    new_uri, ch = routed
                    authed = True
                    if channel is None:
                        active = self.state.sessions.get(ch, 0)
                        if active >= self.cfg.max_sessions:
                            LOG.warning(json.dumps({"msg": "session limit", "channel": ch, "active": active}))
                            cwriter.write(response(453, "Not Enough Bandwidth", cseq))
                            await cwriter.drain()
                            return
                        self.state.sessions[ch] = active + 1
                        channel = ch
                if upstream is None:
                    upstream = await asyncio.wait_for(
                        asyncio.open_connection(self.cfg.upstream_host, self.cfg.upstream_port), timeout=5
                    )
                ureader, uwriter = upstream
                uwriter.write(build_request(method, new_uri, version, headers) + body)
                await uwriter.drain()
                resp = await asyncio.wait_for(ureader.readuntil(b"\r\n\r\n"), timeout=15)
                rlen = 0
                for line in resp.decode("latin-1").split("\r\n"):
                    if line.lower().startswith("content-length:"):
                        rlen = int(line.split(":", 1)[1])
                rbody = await ureader.readexactly(rlen) if rlen else b""
                cwriter.write(resp + rbody)
                await cwriter.drain()
                if method.upper() in ("PLAY", "RECORD"):
                    await self._pipe(creader, cwriter, ureader, uwriter)
                    return
        except (ConnectionError, asyncio.TimeoutError, asyncio.IncompleteReadError, OSError) as e:
            LOG.info(json.dumps({"msg": "connection ended", "peer": str(peer), "error": type(e).__name__}))
        finally:
            if channel is not None:
                self.state.sessions[channel] = max(0, self.state.sessions.get(channel, 1) - 1)
            if upstream is not None:
                upstream[1].close()
            cwriter.close()

    @staticmethod
    async def _pipe(cr, cw, ur, uw) -> None:
        async def copy(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> None:
            try:
                while chunk := await src.read(65536):
                    dst.write(chunk)
                    await dst.drain()
            except (ConnectionError, OSError):
                pass
            finally:
                dst.close()

        await asyncio.gather(copy(cr, uw), copy(ur, cw))


async def main() -> None:
    logging.basicConfig(level=os.environ.get("DVR_LOG_LEVEL", "INFO"), stream=sys.stdout, format="%(message)s")
    cfg = Config.from_env()
    proxy = Proxy(cfg)
    server = await asyncio.start_server(proxy.handle, cfg.listen_host, cfg.listen_port, limit=MAX_HEADER_BYTES)
    LOG.info(json.dumps({"msg": "dvr-sim listening", "vendor": cfg.vendor, "port": cfg.listen_port,
                         "max_sessions": cfg.max_sessions}))
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    async with server:
        await stop.wait()


if __name__ == "__main__":
    asyncio.run(main())
