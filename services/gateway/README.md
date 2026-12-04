# WatchMAN gateway (Go)

Public REST API (`/api/v1`, OpenAPI 3.1 in [`contracts/openapi.yaml`](../../contracts/openapi.yaml)), webhook intake
(WhatsApp, Razorpay, ERP pushes), event and camera-health ingestion from NATS, alert policy, emergency controls,
billing (GST), DPDP workflows and the admin health overview.

## Architecture (hexagonal)

```
cmd/gateway            composition root: config, adapters, consumers, periodic jobs, graceful shutdown
cmd/openapi-gen        writes contracts/openapi.yaml from the route table + resource registry
internal/domain        pure rules: RBAC (scopes global/dealer/tenant/site), alert policy (severity, cooldown,
                       storm A05, maintenance N06, mute/lockdown/force-escalate, P11, shadow), health (V01/V02/V12),
                       zone polygons, GST (CGST/SGST vs IGST), GSTIN checksum, evidence manifest signing (P08)
internal/app           use cases; generic tenant-scoped resource CRUD (registry.go) + specific flows:
                       events.go (A06 idempotent ingest → policy → alert.raise), health.go, alerts.go, emergency.go,
                       whatsapp.go, clips.go, evidence.go, rules.go (validation + versioning/rollback P13),
                       users.go (tenants, dealers, invitations, memberships, custom roles), auth.go (principals,
                       API keys), billing.go (invoices, Razorpay, P11 sweep), privacy.go (DPDP P09, consent P10),
                       integrations.go (ERP CSV/webhook, ANPR gate ledger, e-way bill reconciliation), reports.go,
                       storage_access.go (signed URLs mirroring storage RLS), documents.go (GST invoice / evidence /
                       DPDP certificate PDFs), panel.go (reconnect, assistant history, dealer leads, provider test,
                       manual payments, tenant status, retention tier, run retry, Prometheus capacity)
internal/platform/pdf  dependency-free deterministic PDF 1.4 writer (standard fonts, WinAnsi + Unicode metadata) + Inspect
internal/ports         Store (generic, tenant-scoped), SecretStore, Publisher, ObjectSigner, IdentityProvider, RPC …
internal/adapters      postgres (pgx v5, identifier-whitelisted SQL builder), memory (tests/dev), natsbus
                       (JetStream publisher + durable consumers + DLQ), httpapi (chi), supabase (storage/auth admin),
                       whatsapp (signature + payload parsing), streamgw (snapshot + reconnect on the owning shard),
                       aibrain (assistant + provider test), prometheus (instant queries for the capacity panel)
internal/tables        generated from supabase/migrations (`make gen-tables`): real table/column names, types, defaults
internal/contracts     embedded copy of contracts/schemas; every consumed message is schema-validated
internal/alerttext     en/ta alert text catalog (copy of services/notifier/templates/catalog.json)
```

Request pipeline: request id + trace → security headers → CORS (explicit origins) → per-IP rate limit → timeout →
authentication (Supabase JWT HS256 or JWKS RS256/ES256, or `X-API-Key`) with brute-force lockout → per-principal
rate limit → `Idempotency-Key` replay → handler → RFC 9457 problem+json errors. Every mutation writes an
`audit_logs` row in the same transaction. Tenant isolation is enforced in every SQL statement (the store refuses
queries on tenant tables without a tenant scope) in addition to Supabase RLS; other tenants' objects return 404.

