# WatchMAN Service Contracts (source of truth, v1)

Every service MUST conform to these. Change requires updating this file + `contracts/schemas/*.json` + tests in all affected services.

## 0. Conventions
- IDs: UUID (v7 for events/alerts; v4 elsewhere acceptable). Timestamps: RFC3339 UTC with ms (`2026-12-01T18:30:00.123Z`). Money: integer paise (`amount_paise`).
- Every message carries `schema_version` (int, currently 1), `tenant_id`, `trace_id` (W3C traceparent propagated in NATS header `traceparent`).
- JSON field naming: `snake_case`.
- Service ports (container): gateway `8080`, notifier `8081`, stream-gateway `8090`, vision-worker metrics `9100`, ai-brain `8070`, web `3000`. All expose `/healthz` (liveness), `/readyz` (readiness), `/metrics` (Prometheus).
- Env vars prefix `WM_` (e.g. `WM_NATS_URL`, `WM_SUPABASE_URL`, `WM_SUPABASE_SERVICE_ROLE_KEY`, `WM_DATABASE_URL`, `WM_LOG_LEVEL`, `WM_OTEL_EXPORTER_OTLP_ENDPOINT`). Secrets come from env/k8s Secrets only, never files in repo.
- Logs: JSON lines with `ts, level, service, msg, tenant_id?, site_id?, camera_id?, trace_id?`. Never log secrets, DVR passwords, phone numbers in full (mask to last 4), face embeddings.

## 1. NATS JetStream
Streams: `WM_EVENTS` (subjects `wm.event.>`, retention 7d), `WM_ALERTS` (`wm.alert.>`, 7d), `WM_HEALTH` (`wm.health.>`, 2d), `WM_CMD` (`wm.cmd.>`, work-queue), `WM_CHAT` (`wm.chat.>`, 3d), `WM_DLQ` (`wm.dlq.>`, 30d).

| Subject | Producer | Consumers | Payload schema |
|---|---|---|---|
| `wm.event.detected.<tenant_id>` | vision-worker | gateway (persist), ai-brain (caption/embed) | `event.detected.json` |
| `wm.alert.raise.<tenant_id>` | gateway (after persist + policy: severity, cooldown, flags, maintenance) | notifier | `alert.raise.json` |
| `wm.alert.delivery.<tenant_id>` | notifier | gateway (persist status) | `alert.delivery.json` |
| `wm.alert.ack.<tenant_id>` | gateway (from WhatsApp button / web / mobile) | notifier (stop escalation) | `alert.ack.json` |
| `wm.health.camera.<tenant_id>` | stream-gateway | gateway (persist, raise offline/tamper alerts), web realtime | `health.camera.json` |
| `wm.health.service.<service>` | all services | gateway/ops | `health.service.json` |
| `wm.cmd.clip.request` | vision-worker / gateway / ai-brain | stream-gateway | `cmd.clip.request.json` |
| `wm.cmd.clip.ready.<tenant_id>` | stream-gateway | requester(s), gateway | `cmd.clip.ready.json` |
| `wm.cmd.config.changed.<tenant_id>` | gateway | stream-gateway, vision-worker, notifier, ai-brain (hot reload) | `{tenant_id, site_id?, camera_id?, kind:"camera"|"zone"|"rule"|"flags"|"ai_policy"|"notify_policy", version}` |
| `wm.cmd.emergency.<tenant_id or "global">` | gateway | all | `{action:"mute"|"unmute"|"pause_analysis"|"resume_analysis"|"force_escalate"|"lockdown", scope, reason, actor_id, until?}` |
| `wm.chat.inbound.<tenant_id>` | gateway (WhatsApp webhook, verified signature) | ai-brain | `chat.inbound.json` |
| `wm.chat.outbound.<tenant_id>` | ai-brain | notifier (sends WhatsApp session msg) | `chat.outbound.json` |
| `wm.dlq.<origin_subject>` | any consumer after max retries | ops | original msg + `{error, attempts}` |

Consumers: durable, explicit ack, `max_deliver=8`, backoff 1s,5s,15s,30s,60s…, idempotent on message id (`Nats-Msg-Id` = `event_id`/`alert_id`).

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

**alert.raise**: `{schema_version, alert_id, event_id, tenant_id, site_id, camera_id, rule_id, severity, title:{en,ta}, body:{en,ta}, snapshot_url?, clip_url?, recipients:[{user_id, phone_e164, channel:"whatsapp"|"sms"|"voice"|"push", locale:"en"|"ta", escalation_level:int}], escalation_policy_id, dedupe_key, created_at}`

