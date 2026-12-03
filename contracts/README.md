# WatchMAN Service Contracts (source of truth, v1.1)

_Last consolidated 2026-12-02: all items from `docs/enterprise/PENDING_CONTRACT_CHANGES.md` are folded in (v1.1)._

Every service MUST conform to these. Change requires updating this file + `contracts/schemas/*.json` + tests in all affected services.
This file is the single source; `RESOLUTIONS-v1.1.md` is kept as the changelog of the v1.1 decisions (R1–R9) that are folded in below.
Payload `schema_version` stays `1`: v1.1 only adds optional fields / enum values (consumers MUST ignore unknown fields).

## 0. Conventions
- IDs: UUID (v7 for events/alerts; v4 elsewhere acceptable). Timestamps: RFC3339 UTC with ms (`2026-12-01T18:30:00.123Z`). Money: integer paise (`amount_paise`).
- Every message carries `schema_version` (int, currently 1), `tenant_id`, `trace_id` (W3C traceparent propagated in NATS header `traceparent`).
- JSON field naming: `snake_case`.
- Service ports (container): gateway `8080`, notifier `8081`, stream-gateway `8090`, vision-worker metrics `9100`, ai-brain `8070`, web `3000`. All expose `/healthz` (liveness), `/readyz` (readiness), `/metrics` (Prometheus).
- Env vars prefix `WM_` (e.g. `WM_NATS_URL`, `WM_SUPABASE_URL`, `WM_SUPABASE_SERVICE_ROLE_KEY`, `WM_DATABASE_URL`, `WM_LOG_LEVEL`, `WM_OTEL_EXPORTER_OTLP_ENDPOINT`). Secrets come from env/k8s Secrets only, never files in repo.
- Logs: JSON lines with `ts, level, service, msg, tenant_id?, site_id?, camera_id?, trace_id?`. Never log secrets, DVR passwords, phone numbers in full (mask to last 4), face embeddings.

## 1. NATS JetStream
Streams (defined only in `infra/nats/streams/*.json`, created by the bootstrap job; services never create streams, durables or KV buckets in prod — dev/test only behind `WM_NATS_AUTO_CREATE=true` with identical config):

| Stream | Subjects | Retention | Max age |
|---|---|---|---|
| `WM_EVENTS` | `wm.event.>` | limits | 7d |
| `WM_ALERTS` | `wm.alert.>` | limits | 7d |
| `WM_HEALTH` | `wm.health.>` | limits | 2d |
| `WM_CMD` | `wm.cmd.clip.request.>` (subject transform appends the stream-gateway partition) | **work-queue** (clip requests only) | 7d |
| `WM_CTRL` | `wm.cmd.config.changed.>`, `wm.cmd.emergency.>`, `wm.cmd.clip.ready.>` | limits (fan-out) | 24h |
| `WM_CHAT` | `wm.chat.>` | limits | 3d |
| `WM_DLQ` | `wm.dlq.>` | limits | 30d |

| Subject | Producer | Consumers | Payload schema |
|---|---|---|---|
| `wm.event.detected.<tenant_id>` | vision-worker | gateway (persist), ai-brain (caption/embed) | `event.detected.json` |
| `wm.alert.raise.<tenant_id>` | gateway (after persist + policy: severity, cooldown, flags, maintenance) | notifier | `alert.raise.json` |
| `wm.alert.delivery.<tenant_id>` | notifier | gateway (persist status) | `alert.delivery.json` |
| `wm.alert.ack.<tenant_id>` | gateway (WhatsApp button / web / mobile / auto-resolve), ai-brain (assistant acks) | notifier (stop escalation) | `alert.ack.json` |
| `wm.health.camera.<tenant_id>` | stream-gateway | gateway (persist, raise offline/tamper alerts), web realtime | `health.camera.json` |
| `wm.health.service.<service>` | all services | gateway/ops | `health.service.json` |
| `wm.cmd.clip.request.<tenant_id>.<camera_id>` | vision-worker / gateway / ai-brain | stream-gateway (owning shard) | `cmd.clip.request.json` |
| `wm.cmd.clip.ready.<tenant_id>` | stream-gateway | requester(s), gateway | `cmd.clip.ready.json` |
| `wm.cmd.config.changed.<tenant_id>` | gateway | stream-gateway, vision-worker, notifier, ai-brain (hot reload) | `cmd.config.changed.json` (kinds below) |
| `wm.cmd.emergency.<tenant_id or "global">` | gateway | all | `cmd.emergency.json` (§1 payloads) |
| `wm.chat.inbound.<tenant_id>` | gateway (WhatsApp webhook, verified signature) | ai-brain | `chat.inbound.json` |
| `wm.chat.outbound.<tenant_id>` | ai-brain | notifier (sends WhatsApp session msg) | `chat.outbound.json` |
| `wm.dlq.<origin_subject>` | any consumer after max retries | ops | original msg + `{error, attempts}` |