Event pipeline (`wm.event.detected.*`): schema validation → camera/site/tenant ownership check → advisory lock per
camera → `insert … on conflict do nothing` (A06) → ANPR gate ledger + unknown-vehicle check → policy → alert row +
recipients (escalation policy, opt-outs, shadow mode) → `wm.alert.raise.<tenant>` (Nats-Msg-Id = alert_id).
Publishing failures surface to JetStream; redelivery republishes the persisted alert. Permanent errors go to
`wm.dlq.*` immediately, transient ones after `max_deliver=8` with backoff 1s,5s,15s,30s,60s,120s,300s.

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `WM_ENV` | `prod` | `dev` / `staging` / `prod` |
| `WM_HTTP_ADDR` | `:8080` | |
| `WM_STORE` | `postgres` | `memory` only with `WM_ENV=dev` |
| `WM_DATABASE_URL` | – | required with postgres (service connection; RLS is defence in depth) |
| `WM_DB_MAX_CONNS` / `WM_DB_STATEMENT_TIMEOUT` | 20 / 10s | |
| `WM_DB_SECRET_KEK` | – | KEK for the pgcrypto secret backend (`set_config('wm.kek')`); unused with Supabase Vault |
| `WM_DB_MAINTENANCE` | `true` | runs `wm.maintain_partitions()` 6-hourly and `wm.apply_retention()` daily when pg_cron is unavailable; processes `storage_purge_queue` |
| `WM_NATS_URL`, `WM_NATS_CREDS`, `WM_CONSUMER_PREFIX` | –, –, `gateway` | durables `gateway-events`, `-health-camera`, `-health-service`, `-alert-delivery`, `-clip-ready` (WM_CTRL) come from infra/nats |
| `WM_NATS_AUTO_CREATE` | `false` | dev/test only (refused in prod): create streams/durables with the infra/nats config |
| `WM_INTERNAL_API_TOKEN` | – (required outside dev) | Bearer for `/internal/*` (R5) and for calls to ai-brain / stream-gateway |
| `WM_MEDIA_FETCH_TOKEN` | – | extra Bearer accepted by `GET /internal/v1/whatsapp/media/{id}` (R4) |
| `WM_AI_BRAIN_URL` | – | ai-brain base URL for `POST /assistant/query` and `POST /admin/ai-providers/{provider}/test` (internal bearer) |
| `WM_PROMETHEUS_URL` | – | Prometheus HTTP API base (e.g. `http://kube-prometheus-stack-prometheus.monitoring.svc.cluster.local:9090`) for `GET /admin/system/capacity`; unset → the panel reports `unavailable` |
| `WM_STREAM_GATEWAY_URL`, `WM_STREAM_GATEWAY_SHARDS` | –, `1` | template e.g. `http://stream-gateway-{shard}.stream-gateway-headless:8090` (shard = fnv1a32(camera_id) % N) for live snapshots. `WM_STREAM_GATEWAY_SHARDS` is the shared wm-common key (= stream-gateway replicas = NATS bootstrap partitions); legacy `WM_STREAM_GATEWAY_REPLICAS` is still accepted as an alias, and startup fails if both are set and disagree |
| `WM_DEST_DENY_CIDRS`, `WM_DEST_ALLOW_CIDRS` | k3s pod/service + office server/staff/mgmt VLANs + WireGuard tunnel; `10.200.0.0/16` | SSRF policy (`internal/platform/netguard`) for tenant-supplied hosts: recorder probe/discover dial only checked IPs; camera RTSP URL hosts and recorder hosts are validated on create/update. Loopback, link-local/metadata, unspecified, multicast and bare/internal DNS names (`*.svc`, `*.internal`, `*.local`) are always refused. Same defaults as stream-gateway, which re-checks at connect time |
| `WM_WHATSAPP_API_BASE`, `WM_WHATSAPP_TOKEN`, `WM_MEDIA_MAX_BYTES` | Graph v21.0, –, 16 MiB | inbound media download for ai-brain |
| `WM_DETENTION_LIMIT`, `WM_VISIT_PAIR_WINDOW` | `4h`, `72h` | gate visit ledger defaults (rule thresholds `max_hours` / `pairing_window_h` override) |
| `WM_SUPABASE_URL`, `WM_SUPABASE_SERVICE_ROLE_KEY` | – | storage signed URLs, auth invitations |
| `WM_SUPABASE_JWT_SECRET` / `WM_SUPABASE_JWKS_URL` | – | at least one; HS256 secret ≥ 32 bytes |
| `WM_JWT_ISSUER`, `WM_JWT_AUDIENCE`, `WM_JWT_MAX_TTL` | –, `authenticated`, `1h` | P06: tokens with a longer lifetime are rejected |
| `WM_REQUIRE_MFA_PLATFORM` | `true` | P07: WatchMAN staff need `aal2` |
| `WM_API_KEY_PEPPER` | – | ≥ 32 bytes; keys stored as HMAC-SHA256(pepper, key) |
| `WM_EVIDENCE_SIGNING_KEY`, `WM_EVIDENCE_KEY_ID` | –, `v1` | ≥ 32 bytes; evidence manifests + public clip links |
| `WM_WHATSAPP_VERIFY_TOKEN`, `WM_WHATSAPP_APP_SECRET` | – | webhook verification + `X-Hub-Signature-256` |
| `WM_RAZORPAY_WEBHOOK_SECRET` | – | `X-Razorpay-Signature` |
| `WM_RAZORPAY_KEY_ID`, `WM_RAZORPAY_KEY_SECRET`, `WM_RAZORPAY_API_BASE` | –, –, `https://api.razorpay.com/v1` | v1.2.1 payment links (`POST /invoices/{id}/payment-link`, `adapters/razorpay`). Unset: the endpoint answers 503 |
| `WM_NOTIFIER_URL` | – | v1.2.1 notifier internal API (internal bearer) for shipment proof over WhatsApp (`channel: whatsapp`). Unset: `whatsapp.status = unavailable` |
| `WM_DRILL_PAGE_SUPPORT`, `WM_DRILL_ACK_WINDOW` | `false`, `15m` | v1.2.1 drills: whether WatchMAN support is paged, and the ack window within which a drill passes |
| `WM_PUBLIC_BASE_URL` | – | used for clip links in alerts (`/c/{token}`) |
| `WM_CORS_ORIGINS` | – | explicit list (no `*`) |
| `WM_TRUSTED_PROXIES`, `WM_CLIENT_IP_HEADER` | `127.0.0.1/32,::1/128,10.0.0.0/8`, `CF-Connecting-IP` | header honoured only from trusted peers |
| `WM_MAX_BODY_BYTES`, `WM_MAX_UPLOAD_BYTES` | 1 MiB, 20 MiB | |
| `WM_RATE_IP_RPS`/`_BURST`, `WM_RATE_PRINCIPAL_RPS`/`_BURST` | 20/60, 10/40 | per replica unless `WM_RATE_LIMIT_BACKEND=nats` |
| `WM_RATE_LIMIT_BACKEND`, `WM_RATE_LIMIT_KV_BUCKET` | `local`, `WM_RATELIMIT` | `nats`: one token bucket per key across all replicas (GCRA state in JetStream KV, CAS on revision); KV error or > 50 ms falls back to the local limiter for 10 s (`wm_gateway_rate_limit_shared_fallbacks_total`) |
| `WM_AUTH_FAIL_LIMIT`, `WM_AUTH_FAIL_WINDOW`, `WM_AUTH_LOCKOUT` | 10, 5m, 15m | P07 |
| `WM_STORM_THRESHOLD`, `WM_STORM_WINDOW` | 6, 2m | A05 |
| `WM_SUPPORT_USER_IDS` | – | WatchMAN support desk profiles (escalation, shadow mode, V02) |
| `WM_SUPPLIER_STATE_CODE`, `WM_SUPPLIER_GSTIN` | `33`, – | GST place-of-supply logic |
| `WM_SWEEP_INTERVAL` | 30s | emergency auto-expiry, offline sweeper |
| `WM_OTEL_EXPORTER_OTLP_ENDPOINT`, `WM_TRACE_SAMPLE_RATIO` | –, 0.1 | |
| `WM_LOG_LEVEL`, `WM_REQUEST_TIMEOUT`, `WM_SHUTDOWN_TIMEOUT` | info, 30s, 25s | |

