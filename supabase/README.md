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
    …20261202000100_v1_1_enums     contract v1.1: delivery_status + suppressed/opted_out, ack_action + resolve, ack_via + system
    …20261202000200_v1_1_schema    contract v1.1 R6: push_subscriptions, vision_staff_face_templates RPC, model_pin flags,
                              assistant bucket, tenant hard-delete fix, operational-column filtering, evidence HMAC
                              signature check, wm_ops.heartbeat + wm_metrics role, realtime re-assertion
    …20261202000300_reference_v1_1 rule ids site_back_online / lockdown / panic / notify.digest, R6 permission assertion
    …20261202000400_v1_1_integration notification_policies.min_push_severity, emergency_states scope 'camera' (+ camera_id,
                              FK to the camera of that tenant/site, wm.active_emergencies(tenant, site, camera)),
                              emergency_action decision (no end_* values: end = ended_at), rule_aliases + canonicalising
                              triggers on events/rule_configs, rule_definitions.internal, storage bucket 'surveys' + RLS
    …20261202000500_reference_v1_1_gate logistics.gate.plate_seen (info, internal, no alert) + alias logistics.gate.vehicle_movement
    …20261203000100_panel_completion permission camera:manage, dealer_leads (+ RLS, audit, soft delete), PDF bookkeeping
                              (invoices.pdf_sha256 + tenant-prefix check, evidence_packs.pdf_sha256,
                              data_requests.certificate_pdf_key/_sha256), exports/<tenant>/invoices RLS (billing:read),
                              integration_runs.retry_of, tenants.status_override/status_reason/status_changed_* (manual
                              super-admin status the P11 sweep leaves alone)
  seed.sql                    dev-only demo tenants (jewellery + logistics, shadow mode)
  scripts/schema_md.sql       generator for SCHEMA.md
  scripts/rbac_matrix.sql     generator for the rbac.md matrix
  tests/
    shim.sql                  TEST ONLY: emulates Supabase roles, auth.*, storage.*, default grants
    helpers.sql, fixtures.sql two-tenant fixture touching every tenant table
    NN_*.test.sql             pgTAP suites (12_contract_v1_1_R6 covers every R6 item, 13_v1_1_integration the 0019/0020 gaps,
                              14_panel_completion the 0021 additions)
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