Consumers:
- Durable consumers (bootstrap-defined in `infra/nats/consumers/`, services bind by name) exist only where one logical consumer must process each message once: `gateway-events`, `gateway-health-camera`, `gateway-health-service`, `gateway-alert-delivery`, `gateway-clip-ready` (on `WM_CTRL`), `notifier-alert-raise`, `notifier-alert-ack`, `notifier-chat-outbound`, `ai-brain-events`, `ai-brain-chat-inbound`, `ai-brain-clip-ready`, `stream-gateway-clip-request` (per partition), `ops-dlq`.
- Settings: explicit ack, `ack_wait` 30 s, `max_deliver` 8, backoff `5s,15s,30s,60s,120s,300s,600s`, then DLQ (`wm.dlq.<origin_subject>`). NATS applies the first backoff step (5 s) as the effective ack deadline, so handlers send in-progress acks (gateway/notifier every 2 s) while working.
- Per-replica fan-out (config.changed, emergency, chat.inbound session tracking in notifier) uses **ephemeral ordered consumers** with DeliverNew.
- Idempotent on message id (`Nats-Msg-Id` = `event_id`/`alert_id`; duplicate window 2 min).
- KV buckets (defined only in `infra/nats/kv/*.json`, provisioned by the bootstrap job, history 1):

| Bucket | Users | TTL | Purpose |
|---|---|---|---|
| `WM_NOTIFIER_JOBS` | notifier | none | durable escalation timers, retries, digests |
| `WM_NOTIFIER_LEASES` | notifier | = notifier `WM_JOB_LEASE_TTL` (bootstrap `WM_NOTIFIER_LEASE_TTL_S`, default 60 s) | per-job leases so replicas never double-send |
| `WM_NOTIFIER_STATE` | notifier | **8 days** | dedupe / ack / WhatsApp-session state. Dedupe keys live 7 days = `WM_ALERTS` max age, so an `alert.raise` replayed from the stream or the DLQ at any point in its retention is never notified twice; the extra day is slack for clock skew and late DLQ replays |
| `WM_RATELIMIT` | gateway, ai-brain (`WM_RATE_LIMIT_BACKEND=nats`) | 25 h | shared per-principal / per-tenant rate-limit counters across replicas |

- NATS users (`infra/nats/nats.conf`, least privilege, one per service): `gateway`, `notifier`, `stream-gateway`, `vision-worker`, `ai-brain`, plus **`ops`** for DLQ inspection and replay (reads `WM_DLQ` via the `ops-dlq` durable / direct get, may re-publish to any `wm.>` origin subject except `wm.dlq.>`; no stream/consumer admin, no `$KV.>` access; see `docs/runbooks/dlq-replay.md`).

### Payloads (abbreviated; full JSON Schema in `contracts/schemas/`)
**event.detected**
```json
{"schema_version":1,"event_id":"uuidv7","tenant_id":"uuid","site_id":"uuid","camera_id":"uuid",
 "rule_id":"jewellery.counter.tray_out_too_long","pack":"jewellery.counter","severity":"high",
 "started_at":"…","ended_at":"…|null","detected_at":"…",
 "confidence":0.0-1.0,"verification":{"status":"verified|rejected|skipped|pending","provider":"vertex-gemini","model":"…","score":0.0-1.0,"reason":"…"},
 "zone_ids":["uuid"],"objects":[{"track_id":"t1","class":"person","bbox":[x,y,w,h],"score":0.9}],
 "attributes":{"duration_s":312,"plate":"TN01AB1234", "...":"rule-specific"},
 "snapshot_key":"storage path|null","clip_request_id":"uuid|null","trace_id":"…"}
```
bbox normalised 0..1 relative to frame.

