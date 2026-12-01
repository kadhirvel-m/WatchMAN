# Architecture Decision Records

Decisions summarised in docs/enterprise/00-blueprint.md §3, recorded in full. New ADRs: copy
[template.md](template.md), next number, PR with the change that implements it.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [0001](0001-central-processing-in-office.md) | Central video processing in the WatchMAN office | accepted | 2026-12-01 |
| [0002](0002-single-dvr-connection-owner.md) | stream-gateway is the single owner of every DVR connection | accepted | 2026-12-01 |
| [0003](0003-nats-jetstream-event-bus.md) | NATS JetStream event bus, at-least-once with idempotent consumers | accepted | 2026-12-01 |
| [0004](0004-supabase-system-of-record.md) | Supabase as system of record: Cloud for dev, self-hosted for prod | accepted | 2026-12-01 |
| [0005](0005-multi-provider-ai-router.md) | Multi-provider AI router, Vertex Gemini asia-south1 default | accepted | 2026-12-01 |
| [0006](0006-permissive-licence-policy.md) | Permissive licences only, enforced in CI | accepted | 2026-12-01 |
| [0007](0007-zero-inbound-ports-cloudflare-tunnel.md) | Zero inbound ports: Cloudflare Tunnel + Access, WireGuard site links | accepted | 2026-12-01 |
| [0008](0008-observability-and-slo-alerting.md) | Observability from day one with SLO burn-rate alerting | accepted | 2026-12-01 |
| [0009](0009-feature-flags-and-kill-switches.md) | Feature flags and kill switches in the DB with short-TTL caches | accepted | 2026-12-01 |
| [0010](0010-language-split.md) | Rust / Go / Python / TypeScript split | accepted | 2026-12-01 |
| [0011](0011-k3s-gitops-canary.md) | k3s + Argo CD GitOps + canary (Rollouts, StatefulSet partition) | accepted | 2026-12-01 |
| [0012](0012-backups-and-secrets.md) | WAL-G PITR + Velero backups; SealedSecrets with SOPS/age | accepted | 2026-12-01 |
