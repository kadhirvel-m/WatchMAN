# Power cut (UPS on battery, graceful shutdown, restart)

**Covers:** P02. **Severity:** SEV3 on battery with inverter/generator expected; SEV2 if drain starts.
**Detect:** `UPSOnBattery`, `UPSBatteryLow` (NUT exporter), WhatsApp "Office mains power lost"
(upssched → notifier ops endpoint).

## Automatic behaviour (infra/office/nut)
| t | What happens |
|---|---|
| 0 | `on-battery` page |
| +10 min | `early-shed`: vision-worker scaled to 0 (largest load). Events stop; stream-gateway keeps health → offline alerts still work. |
| LOWBATT / FSD | `wm-k3s-graceful-shutdown.sh`: stop ingest → drain notifier → NATS lame duck → Postgres CHECKPOINT + fast stop → k3s-killall → poweroff |
| mains back | BIOS auto power-on → k3s → StatefulSets start → consumers resume from JetStream |

## Operator actions
1. Check inverter/generator start; if the outage is expected to be short, do nothing.
2. If generator unavailable and runtime < 15 min: let the automation run; do not pull plugs.
3. Watch Grafana while on battery: NATS pending, notifier up.

## Restart verification (after power returns)
1. All nodes up: `k get nodes` (Ready).
2. Database: `k -n watchman-data logs sts/supabase-db -c postgres | grep -i "ready to accept"`; WAL-G
   archive resumed (`pg_stat_archiver_last_archive_age` < 120 s).
3. NATS: `k -n nats exec sts/nats -c nats -- nats-server --help >/dev/null`; JetStream healthy
   (`curl nats:8222/healthz?js-enabled-only=true`), streams present (`nats stream ls`).
4. vision-worker replicas restored (power-restored hook sets the saved count); if not:
   `k -n watchman scale sts/vision-worker --replicas=<N>`.
5. Fleet: cameras back online; no `DeadLetterQueueGrowing`.
6. If Postgres did not shut down cleanly it performs crash recovery (startupProbe allows 30 min);
   if it fails → [db-restore-pitr.md](db-restore-pitr.md).

## Follow up
Record runtime achieved vs UPS rating; replace batteries at < 70% of rated runtime (annual test).
