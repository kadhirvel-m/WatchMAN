"""Google Cloud access tokens for Vertex AI (service-account JSON or ADC / workload identity)."""

from __future__ import annotations

import asyncio
import time
from typing import Protocol

_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]


class TokenSource(Protocol):
    async def token(self) -> str: ...


class StaticTokenSource:
    """For tests and for pre-minted tokens."""

    def __init__(self, value: str) -> None:
        self._value = value

    async def token(self) -> str:
        return self._value


class GoogleTokenSource:
    """Wraps google-auth credentials; refreshes in a worker thread, 5 min before expiry."""

    def __init__(self, credentials_path: str | None = None) -> None:
        self._path = credentials_path
        self._creds: object | None = None
        self._lock = asyncio.Lock()

    def _load(self) -> object:
        if self._path:
            from google.oauth2 import service_account

            return service_account.Credentials.from_service_account_file(  # type: ignore[no-untyped-call]
                self._path, scopes=_SCOPES
            )
        import google.auth

        creds, _ = google.auth.default(scopes=_SCOPES)
        return creds

    async def token(self) -> str:
        async with self._lock:
            if self._creds is None:
                self._creds = await asyncio.to_thread(self._load)
            creds = self._creds
            expiry = getattr(creds, "expiry", None)
            valid = (
                getattr(creds, "token", None)
                and expiry is not None
                and expiry.timestamp() - time.time() > 300
            )
            if not valid:
                from google.auth.transport.requests import Request

                await asyncio.to_thread(creds.refresh, Request())  # type: ignore[attr-defined]
            tok = getattr(creds, "token", None)
            if not tok:
                raise RuntimeError("google credentials returned no token")
            return str(tok)
