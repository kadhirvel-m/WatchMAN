# DLQ inspection and replay (`ops` NATS credential)

**Covers:** messages parked in `WM_DLQ` (`wm.dlq.<origin_subject>`) after `max_deliver` 8 /
permanent errors (contracts §1), e.g. a gateway bug rejected `wm.event.detected.*` for an hour, a
notifier provider outage exhausted retries, a schema change broke a consumer. Failure modes A06, P04, N01.
**Alert:** `NatsDlqGrowing` / `wm_notify_dlq_total` rising (dashboard *WatchMAN / NATS JetStream and DLQ*).

## Two replay paths
| Path | Who | Can replay to | Use when |
|---|---|---|---|
| `POST /api/v1/admin/dlq/replay` (gateway, `platform:ops`, MFA, audited) | on-call via web/API | only subjects the **gateway** NATS user may publish (`wm.alert.raise/ack`, `wm.cmd.*`, `wm.chat.inbound`) | the common case: alert/command DLQs |
| `nats` CLI as user **`ops`** (this runbook) | 2 named SREs (break-glass) | **any** `wm.>` subject except `wm.dlq.>` | origins the gateway cannot publish: `wm.event.detected.*`, `wm.health.*`, `wm.alert.delivery.*`, `wm.chat.outbound.*`, `wm.cmd.clip.ready.*` |

The `ops` user (`infra/nats/nats.conf`) may: read `WM_DLQ` (stream info, `MSG.GET`, direct get,
ephemeral consumers, pull/ack the `ops-dlq` durable) and publish to `wm.>`. It may **not**: create,
edit, purge or delete streams/durables (incl. `ops-dlq`), publish into `wm.dlq.>` (no loops), or touch
the notifier KV buckets (`$KV.>`, `KV_WM_NOTIFIER_*`). `infra/nats/test.sh` asserts all of this.

Password: `NATS_OPS_PASSWORD` in Secret `nats/nats-users` (SOPS: `infra/k8s/secrets/<env>.sops.yaml`;
compose: `infra/compose/.env`). It is never mounted into a workload. Rotate after every use outside
an incident and at least every 90 d ([secret-rotation.md](secret-rotation.md)).

## Procedure
1. **Stabilise first.** Fix/roll back the consumer that dead-lettered (replaying into a still-broken
   consumer just refills the DLQ). Check `nats consumer report <stream>` is draining.
2. **Open a session** (from the bastion, never a laptop on customer Wi-Fi):
   ```sh
   k -n nats port-forward svc/nats 4222:4222 &
   export NATS_URL=nats://127.0.0.1:4222 NATS_USER=ops
   read -rs NATS_PASSWORD; export NATS_PASSWORD     # from sops, not from chat
   ```
3. **Inspect** (no side effects):
   ```sh
   nats stream info WM_DLQ
   nats stream subjects WM_DLQ                      # counts per wm.dlq.<origin>
   nats stream get WM_DLQ <seq> --json | jq '.data | @base64d | fromjson | {origin, error, attempts}'
   ```
   The body is `{origin, error, attempts, payload, headers?}`; `payload` is the original message.
4. **Replay one origin** (keeps the original `Nats-Msg-Id`, so a duplicate inside the 2-min window is
   dropped and consumers are idempotent on `event_id`/`alert_id` anyway — A06):
   ```sh
   ORIGIN=wm.event.detected.<tenant_id>; FIRST=<seq>; LAST=<seq>     # range from step 3
   for seq in $(seq "$FIRST" "$LAST"); do
     msg=$(nats stream get WM_DLQ "$seq" --json 2>/dev/null) || continue
     [ "$(jq -r .subject <<<"$msg")" = "wm.dlq.$ORIGIN" ] || continue
     id=$(jq -r '.header["Nats-Msg-Id"][0] // empty' <<<"$msg")
     jq -c '.data | @base64d | fromjson | .payload' <<<"$msg" \
       | nats pub "$ORIGIN" -H "Nats-Msg-Id:${id:-dlq-$seq}" -H "Wm-Replayed-From-Seq:$seq" --force-stdin
   done
   ```
   Replay at most a few hundred messages per batch and watch the target consumer's pending count.
5. **Mark handled:** pull and ack the replayed entries from the `ops-dlq` durable
   (`nats consumer next WM_DLQ ops-dlq --count <n> --ack`). `WM_DLQ` itself is `deny_delete`; entries age
   out after 30 d.
6. **Close:** kill the port-forward, `unset NATS_PASSWORD`, note sequence ranges + origin in the incident.

## Verify
- Target consumer pending back to baseline; `wm_notify_dlq_total` / DLQ growth flat.
- For alerts: rows appear in `alerts` / `alert_deliveries` with the original ids (no duplicates).

## Do not
- Do not replay `wm.dlq.*` subjects or messages whose `error` says *schema invalid* without fixing the
  producer — they will dead-letter again.
- Do not hand the `ops` password to a service or CI job; services use their own least-privilege users.