Invalid configuration is reported in full at start-up and the process exits.

## Run / test

```bash
make run          # in-memory dev server on :8080 (no external services)
make test         # unit + httptest + embedded nats-server tests
make race vet fmt-check
WM_TEST_DATABASE_URL=postgres://… make it   # against a database with supabase/migrations applied
make gen          # regenerate tables/permissions from migrations, sync schemas + catalog, rebuild openapi.yaml
make docker       # distroless, non-root image
```

## Failure-mode coverage

| ID | Implementation | Tests |
|---|---|---|
| V01 / V12 | health.go + domain/health.go: site_offline after 2 min (all cameras down), cooldown 30 min, auto-resolve + "back online", power/internet text; offline sweeper | `TestV01_V12_SiteOfflineOnceCooldownAndAutoResolve`, `TestHealthEvaluation/test_V01_*`, `TestOfflineSweeperRaisesWithoutNewReports` |
| V02 | auth_failed alert to tenant admin + support once; recorder `auth_failures`; reset on credential change | `TestV02_AuthFailedAlertsAdminAndSupportOnce` |
| A01 | unverified ≥ high still alerts, flagged | `TestAlertPolicy/test_A01_*` |
| A05 | per-rule cooldown + per-camera storm detector → one summary alert, rest collapsed | `TestA05_AlertStormCollapsesIntoSummary`, `TestCooldownCollapsesRepeats` |
| A06 | idempotent event insert, republish on redelivery, JetStream dedupe | `TestA06_*`, `TestEventPipelineOverJetStream` |
| N05 | WhatsApp STOP → opt-out, admins notified, opted-out users routed off WhatsApp; invalid numbers marked from status callbacks | `TestN05_WhatsAppStopOptOutAndChat` |
| N06 | maintenance windows suppress except critical fire/smoke | `TestN06_MaintenanceSuppressesExceptFire` |
| P03 | `/readyz` fails without DB; consumers redeliver | `TestHealthAndSecurityHeaders` |
| P05 | tenant scope in every query, cross-tenant references rejected, 404 for foreign objects | `TestP05_CrossTenantIsolation`, `TestRBACMatrixHTTP`, `TestCRUDScopeAndConstraints` |
| P06 | short JWT TTL enforced, session revoke list, API keys hashed/scoped/expiring/revocable/CIDR | `TestP06_APIKeysScopedHashedExpiring`, `TestRevokedSession`, `TestProblemJSONAndAuthErrors` |
| P07 | per-IP + per-principal rate limits, auth-failure lockout, spoof-proof client IP, MFA for staff | `TestP07_BruteForceLockout`, `TestSpoofedForwardedHeaderIgnoredFromUntrustedPeer`, `TestMFARequiredForPlatformStaff` |
| P08 | clip sha256 immutable, HMAC-signed evidence manifest, verify endpoint | `TestClipsAndP08EvidencePack`, `TestP08_EvidenceManifestSignAndTamper` |
| P09 | DPDP request → verify → erasure (wm.execute_erasure) / export, legal-hold exception, certificate sha256 | `TestP09_DPDPErasureAndLegalHold` |
| P10 | consent withdrawal deletes face templates immediately, attendance → manual, vision notified | `TestP10_ConsentWithdrawalDeletesFaceTemplates` |
| P11 | grace 7 d → read-only (402 on writes) → paused (alerts suppressed), restored on payment | `TestP11_*` |
| P13 | threshold JSON-Schema validation, If-Match versions, config_versions + rollback | `TestP13_RuleConfigValidationVersioningRollback` |
| P14 | UTC storage, Asia/Kolkata rendering and report periods | `TestRender`, `TestReportsSummary` |
| Emergency | mute/pause/force-escalate/lockdown/panic, audited, auto-expiring, SOS/உதவி → panic + 2-min clips | `TestEmergency*`, `TestWhatsAppSOSPanic` |