**alert.delivery**: `{alert_id, recipient_user_id, channel, provider_message_id?, status:"queued"|"sent"|"delivered"|"read"|"failed", error?, at}`

**alert.ack**: `{alert_id, user_id, action:"ack"|"false_alarm"|"real_incident"|"escalate", via:"whatsapp"|"web"|"mobile", at, note?}`

**health.camera**: `{tenant_id, site_id, camera_id, status:"online"|"degraded"|"offline"|"tampered"|"auth_failed"|"unreachable", reason?, fps_in, bitrate_kbps, last_frame_at, consecutive_failures, at}`

**cmd.clip.request**: `{request_id, tenant_id, site_id, camera_id, from:"ts", to:"ts", quality:"main"|"sub", reason:"event"|"manual"|"assistant", event_id?, requested_by}` (max 120 s per request).
**cmd.clip.ready**: `{request_id, tenant_id, camera_id, status:"ok"|"partial"|"failed", storage_bucket:"clips", storage_key, duration_s, size_bytes, sha256, error?}` (sha256 = evidence integrity).

**chat.inbound**: `{message_id, tenant_id, user_id?, phone_e164, wa_message_id, type:"text"|"audio"|"button"|"image", text?, audio_media_id?, button_payload?, locale_hint?, received_at}`
**chat.outbound**: `{reply_to, tenant_id, phone_e164, parts:[{type:"text",text}|{type:"video",storage_key,caption}|{type:"image",storage_key,caption}|{type:"audio",storage_key}], locale}`

## 2. stream-gateway internal HTTP (cluster-only, mTLS/NetworkPolicy)
- `GET /v1/cameras/{camera_id}/snapshot.jpg?quality=sub|main`
- `GET /v1/cameras/{camera_id}/mjpeg?fps=1..15&width=` → `multipart/x-mixed-replace` frames, header `X-WM-Frame-Ts` per part
- `POST /v1/clips` (body = cmd.clip.request) → 202 + async `wm.cmd.clip.ready`
- `GET /v1/cameras` status list; `POST /v1/cameras/{id}/reconnect`
- Camera config is loaded from DB (`cameras` table) and refreshed on `wm.cmd.config.changed`.

## 3. ai-brain internal HTTP
- `POST /v1/verify` `{event, frames:[base64 jpeg ≤8], policy}` → `{status, score, reason, provider, model, latency_ms, cost_paise}`
- `POST /v1/assistant/query` `{tenant_id, user_id, text, locale}` → `{answer, parts[]}` (also used by web/mobile chat)
- `GET /v1/providers` health of each provider; `POST /v1/providers/test`
- MCP server (streamable HTTP) at `/mcp`, tools: `search_events`, `summarize_period`, `get_clip`, `camera_status`, `site_overview`, `ack_alert`, `list_alerts` — every tool enforces tenant scope from the auth context.

## 4. Gateway public API
OpenAPI 3.1 at `contracts/openapi.yaml` (owned by gateway, consumed by web/mobile with generated TS client). Base path `/api/v1`. Auth: `Authorization: Bearer <Supabase JWT>` or `X-API-Key` (tenant API keys, hashed). Errors: RFC 9457 problem+json. Pagination: cursor (`?cursor=&limit=`). Idempotency: `Idempotency-Key` header on POST.

## 5. Core DB tables (owned by `supabase/migrations`; all tenant-scoped tables have `tenant_id` + RLS)
`tenants, dealers, dealer_tenants, profiles (1:1 auth.users), roles, permissions, role_permissions, memberships (user, role, scope_type: global|dealer|tenant|site, scope_id), sites, cameras (credentials stored encrypted via pgsodium/vault ref), camera_health, zones (polygon jsonb), rule_definitions (catalog), rule_configs (per site/camera), schedules, events, event_embeddings (pgvector 768), alerts, alert_recipients, alert_deliveries, alert_acks, escalation_policies, notification_policies (quiet hours), clips, staff, staff_consents, staff_face_templates (encrypted), attendance, integrations, integration_runs, erp_records (bills/trips normalised), vehicles_seen (ANPR), plans, subscriptions, invoices, payments, commissions, api_keys, audit_logs (append-only), feature_flags, emergency_states, maintenance_windows, ai_provider_configs, ai_usage, conversations, chat_messages, incidents, incident_timeline, support_tickets, data_requests (DPDP export/delete), retention_policies, notifications_inbox.`
