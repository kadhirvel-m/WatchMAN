# Contract v1.1: binding resolutions (supersede README.md where they conflict)

> Changelog only: every resolution below is folded into `contracts/README.md` (the single source of truth, v1.1).

Decided by the orchestrator after all builders reported (see docs/enterprise/PENDING_CONTRACT_CHANGES.md). Every service MUST conform.

## R1. NATS streams
- `WM_CMD` (subjects `wm.cmd.clip.request.>`): **work-queue**. Clip requests only.
- **New `WM_CTRL`** (subjects `wm.cmd.config.changed.>`, `wm.cmd.emergency.>`, `wm.cmd.clip.ready.>`): **limits retention, max_age 24h**. Fan-out stream. Per-replica consumers are **ephemeral ordered consumers** (DeliverNew). Durable consumers are used only where one logical consumer must process each message once (gateway persisting clip.ready uses durable `gateway-clip-ready`).
- Clip request subject: **`wm.cmd.clip.request.<tenant_id>.<camera_id>`**.
- Consumer `ack_wait` = 30 s. Backoff = `5s,15s,30s,60s,120s,300s,600s` (max_deliver 8). Handlers expected to exceed 10 s send in-progress acks.
- Producers: ai-brain is ALSO a producer of `wm.alert.ack.<tenant>`.
- The infra bootstrap (`infra/nats/`) is the single source of stream and durable definitions. Services must not create streams in prod (dev may, behind `WM_NATS_AUTO_CREATE=true`, with identical config).

## R2. Emergency payload (`cmd.emergency`)
`{schema_version, emergency_id, tenant_id|null, scope:{type:"global"|"tenant"|"site"|"camera", tenant_id?, site_id?, camera_id?}, action, reason, actor_id, source:"web"|"mobile"|"whatsapp"|"api"|"system", until?, at}`
Actions: `mute, unmute, pause_analysis, resume_analysis, force_escalate, end_force_escalate, lockdown, lift_lockdown, panic, end_panic`.
vision-worker and stream-gateway accept this shape (the legacy `{type,id}` and `"type:id"` shapes are also tolerated).

## R3. Alerts
- `alert.raise` adds: `escalation_policy` (inline levels), `flags`, `site_name`, `camera_name`; `event_id` and `camera_id` nullable; `dedupe_key` unique per alert. Push tokens are resolved by the notifier from `push_subscriptions`, not carried in the payload (remove `push_token` from alert.raise).
- `alert.delivery.status` adds `suppressed`, `opted_out` (DB enum extended).
- `alert.ack.action` adds `resolve` (auto-resolve uses `resolve` with `via:"system"`).
- **Events with `verification.status="rejected"` never raise alerts** (stored for training). `unverified` = all verifiers failed. Raise only if severity ≥ high, with a title prefix "Unverified".

## R4. Chat
`chat.inbound.type` adds `interactive`; adds optional `image_media_id`, `audio_duration_s`, `audio_mime`. `chat.outbound.parts` supports `audio` (bucket `assistant`).
Gateway internal endpoint for media: `GET /internal/v1/whatsapp/media/{media_id}` (Bearer `WM_MEDIA_FETCH_TOKEN`, header `X-WM-Tenant-Id`).
The gateway owns the SOS/உதவி panic flow. ai-brain only adds safety text ("call 112").

## R5. Internal auth
- All internal HTTP (stream-gateway, ai-brain `/v1/*`, gateway `/internal/*`, notifier `/internal/*`) requires `Authorization: Bearer <WM_INTERNAL_API_TOKEN>`. Callers MUST send it (vision-worker → ai-brain verify, ai-brain → gateway media, Alertmanager → notifier).
- `WM_API_KEY_PEPPER` is shared by gateway and ai-brain.
- JWT claims: `tenant_id` (or `app_metadata.tenant_id`); support/MCP tokens carry the gateway-minted `wm_scope` claim.

## R6. Database additions (owned by supabase/)
- Enum `delivery_status` + `suppressed`, `opted_out`. Enum for ack action + `resolve` if enum-typed.
- Table `push_subscriptions` (id, tenant_id, user_id, platform `expo|fcm|apns|webpush`, token/endpoint, keys jsonb, locale, created_at, last_seen_at, revoked_at), with RLS (own rows).
- Rule ids: `platform.health.site_back_online`, `platform.emergency.lockdown`, `platform.emergency.panic`, `platform.notify.digest`.
- Permissions: `assistant:use, event:read, clip:read, camera:read, site:read, alert:read, alert:ack, attendance:read, vehicle:read, report:read` (map onto existing keys if equivalent ones exist; list the mapping in rbac.md).
- RPC `public.vision_staff_face_templates(p_tenant_id uuid)` (service_role only) → `(staff_id, embedding, consent_active)`.
- `feature_flags` convention `model_pin:<model_name>` → `value` jsonb `{version}`.
- Storage bucket `assistant` (`<tenant_id>/assistant/...`), with path layout documented for `snapshots` = `<tenant>/<site>/<camera>/<yyyy>/<mm>/<dd>/<event_id>.jpg`.
- Fix the `config_versions` FK that blocks hard tenant deletion (ON DELETE CASCADE for tenant-owned rows).
- `evidence_packs.signature`: **HMAC-SHA256** (comment fixed). Ed25519 is on the roadmap.
- Move `wm_ops.heartbeat` and the `wm_metrics` role into migrations (from infra SQL).
- Persist stream-gateway `pts_drift_ms` → `recorders.clock_offset_ms` (gateway health consumer).

## R7. Gateway API additions for web/mobile
`GET /dashboard`, `GET /admin/overview`, `POST /recorders/test`, `POST /recorders/discover`, `POST /assistant/query` (proxies ai-brain), `GET|PUT /notification-settings` (aggregate), `GET /reports/jewellery|logistics|claims`, `POST /admin/dlq/replay`, `POST|DELETE /admin/impersonations` (read-only `X-WM-View-As`), `POST|DELETE /push/subscriptions`, `/me` includes tenant names + verticals + permissions. Active tenant = **`X-WM-Tenant-Id` header** (query `tenant_id` accepted on GET). OpenAPI response bodies must be fully typed (no bare `object`).

## R8. Metrics (names fixed)
`wm_alert_delivery_latency_seconds{severity,channel}` (gateway, buckets incl. 30, 60), `wm_alert_feedback_total`, `wm_notify_messages_total`, `wm_notify_dlq_total`, `wm_notify_escalations_total`, `wm_whatsapp_quality_rating`, `wm_ai_cost_paise_total{tenant_id,provider,task}`, and on every HTTP service `wm_<svc>_http_requests_total{route,method,status}` + `wm_<svc>_http_request_duration_seconds`. Notifier adds `POST /internal/v1/ops-alerts` (Alertmanager webhook). Web exposes `/healthz`, `/readyz`, `/metrics` (already done).

## R9. Sharding
stream-gateway is a StatefulSet. Camera ownership = `fnv1a(camera_id) % N`. vision-worker uses the same function and reaches `stream-gateway-<n>.stream-gateway-headless:8090`. The gate ANPR visit ledger moves to the **gateway** (DB `vehicles_seen` pairing), so vision-worker emits raw plate sightings (`logistics.gate.plate_seen`), and the gateway pairs entry/exit and computes detention.
