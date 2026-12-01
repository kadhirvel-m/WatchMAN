# ADR-0010: Language split — Rust for video ingest, Go for API/notifications, Python for ML/AI, TypeScript for UI

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Founder, platform engineering

## Context
Workloads differ: long-lived RTSP sessions with tight memory and no GC pauses; high-concurrency
API/notification I/O; ML/AI with the Python ecosystem; web/mobile UIs.

## Decision
- **Rust** (tokio/axum): stream-gateway — memory safety and predictable latency for hundreds of sessions.
- **Go**: gateway API and notifier — simple concurrency, small static binaries, strong stdlib for HTTP/crypto.
- **Python**: vision-worker (ONNX/TensorRT, OpenCV) and ai-brain (FastAPI, provider SDKs, eval harness).
- **TypeScript**: Next.js web, Expo mobile, Cloudflare Worker watchdog.
Contracts (NATS subjects, JSON Schemas, OpenAPI) are the integration boundary; each language has its own CI lane.

## Alternatives Considered
### One language (Python or Go) for all backends
- **Why not**: Python struggles with many concurrent RTSP sessions and GC/GIL; Go lacks the ML ecosystem.

## Consequences
### Positive
- Best tool per job; failures isolated per service.
### Negative
- Four toolchains to maintain, four dependency/licence scanners.
### Risks
- Contract drift → schemas + contract tests in every service; CODEOWNERS on contracts/.