Verification semantics (event.detected.verification.status): `verified | skipped | pending` alert normally; **`rejected` never raises an alert** (event stored for training); **`unverified`** (all verifiers failed) raises only when severity ≥ high, with the title prefix `Unverified: ` / `சரிபார்க்கப்படவில்லை: ` and `flags.unverified=true`.
Gate ANPR: vision-worker emits raw sightings `rule_id = logistics.gate.plate_seen` (alias `logistics.gate.vehicle_movement`) with `attributes {plate, direction: entry|exit|unknown, plate_confidence}`; the **gateway** pairs them into `vehicles_seen` visits (DB ledger, survives resharding; debounce 2 min; pairing window `pairing_window_h`, default 72 h) and raises `logistics.gate.detention_exceeded` when dwell > `max_hours` (default 4 h) on exit or from the on-site sweeper.

**alert.raise**: `{schema_version, alert_id, event_id|null, tenant_id, site_id, camera_id|null, rule_id, severity, title:{en,ta}, body:{en,ta}, site_name?, camera_name?, snapshot_url?, clip_url?, recipients:[{user_id, phone_e164?, channel:"whatsapp"|"sms"|"voice"|"push", locale:"en"|"ta", escalation_level:int}], escalation_policy_id|null, escalation_policy:{levels:[{level, after_s, channels[]}]}, flags:{unverified, storm_summary, collapsed_count, lockdown, panic, force_escalate, shadow_mode, resolved}, dedupe_key (unique per alert), created_at}`. Push tokens are **not** carried: the notifier resolves push targets from `push_subscriptions` (active rows of the recipient in the tenant) and revokes tokens the provider reports unregistered.

**alert.delivery**: `{alert_id, recipient_user_id, channel, provider_message_id?, status:"queued"|"sent"|"delivered"|"read"|"failed"|"suppressed"|"opted_out", error?, escalation_level?, attempt?, at}`

**alert.ack**: `{alert_id, user_id, action:"ack"|"false_alarm"|"real_incident"|"escalate"|"resolve", via:"whatsapp"|"web"|"mobile"|"api"|"system", at, note?}`. Auto-resolve (e.g. site back online) = `action:"resolve", via:"system"`, `user_id` = nil UUID (DB `alert_acks.user_id` NULL). ai-brain assistant acks use `via:"whatsapp"`.

**health.camera**: `{tenant_id, site_id, camera_id, status:"online"|"degraded"|"offline"|"tampered"|"auth_failed"|"unreachable", reason?, fps_in, bitrate_kbps, last_frame_at, consecutive_failures, pts_drift_ms?, degrade_level?, recorder_id?, at}`. The gateway persists `pts_drift_ms` into `recorders.clock_offset_ms` (V07; operational column, no config bump).
**health.service**: `{service, instance, version?, status, checks?, worker_index?, cameras?, spool_bytes?, batch_size_limit?, at}`

**cmd.clip.request**: `{request_id, tenant_id, site_id, camera_id, from:"ts", to:"ts", quality:"main"|"sub", reason:"event"|"manual"|"assistant"|"panic"|"evidence", event_id?, requested_by}` (max 120 s per request).
**cmd.clip.ready**: `{request_id, tenant_id, site_id?, camera_id, event_id?, status:"ok"|"partial"|"failed", storage_bucket:"clips", storage_key, started_at?, ended_at?, duration_s, size_bytes, sha256, quality_served?, coverage_ratio?, requested_from?, requested_to?, created_at?, error?}` (sha256 = evidence integrity, immutable once recorded).

**cmd.config.changed** kinds: `camera` (also site / recorder / connector edits), `zone`, `rule`, `flags`, `ai_policy`, `notify_policy`, `schedule`, `maintenance`, `subscription`, `staff`, `staff_faces`, `consent`.

