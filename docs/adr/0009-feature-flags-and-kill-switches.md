# ADR-0009: Feature flags and kill switches in the database with short-TTL caches

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Founder, platform engineering

## Context
During incidents (alert storms A05, bad model A08, customer emergencies) operators must mute, pause
or force-escalate per tenant/site or globally within seconds, even when parts of the system are degraded.

## Decision
Flags, emergency states and maintenance windows live in Supabase tables, are changed only through
the audited gateway API, and are broadcast on `wm.cmd.config.changed.*` / `wm.cmd.emergency.*`.
Services cache with a short TTL (≤ 30 s) and keep the last known value when the DB is down (P03).
Every emergency action auto-expires.

## Alternatives Considered
### Third-party flag service (LaunchDarkly etc.)
- **Why not**: external dependency on the alert path; cost; data residency.
### Env vars / redeploys
- **Why not**: minutes instead of seconds; no per-tenant scope; no audit.

## Consequences
### Positive
- One audit trail; instant fan-out; works offline from the DB.
### Negative
- Every service implements cache + subscription (shared contract).
### Risks
- Stale cache during DB+NATS outage → TTL bounded and "last known safe" defaults (alerts on).
