# supabase/: WatchMAN system of record

PostgreSQL 16 schema, RLS, RBAC, storage, realtime, seed and tests for WatchMAN. It is the same set of migrations for **Supabase Cloud** (dev) and **self-hosted Supabase** (prod, office k3s).

* Machine-readable schema for other services: [`SCHEMA.md`](SCHEMA.md) (generated).
* RBAC model and permission matrix: [`../docs/enterprise/rbac.md`](../docs/enterprise/rbac.md).

## Layout

```
supabase/
  config.toml                 Supabase CLI config (auth: 15-min JWT, refresh rotation, TOTP MFA, signups off)
  migrations/                 forward-only, timestamped, applied in order
    …000100_foundation        extensions (pgcrypto, vector, pg_trgm, btree_gist), schemas, enums, utils (uuid_v7, E.164, GSTIN)
    …000200_tenancy_rbac      dealers, tenants, dealer_tenants, profiles(+auth trigger), sites, permissions, roles, memberships
    …000300_rbac_functions    wm.has_permission & array helpers, anti-escalation triggers
    …000400_secrets           Vault / pgcrypto secret abstraction
    …000500_video_config      recorders, cameras, camera_health(+status log), zones, schedules, escalation/notification policies,
                              rule_definitions, rule_configs, site_connectors, site_surveys, config_versions (P13), credential API
    …000600_events_alerts     partition helpers, events (monthly partitions), event_embeddings (vector 768 + HNSW), search_events(),
                              clips (sha256), evidence_packs, alerts, alert_recipients/deliveries/acks, notifications_inbox
    …000700_staff_integrations staff, staff_consents, staff_face_templates (ciphertext), attendance, integrations, integration_runs,
                              erp_records, vehicles_seen
    …000800_billing           plans, subscriptions(+items), billing_settings, invoices(+lines, GST), payments, commissions
    …000900_platform_ops      audit_logs (partitioned, append-only), api_keys, token_revocations, idempotency_keys, feature_flags,
                              emergency_states, maintenance_windows, ai_provider_configs, ai_usage, conversations, chat_messages
                              (partitioned), incidents, incident_timeline, support_tickets(+comments), reports
    …001000_privacy_retention legal_holds, retention_policies, storage_purge_queue, retention_runs, data_requests,
                              wm.apply_retention(), wm.execute_erasure()
    …001100_rls_policies      RLS + policies on every table, column-level PII/secret hiding, masked views, reveal_phone()
    …001200_reference_rbac    92 permissions, 11 system roles, role matrix (data migration, idempotent)
    …001300_reference_catalog price list (paise), 43-rule catalog, retention / AI routing / feature-flag defaults
    …001400_realtime_storage_ops audit triggers, realtime publication, storage buckets + policies, pg_cron jobs, grants
    …001500_fk_indexes        FK covering indexes (quality gate)
  seed.sql                    dev-only demo tenants (jewellery + logistics, shadow mode)
  scripts/schema_md.sql       generator for SCHEMA.md
  scripts/rbac_matrix.sql     generator for the rbac.md matrix
  tests/
    shim.sql                  TEST ONLY: emulates Supabase roles, auth.*, storage.*, default grants
    helpers.sql, fixtures.sql two-tenant fixture touching every tenant table
    NN_*.test.sql             pgTAP suites
    run.sh                    throw-away PG16 cluster → shim → migrations → seed → tests
```

## Run and test

```bash
# prerequisites (Debian/Ubuntu): postgresql-16, postgresql-16-pgvector, postgresql-16-pgtap
supabase/tests/run.sh                     # all suites (needs no Docker; runs as the postgres OS user when invoked as root)
supabase/tests/run.sh '02_*'              # one suite
supabase/tests/run.sh --emit-schema       # also regenerates supabase/SCHEMA.md
WM_TEST_VERBOSE=1 supabase/tests/run.sh   # print TAP output of passing suites too

# Supabase Cloud (dev)
supabase link --project-ref <ref> && supabase db push          # migrations
supabase db reset --linked                                     # dev only: migrations + seed.sql
# Self-hosted (prod): apply migrations in order, never seed.sql
for f in supabase/migrations/*.sql; do psql "$WM_DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f "$f"; done
```

Latest result: **11 suites, 462 assertions, 0 failures** (PG 16, pgvector 0.6, pgTAP).

## Configuration used by the database