Latest result: **13 suites, 571 assertions, 0 failures** (PG 16, pgvector 0.6, pgTAP).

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
* **Maintenance / emergency**: `wm.in_maintenance(tenant, site, camera, at)` and `wm.active_emergencies(tenant, site, camera)` (service_role; camera-scoped rows only when the camera matches). `rule_definitions.verification_default.bypass_maintenance` marks fire/smoke and panic (N06).
* **Budgets**: `wm.ai_spend_today_paise(tenant)` versus `ai_provider_configs.daily_budget_paise` (A02).
* **Semantic search**: `public.search_events(tenant_id, vector(768), limit, from, to, site_ids, camera_ids, min_similarity)` runs as SECURITY INVOKER, so the caller's RLS applies.
* **Contract v1.1 (R6) objects**
  * `alert_deliveries.status` also takes `suppressed` and `opted_out`.
  * `alert_acks.action = 'resolve'` sets `alerts.status = resolved` and `resolved_at/by`, and does not set `acknowledged_*`. Auto-resolve: insert `(action 'resolve', via 'system', user_id null)` as service_role. End users need `alert:manage` to resolve, and they cannot use `via = 'system'`.
  * `push_subscriptions(id, tenant_id, user_id, platform expo|fcm|apns|webpush, token, keys, device_label, app_version, locale, created_at, updated_at, last_seen_at, revoked_at)`. `token` is the Expo/FCM/APNs token or the Web Push endpoint URL, with `keys = {p256dh, auth}` for webpush. RLS lets users touch their own rows only. There is one active row per `(platform, token)`, so the gateway upserts with service_role `on conflict (platform, token) where revoked_at is null`. Set `revoked_at` when the provider reports the token as unregistered.
  * `public.vision_staff_face_templates(p_tenant_id)` (service_role only) returns `(staff_id, embedding, consent_active, template_id, model, key_id, nonce, algo, encrypted, quality_score, enrolled_at)`. **`embedding` is base64 of the app-encrypted ciphertext** (AES-256-GCM by default; decrypt with the key named by `key_id`). It is `null` when consent is not active, or when the staff member is inactive or deleted.
  * Model pins: `feature_flags` rows `key = 'model_pin:<model_name>'` with `value = {"version": "<ver>"}` (enforced by CHECK). A pin applies only while `enabled` and not expired, with site > tenant > global precedence. `wm.model_pin(model, tenant, site)` returns the effective version.
  * Storage bucket `assistant`: `<tenant_id>/assistant/<conversation_id>/<message_id>.<ext>` (audio/images, 20 MB). Services write it. The conversation's user or `conversation:read` holders can read. `snapshots` keys are `<tenant>/<site>/<camera>/<yyyy>/<mm>/<dd>/<event_id>.jpg`.
  * New rule ids: `platform.health.site_back_online` (info), `platform.emergency.lockdown` (critical, bypasses maintenance), `platform.emergency.panic`, `platform.notify.digest` (info). Each has en and ta names.
  * `recorders.clock_offset_ms`: the gateway health consumer writes stream-gateway `pts_drift_ms` here (service_role). Operational columns (`status`, `status_reason`, `last_seen_at`, `last_frame_at`, `auth_failures`, `clock_offset_ms`) on cameras and recorders no longer bump `config_version`, snapshot `config_versions` or write audit rows.
  * `evidence_packs.signature` must be `hmac-sha256:<64 hex>` (HMAC-SHA256 over the canonical manifest, key `signing_key_id`, which is required). Ed25519 (`ed25519:<b64>`) is on the roadmap and already passes the check.
  * **Tenant hard delete** (`delete from tenants`) now cascades. It is blocked only by an active legal hold, or by GST records (`invoices`, `payments`, `commissions` keep ON DELETE RESTRICT on purpose: retain 72 months, offboard with status `cancelled`). Purge the tenant's storage prefix through the Storage API first.
  * `wm_ops.heartbeat` (single row; pg_cron job `wm-ops-heartbeat` upserts it every minute) and the `wm_metrics` LOGIN role (pg_monitor, SELECT on the heartbeat only, `statement_timeout` 10 s) are created by migration. **The `wm_metrics` password is still set by the infra init SQL** (`infra/compose/supabase/watchman.sql`, from `WM_METRICS_PASSWORD`), which only creates the role if missing and sets its password.
  * Realtime: `supabase_realtime` publishes `alerts`, `camera_health`, `events`, `emergency_states` and `notifications_inbox` with `publish_via_partition_root = true`. alerts and camera_health are plain tables, and the flag is needed for the partitioned `events`.
