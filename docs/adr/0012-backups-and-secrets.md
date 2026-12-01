# ADR-0012: WAL-G PITR + Velero for backups; SealedSecrets with SOPS/age for secrets

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Founder, platform engineering

## Context
Targets: RPO ≤ 15 min, RTO ≤ 1 h, data in India, survive ransomware and office loss. Secrets must be
reviewable in git without being readable, and recoverable if the cluster is lost.

## Decision
- Postgres: WAL-G continuous archiving (`archive_timeout=60s`) + nightly base backup to a CMEK,
  versioned, retention-locked GCS bucket in asia-south1, client-side libsodium encryption; a nightly
  CronJob restores the latest backup and asserts RPO (pg_cron heartbeat age), RLS and RTO.
- Cluster state and evidence volumes: Velero (kopia) to a separate GCS bucket; Postgres PVC excluded.
- Secrets: source of truth `infra/k8s/secrets/<env>.sops.yaml` (SOPS + age, keys held offline by two
  people) → `seal-secrets.sh` → SealedSecrets committed per overlay. The sealed-secrets controller key is
  backed up SOPS-encrypted.

## Alternatives Considered
### pgBackRest
- **Pros**: mature, parallel restore.
- **Cons**: needs a repository host or more config for GCS; similar outcome.
- **Why not**: WAL-G is simpler as a sidecar with GCS; either meets RPO.
### External Secrets + cloud secret manager
- **Pros**: central rotation.
- **Cons**: runtime dependency on internet/cloud for pod starts in the office.
- **Why not**: pods must restart during ISP outages (P01/P02).

## Consequences
### Positive
- Measurable RPO/RTO every night; backups immutable for 7 days against ransomware.
### Negative
- Restore drills and key custody are operational duties (operations.md DR drills).
### Risks
- Loss of age keys = loss of secret sources → two custodians + sealed backup in a bank locker.
