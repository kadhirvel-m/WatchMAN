"""Authentication for HTTP and MCP callers. Tenant scope is derived here and nowhere else (A03).

* Internal service token (gateway / vision-worker): ``Authorization: Bearer <WM_INTERNAL_API_TOKEN>``.
* Supabase JWT (HS256): ``sub`` = user; tenant from ``tenant_id`` / ``app_metadata.tenant_id``;
  permissions and site scope are loaded from the database membership (never from the token alone),
  except gateway-minted support tokens carrying a signed ``wm_scope`` claim.
* Tenant API keys: ``X-API-Key`` -> HMAC-SHA256(pepper, key) looked up in ``api_keys``.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any

from ai_brain.agent.permissions import READ_ALL
from ai_brain.repo.models import Principal, Store


class AuthError(Exception):
    def __init__(self, message: str, status: int = 401) -> None:
        super().__init__(message)
        self.status = status


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


def _b64url_decode(s: str) -> bytes:
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def verify_hs256(token: str, secret: str, audience: str | None, leeway_s: int = 30) -> dict[str, Any]:
    parts = token.split(".")
    if len(parts) != 3:
        raise AuthError("malformed token")
    try:
        header = json.loads(_b64url_decode(parts[0]))
        claims = json.loads(_b64url_decode(parts[1]))
        sig = _b64url_decode(parts[2])
    except (ValueError, json.JSONDecodeError) as exc:
        raise AuthError("malformed token") from exc
    if not isinstance(header, dict) or header.get("alg") != "HS256":
        raise AuthError("unsupported token algorithm")
    expected = hmac.new(secret.encode(), f"{parts[0]}.{parts[1]}".encode(), hashlib.sha256).digest()
    if not hmac.compare_digest(expected, sig):
        raise AuthError("invalid token signature")
    if not isinstance(claims, dict):
        raise AuthError("malformed token")
    now = time.time()
    exp = claims.get("exp")
    if not isinstance(exp, int | float) or now > exp + leeway_s:
        raise AuthError("token expired")
    nbf = claims.get("nbf")
    if isinstance(nbf, int | float) and now + leeway_s < nbf:
        raise AuthError("token not yet valid")
    if audience is not None:
        aud = claims.get("aud")
        auds = aud if isinstance(aud, list) else [aud]
        if audience not in auds:
            raise AuthError("wrong token audience")
    return claims


def mint_hs256(claims: dict[str, Any], secret: str) -> str:
    """Used by tests and local tooling only."""
    h = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    p = b64url(json.dumps(claims).encode())
    sig = hmac.new(secret.encode(), f"{h}.{p}".encode(), hashlib.sha256).digest()
    return f"{h}.{p}.{b64url(sig)}"


def hash_api_key(key: str, pepper: str) -> str:
    return hmac.new(pepper.encode(), key.encode(), hashlib.sha256).hexdigest()


@dataclass
class Authenticator:
    store: Store
    internal_token: str | None
    admin_token: str | None
    jwt_secret: str | None
    jwt_audience: str | None
    api_key_pepper: str | None

    def is_internal(self, authorization: str | None) -> bool:
        tok = _bearer(authorization)
        return bool(tok and self.internal_token and constant_time_equals(tok, self.internal_token))

    def is_admin(self, authorization: str | None) -> bool:
        tok = _bearer(authorization)
        return bool(tok and self.admin_token and constant_time_equals(tok, self.admin_token))

    async def principal(self, authorization: str | None, api_key: str | None, channel: str) -> Principal:
        if api_key:
            return await self._from_api_key(api_key, channel)
        tok = _bearer(authorization)
        if not tok:
            raise AuthError("missing credentials")
        if self.jwt_secret is None:
            raise AuthError("JWT auth not configured")
        claims = verify_hs256(tok, self.jwt_secret, self.jwt_audience)
        tenant_id = _tenant_claim(claims)
        sub = claims.get("sub")
        if not tenant_id or not isinstance(sub, str):
            raise AuthError("token has no tenant scope", 403)
        scope = claims.get("wm_scope")
        if isinstance(scope, dict) and scope.get("tenant_id") == tenant_id:
            # Gateway-minted support / impersonation token (WatchMAN staff via MCP), signed with our secret.
            sites = scope.get("site_ids")
            perms = frozenset(p for p in scope.get("permissions", []) if isinstance(p, str)) or READ_ALL
            return Principal(
                tenant_id=tenant_id,
                user_id=sub,
                roles=frozenset(scope.get("roles", ["support_agent"])),
                permissions=perms,
                site_ids=frozenset(sites) if isinstance(sites, list) else None,
                locale="en",
                channel=channel,
            )
        p = await self.store.get_principal(tenant_id, sub)
        if p is None:
            raise AuthError("user is not a member of this tenant", 403)
        return replace(p, channel=channel)

    async def _from_api_key(self, key: str, channel: str) -> Principal:
        if not self.api_key_pepper:
            raise AuthError("API key auth not configured")
        if not key.startswith("wm_") or len(key) > 200:
            raise AuthError("invalid API key")
        row = await self.store.lookup_api_key(hash_api_key(key, self.api_key_pepper))
        if row is None or row.revoked or row.expires_at <= datetime.now(UTC):
            raise AuthError("invalid API key")
        return Principal(
            tenant_id=row.tenant_id,
            user_id=None,
            roles=frozenset({"api_key"}),
            permissions=row.scopes,
            site_ids=row.site_ids,
            locale="en",
            channel=channel,
        )


def _bearer(authorization: str | None) -> str | None:
    if not authorization:
        return None
    scheme, _, tok = authorization.partition(" ")
    return tok.strip() if scheme.lower() == "bearer" and tok.strip() else None


def _tenant_claim(claims: dict[str, Any]) -> str | None:
    t = claims.get("tenant_id")
    if isinstance(t, str):
        return t
    am = claims.get("app_metadata")
    if isinstance(am, dict) and isinstance(am.get("tenant_id"), str):
        return str(am["tenant_id"])
    return None
