"""Entry point: ``python -m vision_worker`` (or the ``vision-worker`` console script)."""

from __future__ import annotations

import asyncio
import contextlib
import signal
import sys

from pydantic import ValidationError


def main() -> int:
    from vision_worker.config import Settings
    from vision_worker.logging_setup import setup_logging

    try:
        settings = Settings()
    except (ValidationError, ValueError) as e:
        # Fail fast with a readable message; never echo secret values.
        sys.stderr.write(f"invalid configuration: {e}\n")
        return 2
    setup_logging(settings.service_name, settings.log_level)

    from vision_worker.tracing import setup_tracing

    setup_tracing(settings.service_name, settings.otel_exporter_otlp_endpoint, f"vw-{settings.index}")
    return asyncio.run(_run(settings))


async def _run(settings: object) -> int:
    from vision_worker.app import Service
    from vision_worker.config import Settings

    assert isinstance(settings, Settings)
    svc = Service(settings)
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, svc.request_stop)
    starting = asyncio.create_task(svc.start(), name="startup")
    stopping = asyncio.create_task(svc.run_forever(), name="wait-for-signal")
    try:
        # SIGTERM during a slow startup (e.g. DB down) must still shut down cleanly
        done, _ = await asyncio.wait({starting, stopping}, return_when=asyncio.FIRST_COMPLETED)
        if starting in done:
            starting.result()
            await stopping
        else:
            starting.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await starting
    finally:
        stopping.cancel()
        await svc.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