## Contract v1.1 coverage

| Item | Where | Tests |
|---|---|---|
| R1 streams/durables bound not created, WM_CTRL clip.ready durable, clip.request.<tenant>.<camera>, backoff 5s…600s, in-progress acks, ordered fan-out | `adapters/natsbus`, `cmd/gateway` | `TestR1_*`, `TestDLQReplayRepublishesToOrigin` |
| R2 emergency payload | `app/emergency.go` | `TestR2_EmergencyPayloadShape` |
| R3 rejected never alert, unverified ≥ high + prefix, resolve action (manual + auto via system), suppressed/opted_out receipts, no push_token | `domain/policy.go`, `app/alerting.go`, `app/alerts.go` | `TestR3_*`, `TestPostgresV11` |
| R4 chat fields, internal media endpoint with tenant binding | `app/whatsapp.go`, `adapters/whatsapp/media.go` | `TestR4_*`, `TestR5_InternalAuthAndR4_MediaEndpoint`, `TestMediaClient*` |
| R5 internal bearer on `/internal/*` | `adapters/httpapi/server.go` | `TestR5_*` |
| R7 dashboard, admin overview, recorder test/discover, assistant proxy (text + voice), notification settings, vertical reports, DLQ replay, impersonation, push subscriptions, enriched /me, X-WM-Tenant-Id, typed OpenAPI | `app/v11.go`, `app/mobile.go`, `adapters/httpapi/routes_v11.go`, `respschemas.go` | `TestR7_*`, `TestMobile_*`, `TestR7_ResponsesFullyTyped` |
| R8 `wm_alert_delivery_latency_seconds`, `wm_alert_feedback_total` | `platform/telemetry` | `TestR3_R8_DeliveryStatusesAndLatency` |
| v1.2 panel completion (§4.5): signed URLs (storage RLS mirror, tenant prefix), GST invoice / evidence / DPDP PDFs (content-addressed, sha256 recorded, idempotent), camera reconnect (shard proxy, per-camera rate limit), assistant history, dealer leads, provider test, manual payments, tenant status override vs P11 sweep, plan/tenant retention tier, integration-run retry, Prometheus capacity | `app/storage_access.go`, `app/documents.go`, `app/panel.go`, `adapters/httpapi/routes_panel.go`, `platform/pdf` | `TestPanel_*`, `TestPostgresPanelCompletion`, `TestPDF*`, `TestReconnectContract`, `TestProviderTestProxiesWithInternalBearer`, `TestQueryVectorScalarAndErrors`, `TestStoragePolicyMirrorsBucketRLS`, `TestAmountInWordsIndianSystem` |
| v1.2.1 gap closing: recorder health + persistent poor quality alerts (dedupe, cooldown, auto-resolve), custom.* rule events, drills through the notifier, deterrence results, shipment proof via WhatsApp, Razorpay payment links + webhooks, Tamil PDFs (HarfBuzz shaping, embedded Noto Sans Tamil), `GET|PUT /sites/{id}/arm-state` (ETag/412), `GET /internal/v1/stream-state`, bounded session-touch LRU, platform `config.changed.global` | `app/v121_*.go`, `app/v12_logistics.go`, `app/billing.go`, `adapters/razorpay`, `adapters/notifierclient`, `platform/pdf/tamil.go` | `TestV121_*`, `TestArmStateHTTP`, `TestInternalStreamState`, `TestTamil*`, `TestEvidenceDocumentsRenderTamil`, `TestClient*` (razorpay / notifierclient) |
| R9 plate_seen / vehicle_movement pairing, detention (exit + sweeper), unpaired, pts_drift → recorders.clock_offset_ms | `app/integrations.go`, `app/health.go` | `TestR9_*`, `TestV07_PtsDriftPersistedToRecorder`, `TestPostgresV11` |