| Setting | Where | Purpose |
|---|---|---|
| `wm.kek` (session GUC) | `set local wm.kek = $WM_DB_KEK` by gateway / stream-gateway, **only when Vault is absent** | Key-encryption key for the pgcrypto secret backend (≥32 chars). Never stored in the DB. |
| `wm.secret_backend` (optional GUC) | session | Force `vault` or `pgcrypto` (default: auto-detect Vault) |
| `billing_settings` row | table (super_admin) | Supplier GSTIN, state code (default 33 = TN), invoice prefix |
| `retention_policies` (tenant_id NULL) | table | Platform defaults; tenant rows override; subscription `retention_days` (30/90/365) drives events/clips/alerts |
| `ai_provider_configs` (tenant_id NULL) | table | Default per-task fallback chains and daily budgets (paise) |
| `feature_flags` | table | Kill switches (`alerts.whatsapp`, `analysis.enabled`, …), with site > tenant > global precedence (`wm.flag_enabled`) |
| pg_cron jobs | created when pg_cron is available | `wm.maintain_partitions()` 01:47 IST, `wm.apply_retention()` 02:13 IST. Without pg_cron, the gateway scheduler must call both daily. |

## Contract notes for services (read this, gateway / notifier / ai-brain / stream-gateway)

* **Service role only from inside the cluster.** It bypasses RLS, so services must still filter by `tenant_id`.
* **events**: upsert with `ON CONFLICT (id, started_at)` (A06). Clamp `started_at` into `[received_at − 30 d, received_at + 5 min]` (V07). Partitions exist from 2 months back to 6 months ahead, and an insert outside that range errors on purpose (no default partition, because events are FK-referenced).
* **alerts**: `dedupe_key` is unique per tenant. Include the cooldown bucket in it (A05). `alert_acks` inserts update `alerts.status` and `events.feedback` by trigger.
* **alert_deliveries**: idempotent on `(alert_id, recipient_user_id, channel, status, attempt)`.
* **camera_health**: upsert one row per camera. A trigger logs transitions to `camera_status_changes` and mirrors status onto `cameras`.
* **Credentials**: write with `wm.set_camera_credentials()` / `wm.set_recorder_credentials()`. A credential change resets `auth_failed` (V02) and bumps `config_version`. stream-gateway reads them with `select * from wm.get_camera_credentials($camera_id)`.
* **Config hot reload**: `cameras/recorders/sites.config_version` and `zones/rule_configs/schedules/escalation_policies.version` increase on every change, and full snapshots go to `config_versions` (P13 rollback).
* **Clips**: `sha256` and `storage_key` are immutable once set (P08). Status `ok`/`partial` requires both.
* **Storage purges**: retention and erasure only enqueue `storage_purge_queue`. The gateway worker must delete through the Storage API and set `done_at`.
* **DPDP**: `data_requests` workflow is `received → verifying (verified_at set) → wm.execute_erasure(id)`, which produces `completed` with `certificate` and `certificate_sha256`, or `on_hold_legal` if a hold applies.
* **Maintenance / emergency**: `wm.in_maintenance(tenant, site, camera, at)` and `wm.active_emergencies(tenant, site)` (service_role). `rule_definitions.verification_default.bypass_maintenance` marks fire/smoke and panic (N06).
* **Budgets**: `wm.ai_spend_today_paise(tenant)` versus `ai_provider_configs.daily_budget_paise` (A02).
* **Semantic search**: `public.search_events(tenant_id, vector(768), limit, from, to, site_ids, camera_ids, min_similarity)` runs as SECURITY INVOKER, so the caller's RLS applies.
* Clients must **select explicit columns** on tables with hidden columns (`cameras`, `recorders`, `integrations`, `ai_provider_configs`, `staff_face_templates`, `api_keys`, `profiles`, `staff`, `alert_recipients`, `conversations`, `data_requests`). Otherwise use `*_directory` views or `phone_masked`.

## Failure-mode coverage

