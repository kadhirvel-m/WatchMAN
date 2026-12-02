# NATS JetStream unhealthy / lag / DLQ / stream rebuild

**Covers:** P03 buffering, P04 producer spool, A06 duplicates, DLQ handling. **Severity:** SEV2 if the
alert path lags (`NatsAlertConsumerStalled`), SEV3 otherwise.
**Detect:** `NatsConsumerLagHigh`, `NatsAlertConsumerStalled`, `DeadLetterQueueGrowing`,
`NatsJetStreamStorageHigh`, `ProducerSpoolActive`.

Tools: `k -n nats exec -it sts/nats -c nats -- sh` or a nats-box with the admin user
(`NATS_URL=nats://admin:<pw>@nats.nats:4222`).

## Lag on a consumer
1. `nats consumer info WM_ALERTS notifier-alert-raise` → pending, ack pending, redelivered.
2. Consumer pods healthy? `k -n watchman get pods -l app.kubernetes.io/name=notifier`; logs for
   repeated nak/timeouts (DB down? provider down?). Scale the consumer if CPU-bound.
3. Ack pending stuck at `max_ack_pending` → a poison message: check DLQ, see below.

## Dead letters
1. `nats stream view WM_DLQ --last 20` — each has original subject + `{error, attempts}`.
2. Fix the cause (bad payload → bug ticket; downstream outage → wait).
3. Replay: gateway `POST /api/v1/admin/dlq/replay` for subjects the gateway may publish; anything
   else with the break-glass `ops` NATS user — see [dlq-replay.md](dlq-replay.md).

## Producers spooling (NATS unreachable, P04)
vision-worker and stream-gateway spool to their PVC and replay on reconnect. Check NATS pods, PVC
space, NetworkPolicy changes. Spool caps are bounded; if a spool is near full, prioritise restoring NATS.

## Storage high
`nats stream report`; per-stream `max_bytes` discards oldest. If WM_EVENTS fills because the
gateway consumer is down for days, fix the consumer first; only then consider raising limits.

## Rebuild streams/consumers (corruption, config drift, immutable field change)
1. Snapshot first: `nats stream backup WM_EVENTS /tmp/wm_events.bak` (repeat for each stream).
2. Delete the broken consumer/stream (admin only): `nats consumer rm` / `nats stream rm`.
3. Recreate declaratively: re-run the bootstrap job
   (`k -n watchman delete job nats-bootstrap; argocd app sync watchman-prod`) — it creates anything missing
   from `infra/nats/streams|consumers|kv` (incl. the notifier KV buckets `KV_WM_NOTIFIER_JOBS|LEASES|STATE`;
   losing them drops pending escalation timers — notifier re-arms from open alerts, dedupe state restarts).
4. Restore data if needed: `nats stream restore /tmp/wm_events.bak`.
5. Consumers restart from their durable positions; duplicates are harmless (idempotent upserts).

## Verify
Pending back to baseline, DLQ not growing, `wm:alert_latency_seconds:p95_5m` normal.
