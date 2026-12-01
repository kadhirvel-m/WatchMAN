# ADR-0003: NATS JetStream as the event bus (at-least-once, idempotent consumers)

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Platform engineering

## Context
Detections must reach the alert path even when the database or a consumer is down (P03), and must
not be lost on restarts (P02). Services are in Go, Rust and Python. Ops capacity is one person.

## Decision
NATS JetStream with the streams/consumers of contracts §1, bootstrapped declaratively
(infra/nats, idempotent job). Durable pull consumers, explicit ack, `max_deliver=8`, backoff
1s→60s, dead-letter to `wm.dlq.>`. Producers set `Nats-Msg-Id` (event_id/alert_id; 2-min duplicate
window) and consumers upsert idempotently. Per-service NATS users with least-privilege subject
permissions; only the bootstrap admin can create/delete streams. `WM_CMD` uses **interest**
retention (not work-queue) so config/emergency fan-out and clip requests can coexist.

## Alternatives Considered
### Kafka / Redpanda
- **Pros**: ecosystem, long retention.
- **Cons**: heavier to run on a 3-node office cluster; Redpanda BSL licence.
- **Why not**: operational weight for the team size; licence policy.
### Redis Streams
- **Pros**: simple.
- **Cons**: weaker durability/replication story, no per-subject permissions.
- **Why not**: durability requirements (7-day buffer).

## Consequences
### Positive
- 7-day buffer during DB outages; replay after incidents; tiny footprint; first-class clients in all 3 languages.
### Negative
- At-least-once semantics push idempotency into every consumer (A06 tests).
### Risks
- JetStream storage exhaustion → `NatsJetStreamStorageHigh` alert, max_bytes per stream, runbook nats-rebuild.