| ID | Where | Test |
|---|---|---|
| P05 cross-tenant leak | RLS on every table, composite `(tenant_id, site_id/camera_id)` FKs, storage prefix policies | `02_rls_isolation_P05` (read/delete per table × tenant/site/anon/dealer; storage; RPC) |
| P06 stolen key / JWT | `api_keys` hash + scopes + TTL + revocation, `token_revocations`, `wm.resolve_api_key` | `09_secrets_billing` |
| P08 evidence tampering | clip sha256 / key immutability, sealed evidence packs immutable, append-only hashed audit log | `04_audit_append_only_P08` |
| P09 DPDP delete | `data_requests` + `wm.execute_erasure` (verify gate, legal-hold exception, certificate) | `06_consent_dpdp_P09_P10` |
| P10 consent withdrawal | trigger deletes templates immediately, manual fallback, audit; consent expiry handled by retention | `06_…`, `05_retention` |
| P11 non-payment | `tenants.status` freezes writes except billing/DPDP/ack (`wm.perm_allowed_when_frozen`) | `03_rbac` |
| P13 bad config | versions + `config_versions` snapshots + polygon validation | `10_ops_controls` |
| P14 time zone | all `timestamptz` UTC, tenant/site/profile `timezone` default Asia/Kolkata, IST day boundaries in budget functions | schema |
| A06 duplicate events | PK `(id, started_at)` upsert, unique delivery receipts | `07_partitions_idempotency_A06` |
| V02 auth failure | `auth_failures`, status reset on credential change | `09_secrets_billing` |
| V07 clock skew | `received_at`, `recorders.clock_offset_ms` | schema |
| N04 / N06 | `notification_policies.quiet_min_severity_passthrough ∈ {high, critical}`, `maintenance_windows.allow_critical`, `wm.in_maintenance` | `10_ops_controls` |
| A02 AI cost | `ai_usage`, budgets, `wm.ai_spend_today_paise` | schema |

## Decisions (ADR-style)

**ADR-DB-01: Multi-tenancy by RLS with array helpers.** *Context:* every table is tenant-scoped, and the web/mobile apps talk to PostgREST directly. *Decision:* policies are built from `wm.tenants_with/sites_with(perm)` arrays evaluated once per statement, plus composite `(tenant_id, site_id)` FKs so a row can never point at another tenant's site or camera. *Alternatives:* per-row `has_permission()` calls (simple, O(rows) function calls); schema-per-tenant (operational burden, no cross-tenant ops view). *Consequences:* fast policies, and the P05 test enumerates tables dynamically so new tables are covered automatically. Membership changes take effect on the next statement.

**ADR-DB-02: Monthly declarative partitions for events / audit_logs / chat_messages.** Time-ordered UUIDv7 ids, PK includes the partition key, BRIN on time. Retention deletes rows per tenant (tiers differ per tenant), while audit partitions are dropped whole after 36 months. `events` has no DEFAULT partition, because FK-referenced rows cannot be moved between partitions. The other two keep a DEFAULT partition, and `ensure_monthly_partitions` rescues rows parked there.

**ADR-DB-03: Secrets.** Supabase Vault is preferred (available on Cloud and self-hosted; the key is outside SQL). The fallback is pgcrypto with a per-session KEK. pgsodium is not used directly because Supabase has deprecated it. Tables store only an opaque secret id. Face templates are encrypted by the application (vision-worker), so plaintext biometrics never reach SQL.

**ADR-DB-04: Reference data in migrations, demo data in seed.sql.** Prod needs roles, permissions, plans and the rule catalog. They are idempotent upserts, which run.sh re-applies to prove it.

**ADR-DB-05: Storage deletions are queued, not done in SQL.** Deleting `storage.objects` rows orphans S3 blobs, so the Storage API is the only deleter.

## Known limitations / needs real infrastructure
* Tested against a local PG16 with a **shim** of Supabase auth/storage/realtime. The real Supabase Vault path (`vault.create_secret`) is implemented but was exercised only by code review, because there is no Vault locally. Run `select wm.secret_backend()` on the project to confirm it is `vault`.
* Realtime delivery of the partitioned `events` table relies on `publish_via_partition_root = true`. Verify on the target Supabase version. Otherwise use Realtime Broadcast from the gateway for events (alerts and camera_health are plain tables).
* HNSW index tuning (`m`, `ef_construction`, `hnsw.ef_search`) is left at defaults. pgvector ≥ 0.8 `iterative_scan` is recommended for filtered search at scale.
* The 0015 FK indexes are created non-concurrently, which is fine on first deploy. On a populated DB use `CREATE INDEX CONCURRENTLY`.
* `config.toml` targets Supabase CLI v2. Validate with `supabase start` (needs Docker, which is not available in this build environment).
* GST e-invoicing (IRN generation) and credit notes are not implemented: the `irn` column is stored only, and issued invoices are immutable.