**cmd.emergency**: `{schema_version, emergency_id, tenant_id|null, scope:{type:"global"|"tenant"|"site"|"camera", tenant_id?, site_id?, camera_id?}, action, reason, actor_id, source:"web"|"mobile"|"whatsapp"|"api"|"system", until?, at}`; actions `mute, unmute, pause_analysis, resume_analysis, force_escalate, end_force_escalate, lockdown, lift_lockdown, panic, end_panic`. Consumers also tolerate the legacy `{type,id}` / `"type:id"` scope. The gateway owns the WhatsApp SOS/உதவி panic flow (ai-brain only adds safety text, "call 112").

**chat.inbound**: `{message_id, tenant_id, user_id?, phone_e164, wa_message_id, type:"text"|"audio"|"button"|"image"|"interactive", text?, audio_media_id?, audio_mime?, audio_duration_s?, image_media_id?, interactive_id?, button_payload?, context_wa_message_id?, locale_hint?, received_at}`. Media bytes: `GET /internal/v1/whatsapp/media/{media_id}` on the gateway (§4.2).
**chat.outbound**: `{reply_to, tenant_id, phone_e164, parts:[{type:"text",text}|{type:"video",storage_key,caption?}|{type:"image",storage_key,caption?}|{type:"audio",storage_key,mime?,duration_s?}], locale}`; parts may name `storage_bucket` (defaults video=clips, image=snapshots, audio=`assistant`); keys must start with `<tenant_id>/`.

## 1.1 Internal service authentication (all internal HTTP)
Every internal HTTP API (stream-gateway, ai-brain `/v1/*`, gateway `/internal/*`, notifier `/internal/*`) requires `Authorization: Bearer <WM_INTERNAL_API_TOKEN>` (≥ 32 chars, constant-time compared) in addition to NetworkPolicy. Callers MUST send it (vision-worker → ai-brain verify, gateway → ai-brain assistant, ai-brain → gateway media, gateway → stream-gateway snapshot, Alertmanager → notifier). End-user JWTs are rejected by ai-brain `/v1/*`.
`WM_API_KEY_PEPPER` is shared by gateway and ai-brain. JWT claims: `tenant_id` (or `app_metadata.tenant_id`); support/MCP tokens carry the gateway-minted `wm_scope` claim.

## 2. stream-gateway internal HTTP (cluster-only, mTLS/NetworkPolicy)
StatefulSet; camera ownership = `fnv1a32(lower(camera_id)) % N`; replica `n` is reached at `stream-gateway-<n>.stream-gateway-headless:8090` (vision-worker and gateway use the same function).
- `GET /v1/cameras/{camera_id}/snapshot.jpg?quality=sub|main`
- `GET /v1/cameras/{camera_id}/mjpeg?fps=1..15&width=` → `multipart/x-mixed-replace` frames, header `X-WM-Frame-Ts` per part
- `POST /v1/clips` (body = cmd.clip.request) → 202 + async `wm.cmd.clip.ready`
- `GET /v1/cameras` status list; `POST /v1/cameras/{id}/reconnect`
- Camera config is loaded from DB (`cameras` table) and refreshed on `wm.cmd.config.changed`.

## 3. ai-brain internal HTTP
- `POST /v1/verify` `{event, frames:[base64 jpeg ≤8], policy}` → `{status, score, reason, provider, model, latency_ms, cost_paise}`
- `POST /v1/assistant/query` `{tenant_id, user_id, text?, locale, conversation_id?, site_id?, audio_storage_key?, audio_mime?, audio_duration_s?}` → `{answer, parts[], locale, language, citations[{event_id, ref, at}], refused, cost_paise, conversation_id, transcript}` (`conversation_id` is created when absent and must be sent back to continue the thread; `transcript` is the speech-to-text of a voice note, `null` for text queries) (web/mobile chat via the gateway proxy; voice notes are stored by the gateway in the `assistant` bucket first)
- `GET /v1/providers` health of each provider (admin token); `POST /v1/providers/test` `{provider, capability?, model?}` → `{provider, ok, latency_ms?, error?}` (admin token, or the internal bearer: the gateway proxies it read-only)
- MCP server (streamable HTTP) at `/mcp`, tools: `search_events`, `summarize_period`, `get_clip`, `camera_status`, `site_overview`, `ack_alert`, `list_alerts` — every tool enforces tenant scope from the auth context.

