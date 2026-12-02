"""Decryption of app-encrypted staff face templates (P10, contract v1.1 R6).

``public.vision_staff_face_templates(p_tenant_id)`` returns, per template, ``embedding`` =
base64(ciphertext incl. the 16-byte GCM tag), ``key_id``, ``nonce`` (base64, 12 bytes, or null when
the nonce is prepended to the ciphertext), ``algo`` and ``encrypted`` (always true).

Keys come from ``WM_FACE_TEMPLATE_KEYS``: a JSON map ``{key_id: base64(32-byte key)}`` mounted from a
Secret, so key rotation is "add the new key, re-encrypt, remove the old key".

Plaintext is the float32 little-endian embedding (a JSON array of floats is also accepted). The
AES-GCM additional authenticated data is empty.

Anything that does not decrypt and authenticate is rejected: a template that fails is skipped and
counted, never loaded as garbage (a wrong match would mark the wrong person present).
"""

from __future__ import annotations

import base64
import binascii
import json
from collections.abc import Mapping
from typing import Any

import numpy as np

NONCE_LEN = 12
TAG_LEN = 16
SUPPORTED_ALGOS = frozenset({"aes-256-gcm"})


class TemplateDecryptError(ValueError):
    """The template cannot be decrypted/authenticated or decodes to an invalid embedding."""


def parse_keyring(raw: str | None) -> dict[str, bytes]:
    """Parse ``WM_FACE_TEMPLATE_KEYS``; raises ``ValueError`` on malformed input (fail at startup)."""
    if raw is None or not raw.strip():
        return {}
    try:
        data = json.loads(raw)
    except ValueError as e:
        raise ValueError("WM_FACE_TEMPLATE_KEYS must be a JSON object {key_id: base64 key}") from e
    if not isinstance(data, dict):
        raise ValueError("WM_FACE_TEMPLATE_KEYS must be a JSON object {key_id: base64 key}")
    out: dict[str, bytes] = {}
    for kid, val in data.items():
        try:
            key = base64.b64decode(str(val), validate=True)
        except (binascii.Error, ValueError) as e:
            raise ValueError(f"WM_FACE_TEMPLATE_KEYS[{kid!r}] is not base64") from e
        if len(key) != 32:
            raise ValueError(f"WM_FACE_TEMPLATE_KEYS[{kid!r}] must be a 32-byte AES-256 key")
        out[str(kid)] = key
    return out


def _b64(v: Any, what: str) -> bytes:
    try:
        return base64.b64decode(str(v), validate=True)
    except (binascii.Error, ValueError) as e:
        raise TemplateDecryptError(f"{what} is not base64") from e


def _decode_plaintext(pt: bytes) -> np.ndarray:
    if pt[:1] == b"[":
        try:
            arr = np.asarray(json.loads(pt), dtype=np.float32)
        except (ValueError, TypeError) as e:
            raise TemplateDecryptError("plaintext JSON is not a float array") from e
    else:
        if len(pt) % 4:
            raise TemplateDecryptError("plaintext is not a float32 vector")
        arr = np.frombuffer(pt, dtype="<f4").astype(np.float32)
    if arr.ndim != 1 or arr.size < 32 or not np.isfinite(arr).all():
        raise TemplateDecryptError("decrypted embedding is invalid")
    return arr


def decrypt_template(row: Mapping[str, Any], keys: Mapping[str, bytes]) -> np.ndarray:
    """Return the plaintext embedding for one RPC row or raise :class:`TemplateDecryptError`."""
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if row.get("embedding") in (None, ""):
        raise TemplateDecryptError("no ciphertext")
    if row.get("encrypted") is False:
        # The DB contract guarantees ciphertext; plaintext rows are refused rather than trusted.
        raise TemplateDecryptError("unencrypted template refused")
    algo = str(row.get("algo") or "aes-256-gcm").lower()
    if algo not in SUPPORTED_ALGOS:
        raise TemplateDecryptError(f"unsupported algo {algo!r}")
    kid = row.get("key_id")
    key = keys.get(str(kid)) if kid is not None else None
    if key is None:
        raise TemplateDecryptError(f"unknown key_id {kid!r}")
    blob = _b64(row["embedding"], "embedding")
    if row.get("nonce"):
        nonce = _b64(row["nonce"], "nonce")
        ct = blob
    else:
        nonce, ct = blob[:NONCE_LEN], blob[NONCE_LEN:]
    if len(nonce) != NONCE_LEN or len(ct) <= TAG_LEN:
        raise TemplateDecryptError("malformed nonce/ciphertext")
    try:
        pt = AESGCM(key).decrypt(nonce, ct, None)
    except InvalidTag as e:
        raise TemplateDecryptError("authentication failed (wrong key or tampered ciphertext)") from e
    return _decode_plaintext(pt)


def encrypt_template(embedding: np.ndarray, key: bytes, nonce: bytes, *, embed_nonce: bool = False) -> str:
    """Test/tooling helper: base64 ciphertext in the RPC format."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    ct = AESGCM(key).encrypt(nonce, np.asarray(embedding, dtype="<f4").tobytes(), None)
    return base64.b64encode(nonce + ct if embed_nonce else ct).decode()
