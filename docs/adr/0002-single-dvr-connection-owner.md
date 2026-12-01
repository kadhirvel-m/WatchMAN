# ADR-0002: stream-gateway is the single owner of every DVR connection

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Platform engineering

## Context
Cheap DVRs (XMEye/Dahua/CP Plus) allow only 2–4 concurrent RTSP sessions and lock accounts after a
few failed logins (V02, V03). If every consumer (inference, clips, snapshots, live view) opened its
own session, customers' own viewing apps would be kicked off and accounts would lock.

## Decision
Only `services/stream-gateway` (Rust) connects to DVRs: one session per channel, per-camera
supervisor with backoff + circuit breaker, rolling pre-event segment buffer. Everyone else reads
frames/clips from it over cluster-internal HTTP (contracts §2). Cameras are sharded across
stream-gateway replicas by StatefulSet ordinal.

## Alternatives Considered
### Each vision worker pulls RTSP directly
- **Pros**: fewer hops, simpler code.
- **Cons**: N sessions per channel, lockouts, no shared buffer for clips.
- **Why not**: breaks on real DVR session limits.
### Media server (mediamtx/GStreamer) as the fan-out
- **Pros**: off-the-shelf protocol support.
- **Cons**: no domain logic (auth-failure stop, tamper/frozen detection, clip cutting with own index, health events).
- **Why not**: we still need a supervisor; mediamtx is used only for test fakes (infra/compose/mediamtx).

## Consequences
### Positive
- Respects DVR limits, protects accounts, one place for camera health (V01–V11).
### Negative
- stream-gateway is on the critical path; it is sharded, PDB-protected and Rust for reliability.
### Risks
- Shard rebalancing on scale changes reconnects cameras → scale changes are planned operations.