## Known limitations

* Rate limits and brute-force counters are per replica (in memory); use Cloudflare WAF rate rules for global limits.
* Generated PDFs use Helvetica/Courier for Latin text. Tamil runs are shaped with HarfBuzz (go-text/typesetting) and drawn with embedded Noto Sans Tamil Regular/Bold (OFL, `platform/pdf/fonts`) as Identity-H CID fonts with ToUnicode + ActualText, so they render and extract correctly. The whole font file is embedded (about 70 KB per weight), not a subset. Other Indic scripts are not supported yet.
* PDFs are signed URLs to stored files; e-invoicing (IRN/QR from the GST IRP) is not integrated — `irn` is printed when present.
* Capacity panel metric names assume dcgm-exporter (`DCGM_FI_DEV_*`) and prometheus-nats-exporter (`jetstream_*`).
* `min_push_severity` (mobile notification prefs) is persisted only once `notification_policies.min_push_severity` exists (requested from supabase/); until then GET returns `info`.
* `POST /recorders/test` does not detect channel count / resolution (needs ONVIF media profile calls); `channels_detected`/`resolution` are null.
* DLQ replay publishes to the origin subject with the gateway's NATS user: infra must allow those subjects (or ops runs replay with an ops credential).
* `GET /reports/summary` aggregates in the service (bounded to 100k rows per period); move to SQL views for very large tenants.
* Integration tests require a Postgres with the Supabase `auth`/`storage` schemas (or shims) and the migrations applied.
