# Runbooks

Every paging alert links here (`runbook_url`). Format: **Detect → Stabilise (first 15 min) →
Diagnose → Recover → Verify → Communicate → Follow up**. Severity definitions and on-call rules:
[docs/enterprise/operations.md](../enterprise/operations.md).

| Runbook | Covers | Failure modes |
|---|---|---|
| [office-down.md](office-down.md) | whole office unreachable | P01, P02 |
| [isp-failover.md](isp-failover.md) | one ISP down, tunnel flapping | P01 |
| [power-cut.md](power-cut.md) | UPS on battery, graceful shutdown, restart | P02 |
| [db-restore-pitr.md](db-restore-pitr.md) | Postgres down/corrupt, point-in-time restore | P03 |
| [nats-rebuild.md](nats-rebuild.md) | JetStream unhealthy, lag, DLQ, rebuild streams | P03, P04, A06 |
| [dlq-replay.md](dlq-replay.md) | inspect/replay WM_DLQ, `ops` NATS credential | A06, P04, N01 |
| [gpu-node-failure.md](gpu-node-failure.md) | GPU/driver/XID failure, OOM, overflow pool | A07 |
| [ai-provider-outage.md](ai-provider-outage.md) | LLM/VLM provider down, cost runaway | A01, A02 |
| [whatsapp-number-ban.md](whatsapp-number-ban.md) | WhatsApp failures, quality drop, ban | N01, N02 |
| [secret-rotation.md](secret-rotation.md) | scheduled + emergency rotation of every secret | P06, P12 |
| [security-incident.md](security-incident.md) | compromise, ransomware, data leak, CERT-In 6 h report | P05, P06, P12 |
| [mass-dvr-outage.md](mass-dvr-outage.md) | many cameras/sites offline at once | V01, V12 |
| [bad-deploy-rollback.md](bad-deploy-rollback.md) | regression after deploy, model rollback | A08, P13 |
| [customer-onboarding.md](customer-onboarding.md) | new site checklist (survey → shadow → live) | V02, V03, N05 |
| [dvr-hardening-checklist.md](dvr-hardening-checklist.md) | DVR/NVR + port-forward hardening | V02, P05 |

Conventions: `k` = `kubectl`; namespaces `watchman`, `watchman-data`, `watchman-edge`, `nats`,
`monitoring`. Times are IST unless stated. Never paste customer phone numbers, DVR passwords or
tokens into chat/tickets: use tenant/site/camera IDs.
