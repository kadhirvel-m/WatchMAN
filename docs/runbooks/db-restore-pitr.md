# Database down / restore with point-in-time recovery (PITR)

**Covers:** P03, corruption, accidental deletes, ransomware recovery. **Targets:** RPO ≤ 15 min,
RTO ≤ 1 h. **Severity:** SEV1 (prod DB unavailable), SEV2 (data loss in one tenant).
**Detect:** `PostgresDown`, `WatchmanReadinessFailing`, `WalArchiveRPOBreached`,
`BackupRestoreVerificationStale`.

## What keeps working while the DB is down (P03)
Vision keeps detecting; events buffer in JetStream (7 d); gateway readiness fails (API 503);
notifier sends alerts from its in-memory config cache. You have time: do not rush a restore if a
restart will do.

## Stabilise
1. `k -n watchman-data get pods`, `k -n watchman-data logs sts/supabase-db -c postgres --tail=200`.
2. Disk full? `k -n watchman-data exec sts/supabase-db -c postgres -- df -h /var/lib/postgresql/data`.
   WAL piling up because archiving fails → check `walg-backup` logs / GCS credentials before anything else.
3. Crash loop after power cut → let crash recovery finish (startupProbe 30 min).

## Point-in-time restore (logical mistake or corruption)
1. Pick the target time (UTC) just before the bad change (audit_logs, Loki).
2. Freeze writers: `k -n watchman scale rollout/gateway rollout/ai-brain deploy/notifier --replicas=0`
   (`kubectl argo rollouts` for Rollouts) and stop the db-migrate hook.
3. Stop the DB: `k -n watchman-data scale sts/supabase-db --replicas=0`. **Keep the old PVC** (rename via a
   new StatefulSet name or snapshot the disk) — never delete evidence.
4. Restore into a fresh PVC with a one-off pod using `ghcr.io/watchman-ai/postgres` and `supabase-db-env`:
   ```
   wal-g backup-list                       # choose the base backup before the target time
   wal-g backup-fetch $PGDATA <backup-name>
   touch $PGDATA/recovery.signal
   cat >> $PGDATA/postgresql.auto.conf <<CONF
   restore_command = 'wal-g wal-fetch %f %p'
   recovery_target_time = '2026-12-01 10:42:00+00'
   recovery_target_action = 'promote'
   CONF
   ```
5. Start it, wait for `pg_is_in_recovery() = false`, run the checks from
   `infra/k8s/images/postgres/restore-verify.sh` (tables readable, RLS on every public table).
6. Point the StatefulSet at the restored PVC, scale to 1, then scale writers back up.
7. Replay: JetStream still holds events since the target time; consumers are idempotent (A06), so
   reset durable consumers to the target time if needed (`nats consumer edit ... --deliver ...` or
   recreate per [nats-rebuild.md](nats-rebuild.md)).

## Full DR (office lost)
Same steps on a cloud VM in asia-south1 (terraform gcp), WAL-G reads the same bucket; then follow
[office-down.md](office-down.md) §extended outage.

## Verify
`pg_up == 1`, archive age < 120 s, gateway ready, alerts flowing, a test tenant can log in,
nightly `backup-verify` job green next morning.

## Communicate
If any tenant lost data (restore point vs incident time), notify affected tenant owners and log the
DPDP breach assessment ([security-incident.md](security-incident.md) if caused by an attacker).
