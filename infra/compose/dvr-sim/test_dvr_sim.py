"""Unit tests for the fake-DVR proxy (stdlib only, no mediamtx needed).

Run: python3 -m unittest discover -s infra/compose/dvr-sim -v
"""
import asyncio
import hashlib
import unittest

import dvr_sim


class FakeUpstream:
    """Answers every RTSP request with 200 OK and echoes the request line in a header."""

    def __init__(self):
        self.requests = []

    async def handle(self, r, w):
        try:
            while True:
                raw = await r.readuntil(b"\r\n\r\n")
                line = raw.split(b"\r\n", 1)[0].decode()
                self.requests.append(line)
                cseq = [l for l in raw.decode().split("\r\n") if l.lower().startswith("cseq")]
                w.write(f"RTSP/1.0 200 OK\r\n{cseq[0] if cseq else 'CSeq: 0'}\r\nX-Seen: {line}\r\n\r\n".encode())
                await w.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            w.close()


async def rtsp(port, lines):
    r, w = await asyncio.open_connection("127.0.0.1", port)
    out = []
    for i, (method, uri, extra) in enumerate(lines, 1):
        hdr = "".join(f"{k}: {v}\r\n" for k, v in extra.items())
        w.write(f"{method} {uri} RTSP/1.0\r\nCSeq: {i}\r\n{hdr}\r\n".encode())
        await w.drain()
        try:
            resp = await asyncio.wait_for(r.readuntil(b"\r\n\r\n"), 3)
        except (asyncio.IncompleteReadError, ConnectionError):
            out.append("closed")
            break
        out.append(resp.decode())
    w.close()
    return out


class DvrSimTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.up = FakeUpstream()
        self.up_srv = await asyncio.start_server(self.up.handle, "127.0.0.1", 0)
        self.up_port = self.up_srv.sockets[0].getsockname()[1]

    async def start(self, **kw):
        cfg = dvr_sim.Config(upstream_host="127.0.0.1", upstream_port=self.up_port, **kw)
        self.proxy = dvr_sim.Proxy(cfg)
        srv = await asyncio.start_server(self.proxy.handle, "127.0.0.1", 0)
        self.addAsyncCleanup(self._close, srv)
        return srv.sockets[0].getsockname()[1]

    async def _close(self, srv):
        srv.close()

    async def asyncTearDown(self):
        self.up_srv.close()

    async def test_xmeye_url_rewritten_to_internal_path(self):
        port = await self.start(vendor="xmeye")
        out = await rtsp(port, [("DESCRIBE", f"rtsp://x:{port}/user=admin&password=admin123&channel=3&stream=1.sdp", {})])
        self.assertIn("200 OK", out[0])
        self.assertIn("/xmeye/ch3/sub", self.up.requests[0])

    async def test_V02_wrong_password_locks_account_after_three_failures(self):
        port = await self.start(vendor="xmeye", lockout_fails=3)
        bad = f"rtsp://x:{port}/user=admin&password=nope&channel=1&stream=1.sdp"
        good = f"rtsp://x:{port}/user=admin&password=admin123&channel=1&stream=1.sdp"
        out = await rtsp(port, [("DESCRIBE", bad, {})] * 3 + [("DESCRIBE", good, {})])
        self.assertTrue(all("401" in o for o in out))
        self.assertTrue(self.proxy.state.locked())
        self.assertEqual(self.up.requests, [])

    async def test_dahua_digest_auth(self):
        port = await self.start(vendor="dahua")
        uri = f"rtsp://x:{port}/cam/realmonitor?channel=2&subtype=0"
        first = await rtsp(port, [("DESCRIBE", uri, {})])
        self.assertIn("401", first[0])
        nonce = self.proxy.nonce
        ha1 = hashlib.md5(f"admin:{self.proxy.cfg.realm}:admin123".encode()).hexdigest()
        ha2 = hashlib.md5(f"DESCRIBE:{uri}".encode()).hexdigest()
        resp = hashlib.md5(f"{ha1}:{nonce}:{ha2}".encode()).hexdigest()
        auth = f'Digest username="admin", realm="{self.proxy.cfg.realm}", nonce="{nonce}", uri="{uri}", response="{resp}"'
        out = await rtsp(port, [("DESCRIBE", uri, {"Authorization": auth})])
        self.assertIn("200 OK", out[0])
        self.assertIn("/dahua/ch2/main", self.up.requests[-1])
        self.assertNotIn("Authorization", "".join(self.up.requests))

    async def test_V03_session_limit_returns_453(self):
        port = await self.start(vendor="xmeye", max_sessions=1)
        uri = f"rtsp://x:{port}/user=admin&password=admin123&channel=1&stream=1.sdp"
        r1, w1 = await asyncio.open_connection("127.0.0.1", port)
        w1.write(f"DESCRIBE {uri} RTSP/1.0\r\nCSeq: 1\r\n\r\n".encode())
        await w1.drain()
        self.assertIn(b"200", await r1.readuntil(b"\r\n\r\n"))
        out = await rtsp(port, [("DESCRIBE", uri, {})])
        self.assertIn("453", out[0])
        w1.close()

    async def test_unauthenticated_internal_path_is_not_exposed(self):
        port = await self.start(vendor="xmeye")
        out = await rtsp(port, [("DESCRIBE", f"rtsp://x:{port}/xmeye/ch1/sub", {})])
        self.assertIn("404", out[0])
        self.assertEqual(self.up.requests, [])


if __name__ == "__main__":
    unittest.main()