## 4. Gateway public API
OpenAPI 3.1 at `contracts/openapi.yaml` (generated by `services/gateway/cmd/openapi-gen`; consumed by web/mobile with generated TS client). Base path `/api/v1`. Auth: `Authorization: Bearer <Supabase JWT>` or `X-API-Key` (tenant API keys, hashed). Errors: RFC 9457 problem+json. Pagination: cursor (`?cursor=&limit=`). Idempotency: `Idempotency-Key` header on POST. Every response body is fully typed in the spec (no bare objects).
- **Active tenant**: `X-WM-Tenant-Id` header (query `tenant_id` accepted on GET; a conflicting value is 422). Single-tenant users may omit it.
- **Support view-as**: `POST /admin/impersonations` (platform:impersonate, MFA) returns a token sent as `X-WM-View-As`; such sessions are read-only (GET only), confined to the tenant, audited; `DELETE /admin/impersonations/{id}` ends them.

### 4.1 v1.1 additions (web/mobile)
`GET /dashboard`, `GET /admin/overview`, `POST /recorders/test` (TCP + RTSP OPTIONS/DESCRIBE with Basic/Digest; credentials never stored), `POST /recorders/discover` (private subnet ≤ /24 or host list), `POST /assistant/query` (JSON text or multipart voice note ≤ 2 min / 5 MB; proxies ai-brain), `GET|PUT /notification-settings` (flat mobile prefs `{push_enabled, min_push_severity, quiet_hours{enabled,start,end,timezone}, locale}` + own/tenant policies, escalation policies, devices; `scope:"tenant"` needs alert_policy:write), `GET /reports/jewellery|logistics|claims` (`from`,`to` ≤ 93 days), `GET /reports/summary` (also `period=day|week|month`; includes mobile `{date, text, stats, highlights}`), `POST /admin/dlq/replay`, `POST|DELETE /admin/impersonations`, `POST /push/subscriptions` (`{platform: expo|fcm|apns|webpush, token, keys?, locale?, device_id?, os?, app_version?}`; one active row per platform+token), `DELETE /push/subscriptions` (`?token=` or JSON `{token|id}`), `GET /me` (tenants with names/verticals/roles/permissions, sites, roles, permissions, display_name, locale), `GET /emergency` / `POST /emergency` (panic includes `callees[{name, role?, phone_last4?, channel, status}]`, `status`, `clips_requested`).
Mobile: `GET /cameras/{id}/snapshot` (live frame from the owning stream-gateway shard → `snapshots` bucket → 2-min signed URL; camera:live_view, audited), `GET /sites/{id}/health`, `GET /technician/jobs`, `GET /technician/jobs/{id}` (backed by `site_surveys` assigned via `technician_id`), `GET /technician/jobs/{id}/connector` (single-use WireGuard enrollment code, 30 min, hash-only storage, audited) + public `POST /connectors/enroll` (device redeems code with its public key), `POST /site-surveys/photos` (multipart `site_id`, optional `survey_id`, `photo` ≤ 5 MB JPEG/PNG/WebP → private `surveys` bucket `<tenant>/<site>/<survey_id>/<uuid>.<ext>`; without `survey_id` the caller's, else the site's, latest open survey is used; the key is appended to `site_surveys.photo_keys`), `POST|GET /technician/speed-test` (≤ 10 MB).

### 4.2 Gateway internal API (`/internal/*`, Bearer `WM_INTERNAL_API_TOKEN`)
`GET /internal/v1/whatsapp/media/{media_id}` — header `X-WM-Tenant-Id` required; also accepts Bearer `WM_MEDIA_FETCH_TOKEN`. Streams the inbound WhatsApp media (Graph API, SSRF-guarded, size-capped) only if that media id arrived for that tenant (7-day binding); otherwise 404.

### 4.3 Notifier internal API
`POST /internal/v1/ops-alerts` — Alertmanager webhook (v4) → WhatsApp template (`WM_OPS_ALERT_TEMPLATE`) to every `WM_OPS_ONCALL_PHONES` number, SMS fallback, de-duplicated per (fingerprint, status, startsAt) for 24 h; 503 when no on-call could be reached (Alertmanager retries).

