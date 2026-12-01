"""Process entrypoint: ``python -m ai_brain.main`` / ``ai-brain``."""

from __future__ import annotations

import uvicorn

from ai_brain.app import create_app
from ai_brain.config import get_settings


def run() -> None:
    s = get_settings()
    uvicorn.run(
        create_app(s),
        host=s.http_host,
        port=s.http_port,
        log_config=None,
        access_log=False,
        timeout_graceful_shutdown=int(s.shutdown_grace_s),
        proxy_headers=False,
    )


if __name__ == "__main__":
    run()
