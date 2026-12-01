#!/usr/bin/env python3
"""Stdlib-only WireGuard key generation (X25519, RFC 7748), used when `wg` is not installed.

  wgkey.py genkey            -> base64 private key (clamped)
  wgkey.py pubkey < priv     -> base64 public key
  wgkey.py genpsk            -> base64 32-byte preshared key
"""
import base64
import secrets
import sys

P = 2**255 - 19
A24 = 121665


def _clamp(k: bytearray) -> bytearray:
    k[0] &= 248
    k[31] &= 127
    k[31] |= 64
    return k


def x25519(k: bytes, u: bytes) -> bytes:
    kn = int.from_bytes(_clamp(bytearray(k)), "little")
    x1 = int.from_bytes(u, "little") & ((1 << 255) - 1)
    x2, z2, x3, z3, swap = 1, 0, x1, 1, 0
    for t in reversed(range(255)):
        kt = (kn >> t) & 1
        swap ^= kt
        if swap:
            x2, x3, z2, z3 = x3, x2, z3, z2
        swap = kt
        a, b = (x2 + z2) % P, (x2 - z2) % P
        aa, bb = a * a % P, b * b % P
        e = (aa - bb) % P
        c, d = (x3 + z3) % P, (x3 - z3) % P
        da, cb = d * a % P, c * b % P
        x3 = (da + cb) ** 2 % P
        z3 = x1 * (da - cb) ** 2 % P
        x2 = aa * bb % P
        z2 = e * (aa + A24 * e) % P
    if swap:
        x2, x3, z2, z3 = x3, x2, z3, z2
    return (x2 * pow(z2, P - 2, P) % P).to_bytes(32, "little")


def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "genkey":
        print(base64.b64encode(bytes(_clamp(bytearray(secrets.token_bytes(32))))).decode())
    elif cmd == "pubkey":
        priv = base64.b64decode(sys.stdin.read().strip())
        if len(priv) != 32:
            print("invalid private key", file=sys.stderr)
            return 1
        print(base64.b64encode(x25519(priv, (9).to_bytes(32, "little"))).decode())
    elif cmd == "genpsk":
        print(base64.b64encode(secrets.token_bytes(32)).decode())
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