### 4.5 v1.2 panel completion (gateway; all typed in `openapi.yaml`, RBAC + tenant scope + audit)
- **Signed URLs** (5 min): `GET /storage/signed-url?bucket=&key=` — the gateway signs with the service role only after mirroring the storage RLS for that bucket (key must start with the caller's `<tenant_id>/`; clips `clip:read`, snapshots `event:read`, evidence `evidence:read` / consents `staff_consent:read`, exports `reports|data_requests|invoices` → `report:read|data_request:read|billing:read`, own `<tenant>/<user_id>/…`; surveys `survey:read`, imports `integration:read`); `GET /alerts/{id}/snapshot-url`. Every grant is an audit row.
- **Generated PDFs** (gateway, dependency-free writer, deterministic, content-addressed `<prefix>/<sha256[:16]>.pdf`, sha256 recorded, idempotent): `GET /invoices/{id}/pdf` (GST tax invoice: supplier/recipient GSTIN, place of supply, SAC, CGST+SGST or IGST, amount in words; `exports/<tenant>/invoices/<id>/…`; `invoices.pdf_sha256`), `GET /evidence-packs/{id}/download` (manifest, item sha256 list, HMAC signature, chain of custody; `evidence/<tenant>[/<site>]/evidence_packs/<id>/…`; `evidence_packs.pdf_sha256`), `GET /data-requests/{id}/certificate` (DPDP certificate with HMAC attestation; `exports/<tenant>/data_requests/<id>/…`; `data_requests.certificate_pdf_key|_sha256`). Response `{url, bucket, storage_key, expires_at, ttl_seconds, sha256, filename, content_type, cached}`.
- `POST /cameras/{id}/reconnect` (`camera:manage`; 1 per camera per 30 s) → owning stream-gateway shard `POST /v1/cameras/{id}/reconnect` with the internal bearer and `X-WM-Tenant-Id`; 202 `{camera_id, status, shard, requested_at}`, 409 when the shard does not run the camera.
- `GET /assistant/conversations?scope=mine|tenant&channel=`, `GET /assistant/conversations/{id}/messages` (own conversations with `assistant:use`; others need `conversation:read`, audited; tool calls hidden, redacted content omitted, media parts re-signed in-tenant only).
- `GET|POST /dealer-leads`, `GET|PATCH|DELETE /dealer-leads/{id}` (`dealer:read|write` at dealer scope; table `dealer_leads`, soft delete).
- `POST /admin/ai-providers/{provider}/test` (`ai_config:manage`, WatchMAN staff) → ai-brain `POST /v1/providers/test`.
- `POST /invoices/{id}/payments` `{method: cash|upi|neft|rtgs|cheque, reference, amount_paise, paid_at, note?}` (`billing:manage`; no overpayment; duplicate method+reference 409; invoice status via `wm.on_payment_change`; P11 refreshed).
- `PATCH /tenants/{id}/status` `{status: active|suspended|read_only|closed, reason}` (super admin, `tenant:suspend`) → `tenant_status` active|paused|read_only|cancelled, `tenants.status_override` (the P11 sweep leaves overridden tenants alone; `active` clears it), owners notified, `wm.cmd.config.changed` kind `subscription`.
- `PATCH /plans/{id}` accepts `retention_days` (30|90|365, `plan:manage`). `GET|PUT /tenants/{id}/retention` `{retention_days, confirm_data_loss?}`: the tenant owner (`tenant:write`) picks a tier ≤ the plan limit (sets `subscriptions.retention_days`; lowering needs `confirm_data_loss`); raw `retention_policies` stay `retention:manage` (platform-only).
- `POST /integration-runs/{id}/retry` (`integration:run`): re-imports the retained source (`imports/<tenant>/<integration>/runs/<run_id>.csv|json`) of a failed/partial run; new run has `trigger=manual`, `retry_of`.
- `GET /admin/system/capacity` (`platform:ops`): Prometheus (`WM_PROMETHEUS_URL`) `DCGM_FI_DEV_GPU_UTIL|FB_USED|FB_FREE|GPU_TEMP`, `jetstream_consumer_num_pending|num_ack_pending`, `jetstream_stream_total_messages{stream_name="WM_DLQ"}`; each panel degrades to `unavailable` independently (3 s query timeout).
- New permission `camera:manage` (tenant_owner, tenant_admin, technician, dealer_admin/agent, ops_engineer, super_admin).

### 4.6 UI v2 and competitor-backlog additions (contract-first, 501 until implemented)
Typed in `openapi.yaml` from `services/gateway/internal/adapters/httpapi/routes_ui2.go` (25 ops: live sessions, recorded playback, rule test-on-clip, analytics aggregates…) and `routes_backlog.go` (74 authenticated ops + 4 public root ops `GET /public/verify/{sha256}`, `POST /public/privacy-requests`, `GET /public/proof/{token}`, `POST /public/live-shares/{token}/session`; each summary ends with its `docs/research/07-backlog.json` id, e.g. `(BL-01)`). The gateway enforces auth, permission and tenant/camera/dealer scope, then answers problem+json **501** (`TestBacklogStubsAuthoriseThen501`). The web mocks (`apps/web/src/mocks/areas/platform*.ts`) implement them for the UI. Full list with screens and per-item backend work (vision-worker, ai-brain, notifier, stream-gateway): `docs/ui-rebuild/SCREENS.md` §6–§7. Implementing one = replace its stub with the real handler and drop the 501 response.

## 4.4 Metrics (names fixed)
Gateway: `wm_alert_delivery_latency_seconds{severity,channel}` (alert created → provider-confirmed delivery; buckets incl. 30, 60), `wm_alert_feedback_total{action,via}`. Notifier: `wm_notify_messages_total{channel,status}`, `wm_notify_dlq_total{reason}`, `wm_notify_escalations_total{level}`, `wm_whatsapp_quality_rating{phone_number_id}` (GREEN=2, YELLOW=1, RED=0). ai-brain: `wm_ai_cost_paise_total{tenant_id,provider,task}`. Every HTTP service: `wm_<svc>_http_requests_total{route,method,status}` and `wm_<svc>_http_request_duration_seconds`.

## 5. Core DB tables (owned by `supabase/migrations`; all tenant-scoped tables have `tenant_id` + RLS)
`tenants, dealers, dealer_tenants, profiles (1:1 auth.users), roles, permissions, role_permissions, memberships (user, role, scope_type: global|dealer|tenant|site, scope_id), sites, cameras (credentials stored encrypted via pgsodium/vault ref), camera_health, zones (polygon jsonb), rule_definitions (catalog), rule_configs (per site/camera), schedules, events, event_embeddings (pgvector 768), alerts, alert_recipients, alert_deliveries, alert_acks, escalation_policies, notification_policies (quiet hours), clips, staff, staff_consents, staff_face_templates (encrypted), attendance, integrations, integration_runs, erp_records (bills/trips normalised), vehicles_seen (ANPR), plans, subscriptions, invoices, payments, commissions, api_keys, audit_logs (append-only), feature_flags, emergency_states, maintenance_windows, ai_provider_configs, ai_usage, conversations, chat_messages, incidents, dealer_leads (v1.2), incident_timeline, support_tickets, data_requests (DPDP export/delete), retention_policies, notifications_inbox, push_subscriptions (v1.1: id, tenant_id, user_id, platform expo|fcm|apns|webpush, token, keys, locale, last_seen_at, revoked_at; RLS own rows).`

Storage buckets (all private; every object key starts with `<tenant_id>/`, enforced by storage RLS and by the services): `clips`, `snapshots` (`<tenant>/<site>/<camera>/<yyyy>/<mm>/<dd>/<event_id>.jpg`; live snapshots `.../live-<ms>.jpg`), `surveys` (`<tenant>/<site>/<survey_id>/<uuid>.<jpg|png|webp>`), `evidence`, `exports`, `imports`, `avatars`, `assistant` (`<tenant>/assistant/<conversation_id|uploads>/<id>.<ext>`). This is the complete list (`supabase/migrations`).
Enums (v1.1): `delivery_status` + `suppressed`, `opted_out`; `ack_action` + `resolve`; `ack_via` + `system`; `verification_status` includes `unverified`. Rule ids added: `platform.health.site_back_online`, `platform.emergency.lockdown`, `platform.emergency.panic`, `platform.notify.digest`. Evidence pack signature = `hmac-sha256:<hex>` (Ed25519 roadmap).
