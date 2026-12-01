# ADR-0004: Supabase as system of record — Supabase Cloud for dev, self-hosted for prod

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Founder, platform engineering

## Context
We need Postgres + auth (MFA, refresh rotation) + object storage + realtime for a multi-tenant SaaS
with strict isolation (P05) and Indian data residency. A solo founder cannot build these pieces.

## Decision
Supabase everywhere. **Dev**: a Supabase Cloud project in ap-south-1 (infra/terraform/supabase-dev)
or the local compose stack / `supabase start`. **Prod**: self-hosted in the office cluster — our
own Postgres StatefulSet (supabase/postgres image + WAL-G PITR to GCS asia-south1) and the community
chart for GoTrue/PostgREST/Realtime/Storage/Studio, storage backed by SeaweedFS. RLS on every
tenant table; services use the service role only from inside the cluster.

## Alternatives Considered
### Supabase Cloud for prod
- **Pros**: managed backups, upgrades.
- **Cons**: event/clip data volume egress from the office; dependency on internet for every write; residency contract.
- **Why not**: processing is in the office (ADR-0001); DB must be next to it.
### Plain Postgres + custom auth
- **Pros**: full control.
- **Cons**: building MFA, sessions, storage signing, realtime ourselves.
- **Why not**: time-to-market and security risk.

## Consequences
### Positive
- Same APIs in dev and prod; RLS is the second line of tenant isolation behind service checks.
### Negative
- We own Postgres operations: backups, upgrades, PITR drills (runbook db-restore-pitr).
### Risks
- Self-hosting drift from Supabase Cloud versions → pin images, test migrations in CI against the same image.