* **v1.1 integration (0019/0020)**
  * `notification_policies.min_push_severity` (enum `severity`, default `info`): push only for alerts at or above it (user row, else site/tenant default). Other channels ignore it.
  * `emergency_states.scope = 'camera'`: `tenant_id`, `site_id` (the camera's site) and `camera_id` are all required; FK `(tenant_id, site_id, camera_id) → cameras`. Existing site RLS applies.
  * `emergency_action` has **no** `end_*` values: an end action (`unmute`, `resume_analysis`, `end_force_escalate`, `lift_lockdown`, `end_panic`) sets `ended_at`/`ended_by` on the active row and is published on `wm.cmd.emergency.*`; the audit log records both transitions.
  * `logistics.gate.plate_seen` is a catalog rule (`info`, `emits_alert = false`, `internal = true`, verification `none`). `rule_aliases` maps `logistics.gate.vehicle_movement → plate_seen`; triggers canonicalise `events.rule_id` (+ `pack`, original id in `attributes.source_rule_id`) and `rule_configs.rule_id`. `wm.canonical_rule_id(text)` resolves aliases. UIs hide `internal` rules.
  * Storage bucket `surveys` (private, 5 MiB, JPEG/PNG/WebP): `<tenant>/<site>/<survey_id>/<file>`; the path must name an existing survey of that tenant/site. Read: `survey:read` on the tenant/site or the assigned technician. Write/delete: `survey:write` holders or the assigned technician, only while the survey is `draft`/`rejected`. The gateway uploads with the service role.
* Clients must **select explicit columns** on tables with hidden columns (`cameras`, `recorders`, `integrations`, `ai_provider_configs`, `staff_face_templates`, `api_keys`, `profiles`, `staff`, `alert_recipients`, `conversations`, `data_requests`). Otherwise use `*_directory` views or `phone_masked`.

## Failure-mode coverage

| ID | Where | Test |
|---|---|---|
| P05 cross-tenant leak | RLS on every table, composite `(tenant_id, site_id/camera_id)` FKs, storage prefix policies | `02_rls_isolation_P05` (read/delete per table × tenant/site/anon/dealer; storage; RPC) |
| P06 stolen key / JWT | `api_keys` hash + scopes + TTL + revocation, `token_revocations`, `wm.resolve_api_key` | `09_secrets_billing` |
| P08 evidence tampering | clip sha256 / key immutability, sealed evidence packs immutable, append-only hashed audit log | `04_audit_append_only_P08` |
| P09 DPDP delete | `data_requests` + `wm.execute_erasure` (verify gate, legal-hold exception, certificate) | `06_consent_dpdp_P09_P10` |
| P10 consent withdrawal | trigger deletes templates immediately, manual fallback, audit; consent expiry handled by retention; RPC withholds ciphertext when consent / staff inactive | `06_…`, `05_retention`, `12_contract_v1_1_R6` |
| P11 non-payment | `tenants.status` freezes writes except billing/DPDP/ack (`wm.perm_allowed_when_frozen`) | `03_rbac` |
| P13 bad config | versions + `config_versions` snapshots + polygon validation; model rollback via `model_pin:*` flags | `10_ops_controls`, `12_contract_v1_1_R6` |
| P14 time zone | all `timestamptz` UTC, tenant/site/profile `timezone` default Asia/Kolkata, IST day boundaries in budget functions | schema |
| A06 duplicate events | PK `(id, started_at)` upsert, unique delivery receipts | `07_partitions_idempotency_A06` |
| V02 auth failure | `auth_failures`, status reset on credential change | `09_secrets_billing` |
| V07 clock skew | `received_at`, `recorders.clock_offset_ms` (service-written, not versioned or audited) | `12_contract_v1_1_R6` |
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
* pg_cron is not available in the local test cluster, so the `wm-ops-heartbeat` job is only scheduled on Supabase. The migration seeds one heartbeat row, so restore-verify sees a row, and the row stays stale until cron runs. On Supabase Cloud, `grant pg_monitor to wm_metrics` may need a superuser; the migration then raises a NOTICE and does not fail.
* Realtime delivery of the partitioned `events` table relies on `publish_via_partition_root = true`. Verify on the target Supabase version. Otherwise use Realtime Broadcast from the gateway for events (alerts and camera_health are plain tables).
* HNSW index tuning (`m`, `ef_construction`, `hnsw.ef_search`) is left at defaults. pgvector ≥ 0.8 `iterative_scan` is recommended for filtered search at scale.
* The 0015 FK indexes are created non-concurrently, which is fine on first deploy. On a populated DB use `CREATE INDEX CONCURRENTLY`.
* `config.toml` targets Supabase CLI v2. Validate with `supabase start` (needs Docker, which is not available in this build environment).
* GST e-invoicing (IRN generation) and credit notes are not implemented: the `irn` column is stored only, and issued invoices are immutable.
