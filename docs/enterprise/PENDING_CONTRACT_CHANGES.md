# Pending contract changes (apply at integration)

> **Status: RESOLVED (2026-12-02).** Every item below has been folded into the contract of record,
> [`contracts/README.md`](../../contracts/README.md) **v1.1** (decisions R1–R9 are logged in
> [`contracts/RESOLUTIONS-v1.1.md`](../../contracts/RESOLUTIONS-v1.1.md)), the JSON schemas in `contracts/schemas/`,
> `contracts/openapi.yaml`, `infra/nats` and `supabase/migrations`. This file is kept only as history; do not add new
> items here — propose contract changes against `contracts/README.md` instead.

## From database
- Gateway upserts events ON CONFLICT (id, started_at); clamp started_at to [received_at-30d, +5min] (no default partition).
- alerts.dedupe_key unique per tenant; include cooldown bucket.
- stream-gateway reads credentials only via wm.get_camera_credentials().
- Gateway drains storage_purge_queue via Storage API.
- Clients select explicit columns on tables with hidden columns.
- verification_status adds value `unverified` (A01).

## From stream-gateway
1. Move wm.cmd.config.changed and wm.cmd.emergency to a fan-out stream WM_CTRL (WM_CMD is work-queue).
2. Clip request subject becomes wm.cmd.clip.request.<tenant_id>.<camera_id> (sharding).
3. Extra fields: clip.ready {quality_served, coverage_ratio, requested_from, requested_to, created_at}; health.camera {pts_drift_ms, degrade_level}.
4. Gateway persists pts_drift_ms → recorders.clock_offset_ms (V07).
5. Reload kinds: camera, subscription, flags; site/recorder edits published as kind=camera.

## From ai-brain
1. ai-brain is also a producer of wm.alert.ack.<tenant> (assistant acks; inserts alert_acks).
2. Gateway internal endpoint GET /internal/v1/whatsapp/media/{media_id} (Bearer WM_MEDIA_FETCH_TOKEN, X-WM-Tenant-Id); optional chat.inbound.audio_duration_s, audio_mime.
3. vision-worker must send Authorization: Bearer WM_INTERNAL_API_TOKEN to /v1/verify.
4. Seed permissions: assistant:use, event:read, clip:read, camera:read, site:read, alert:read, alert:ack, attendance:read, vehicle:read, report:read.
5. Shared WM_API_KEY_PEPPER; JWT carries tenant_id (or app_metadata.tenant_id); MCP support tokens carry gateway-minted wm_scope.
6. Storage bucket `assistant` (<tenant>/assistant/*.wav); notifier sends audio parts.
7. Gateway owns SOS/உதவி panic; ai-brain replies with safety text only.
8. event_embeddings: one combined en+ta caption per event, model key "provider/model".
9. clip.ready and config.changed consumed via core NATS fan-out (see WM_CTRL proposal).

## From vision-worker
1. Validate against contracts/schemas/event.detected.json once present; allowed rule_id/pack set = vision-worker README rules table.
2. snapshot_key = key in `snapshots` bucket: <tenant>/<site>/<camera>/<yyyy>/<mm>/<dd>/<event_id>.jpg.
3. Add config.changed kind "staff_faces" (also handles "staff", "consent") for P10.
4. DB RPC vision_staff_face_templates(p_tenant_id) → [{staff_id, embedding, consent_active}]; feature_flags rows model_pin:<name> with value for rollback. (Verify names vs supabase/SCHEMA.md.)
5. Emergency scope shape: {type: global|tenant|site|camera, id} (or "type:id").
6. health.service heartbeat: {service, instance, worker_index, status, cameras, spool_bytes, batch_size_limit, at}.
7. Rejected events still published with verification.status="rejected"; gateway must NOT alert on them.
8. Gate ANPR ledger is per-worker volume; open visits lost on resharding (consider gateway-side pairing).

## From infra
1. WM_CMD → interest retention (not work-queue) so config/emergency/clip.ready fan out.
2. NATS backoff first step 1s ⇒ ack_wait 1s; handlers >1s must send in-progress acks, or start backoff at 5s.
3. Services bind to the 13 bootstrap-created durables; per-replica fan-out uses ephemeral ordered consumers.
4. Metrics: gateway wm_alert_delivery_latency_seconds{severity,channel} (30/60s buckets), wm_alert_feedback_total; notifier wm_notify_messages_total, wm_notify_dlq_total, wm_notify_escalations_total, wm_whatsapp_quality_rating; ai-brain channel="whatsapp_voice", tenant_id on cost metric; all services wm_<svc>_http_requests_total{route,method,status}.
5. notifier POST /internal/v1/ops-alerts (Alertmanager webhook, Bearer WM_INTERNAL_TOKEN).
6. web exposes /healthz, /readyz, /metrics.
7. vision-worker reaches stream-gateway-<n>.stream-gateway-headless for its shard.
8. wm_ops.heartbeat + wm_metrics role currently in infra SQL; consider moving to migrations.

## From web (BLOCKING integration gap: 62/88 client calls don't match openapi.yaml)
- Re-point: /admin/feature-flags→/feature-flags, /privacy/requests→/data-requests, /technician/surveys→/site-surveys, /dvrs→/recorders, zone versions→/config-versions.
- Gateway must add: GET /dashboard, GET /admin/overview, POST /recorders/test, POST /recorders/discover, POST /assistant/query (proxy ai-brain), aggregate /notification-settings, /reports/{jewellery,logistics,claims}, POST /admin/dlq/replay, POST/DELETE /admin/impersonations (+ X-WM-View-As read-only), POST /push/subscriptions.
- /me returns tenant names + verticals.
- Tenant selection: X-WM-Tenant-Id header (+ ?tenant_id= on GET) — confirm.
- Gateway OpenAPI response schemas must be fully typed (currently generic objects).
- Realtime publication on alerts + camera_health (DB says done; verify).

## From gateway/notifier
1. WM_CMD interest retention (gateway already creates it so; must match infra bootstrap).
2. cmd.emergency scope = {type, tenant_id, site_id}; + emergency_id, source; actions + unmute, resume_analysis, end_force_escalate, lift_lockdown, panic, end_panic. (vision-worker accepts {type,id} — reconcile.)
3. alert.raise + escalation_policy (inline), flags, site_name, camera_name, push_token; event_id/camera_id nullable; dedupe_key unique per alert.
4. delivery_status enum needs suppressed, opted_out; chat.inbound type interactive + image_media_id.
5. Add alert.ack action "resolve" (currently system user ack).
6. DB: rule ids platform.health.site_back_online, platform.emergency.lockdown, platform.notify.*; fix config_versions FK blocking tenant hard delete; evidence_packs.signature comment (Ed25519 vs HMAC); device-token table (push).
