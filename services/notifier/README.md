# WatchMAN notifier (Go)

Delivers alerts raised by the gateway over WhatsApp (Cloud API, Tamil/English templates with image header and
✅/🚨/❌ quick-reply buttons), SMS and voice calls (Exotel or Twilio) and push (Expo or FCM HTTP v1), with
escalation chains, quiet hours and digests, per-recipient rate limits, retries, channel fallback, a dead-letter
queue and delivery receipts. Assistant replies (`wm.chat.outbound`) are sent as WhatsApp session messages.

## Architecture

```
cmd/notifier                 composition root (consumers, scheduler loop, /healthz /readyz /metrics on :8081)
templates/catalog.json       en/ta text for every rule + WhatsApp template names (source of truth; gateway copies it)
internal/domain              escalation planning (N03), quiet hours across midnight + digests (N04), 24 h session
                             window (N02), retry backoff and fallback chain WhatsApp → SMS → voice (N01)
internal/engine              HandleRaise / HandleAck / HandleChatInbound / HandleChatOutbound + Tick (job runner)
internal/ports               JobStore, StateStore, Directory, WhatsApp, SMS, Voice, Push, Media, Publisher
internal/adapters/kv         JetStream KV: durable jobs (timers, retries, digests) with leases, dedupe/ack/session state
internal/adapters/whatsapp   Graph API client + error classification (131026 invalid, 131050 opted out, 131047 window, 132xxx template …)
internal/adapters/sms        Exotel (DLT ids) and Twilio SMS + voice (TwiML ta-IN/en-IN), log adapter for dev
internal/adapters/push       Expo push, FCM HTTP v1 (service-account JWT → OAuth token, cached)
internal/adapters/directory  Postgres: opt-out / invalid phone + notification_policies (user > site > tenant), 60 s cache
internal/adapters/storage    signed-URL fetch with size cap + SSRF host allow-list, Supabase storage signing
internal/adapters/natsbus    JetStream consumers (explicit ack, max_deliver 8, backoff, DLQ) and publisher
```

Flow: `wm.alert.raise.*` → schema validation → dedupe on `alert_id` → one durable job per recipient/level
(level 0 now, level N at `created_at + after_s`; force-escalate/lockdown/panic fire all levels now) → the
scheduler (`Tick`, every second, leased per job so replicas never double-send) checks ack state, opt-out,
quiet hours/hourly cap, then sends. Inside the 24 h window WhatsApp gets an interactive message with buttons,
otherwise the approved template (`wm_alert_v1` with uploaded snapshot header, or `wm_alert_text_v1`).
Transient failures retry after 5 s / 30 s / 2 min (or `Retry-After`); then fallback SMS (high+) and voice
(critical); when every channel fails the job is published to `wm.dlq.wm.alert.raise.<tenant>` and an ops
alert is logged + counted (`wm_notify_dlq_total`). Each attempt publishes `wm.alert.delivery.<tenant>`
(`queued`, `sent`, `failed`, `suppressed`, `opted_out`). `wm.alert.ack.*` cancels pending escalations
(`escalate` pulls the next level forward). Timers, retries and digests survive restarts (JetStream KV).

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `WM_ENV`, `WM_HTTP_ADDR`, `WM_LOG_LEVEL` | `prod`, `:8081`, `info` | |
| `WM_NATS_URL`, `WM_NATS_CREDS`, `WM_CONSUMER_PREFIX` | –, –, `notifier` | required; binds durables `notifier-alert-raise`, `-alert-ack`, `-chat-outbound` and KV buckets from infra/nats |
| `WM_NATS_AUTO_CREATE` | `false` | dev/test only: create streams/durables/KV buckets (refused in prod) |
| `WM_INTERNAL_API_TOKEN` | – (required outside dev) | Bearer for `POST /internal/v1/ops-alerts` (R5) |
| `WM_OPS_ONCALL_PHONES`, `WM_OPS_ALERT_TEMPLATE`, `WM_OPS_ALERT_LANGUAGE` | – (required outside dev), `wm_ops_alert`, `en` | Alertmanager → WhatsApp ops on-call (R8) |
| `WM_WHATSAPP_QUALITY_POLL` | `15m` | refresh of `wm_whatsapp_quality_rating` |
| `WM_DATABASE_URL` | – | opt-outs + notification policies (required outside dev) |
| `WM_SUPABASE_URL`, `WM_SUPABASE_SERVICE_ROLE_KEY`, `WM_MEDIA_ALLOWED_HOSTS` | – | media fetch/sign; fetches limited to these hosts |
| `WM_WHATSAPP_API_BASE`, `WM_WHATSAPP_PHONE_NUMBER_ID`, `WM_WHATSAPP_TOKEN` | `https://graph.facebook.com/v21.0`, –, – | |
| `WM_SMS_PROVIDER`, `WM_VOICE_PROVIDER` | `exotel`, `exotel` | `exotel`, `twilio`, `log` (not in prod), `none` |
| `WM_EXOTEL_BASE_URL`, `WM_EXOTEL_SID`, `WM_EXOTEL_API_KEY`, `WM_EXOTEL_API_TOKEN` | `https://api.exotel.com` | |
| `WM_SMS_SENDER_ID`, `WM_SMS_DLT_ENTITY_ID`, `WM_SMS_DLT_TEMPLATE_ID` | – | India DLT registration |
| `WM_EXOTEL_CALLER_ID`, `WM_EXOTEL_FLOW_URL` | – | ExoPhone + ExoML applet reading `CustomField` |
| `WM_TWILIO_BASE_URL`, `WM_TWILIO_ACCOUNT_SID`, `WM_TWILIO_AUTH_TOKEN`, `WM_TWILIO_FROM`, `WM_TWILIO_MESSAGING_SERVICE_SID` | | |
| `WM_PUSH_PROVIDER`, `WM_EXPO_PUSH_URL`, `WM_EXPO_ACCESS_TOKEN`, `WM_FCM_SERVICE_ACCOUNT_JSON` | `expo` | `expo`, `fcm`, `none` |
| `WM_APNS_KEY_P8`, `WM_APNS_KEY_ID`, `WM_APNS_TEAM_ID`, `WM_APNS_TOPIC`, `WM_APNS_ENV` | unset, `production` | APNs token auth (ES256 JWT from the .p8 key, cached 50 min, refreshed once on `ExpiredProviderToken`) over HTTP/2 for `platform=apns`; 410 `Unregistered` / `BadDeviceToken` revoke the subscription |
| `WM_VAPID_PRIVATE_KEY`, `WM_VAPID_PUBLIC_KEY`, `WM_VAPID_SUBJECT` | unset | Web Push (RFC 8030) for `platform=webpush`: VAPID (RFC 8292) + aes128gcm payload encryption (RFC 8291, Go stdlib `crypto/ecdh` + `crypto/hkdf`, tested against the RFC 8291 §5 vectors); 404/410 revoke the subscription. Private key = raw 32-byte P-256 scalar, base64url |

Push honours `notification_policies.min_push_severity`: push jobs below it are dropped with a `suppressed` receipt (`below_min_push_severity`); other channels are unaffected; panic/lockdown bypass it.
| `WM_TICK_INTERVAL`, `WM_JOB_LEASE_TTL`, `WM_WORKERS` | 1s, 60s, 16 | |
| `WM_DRILL_PAGE_SUPPORT` | `false` | v1.2.1: drill alerts (`flags.drill`) also go to WatchMAN support recipients |
| `WM_OTEL_EXPORTER_OTLP_ENDPOINT`, `WM_TRACE_SAMPLE_RATIO`, `WM_SHUTDOWN_TIMEOUT` | –, 0.1, 25s | |

## Run / test

```bash
make test race vet fmt-check     # unit, fake WhatsApp/SMS/push servers, embedded nats-server (KV + e2e)
make run                         # dev: needs a local NATS with JetStream; SMS/voice log only
WM_TEST_DATABASE_URL=postgres://… make it
make docker                      # distroless, non-root
```

## Failure-mode coverage

| ID | Behaviour | Tests |
|---|---|---|
| N01 | retry with backoff, SMS → voice fallback for critical, DLQ + ops alert | `TestN01_RetryBackoffThenSMSAndVoiceFallbackThenDLQ`, `TestTemplateRejectedIsPermanentAndFallsBack`, `TestErrorClassification` |
| N02 | free-form only inside 24 h (inbound messages and WhatsApp button replies open it), templates otherwise; 131047 → template | `TestN02_SessionWindowUsesFreeFormButtons`, `TestResolvedNoticeAndChatOutbound` |
| N03 | level timers (owner → manager → support desk), ack stops, escalate pulls forward, durable across restarts | `TestN03_*`, `TestEscalateActionPullsNextLevel`, `TestJobsSurviveRestart`, `TestDurableTimersSurviveServerRestart`, `TestAlertPipelineOverJetStream` |
| N04 | quiet hours (crossing midnight) hold below-passthrough alerts into a digest sent at quiet end; critical always delivered; hourly cap | `TestN04_QuietHoursDigestAndCriticalAlwaysDelivered`, `TestQuietHours`, `TestPerRecipientRateLimit` |
| N05 | opted-out / invalid numbers never get WhatsApp; `opted_out` receipts; critical goes by SMS | `TestN05_OptedOutRecipientNotMessagedOnWhatsApp` |
| P03 | DB down → last known policy, alerts still sent | `TestP03_DirectoryDownStillDelivers` |

## Contract v1.1

* Push targets come from `push_subscriptions` (Directory), routed by platform (expo, fcm); every active device is notified; tokens the provider reports unregistered are revoked (`TestR3_PushFromSubscriptionsAndResolveStops`, `TestPushTargetsFromSubscriptions`).
* `alert.ack` `resolve` (incl. `via: system`) stops escalation; chat.outbound audio parts come from the `assistant` bucket (tenant-prefixed keys only).
* Fan-out via ephemeral ordered consumers: chat.inbound session window, config.changed (policy cache invalidation).
* R8 metrics: `wm_notify_messages_total{channel,status}`, `wm_notify_dlq_total`, `wm_notify_escalations_total{level}`, `wm_whatsapp_quality_rating`, `wm_notifier_http_requests_total`, `wm_notifier_http_request_duration_seconds` (`TestR5_OpsAlertsRequireInternalTokenAndR8Metrics`).
* `POST /internal/v1/ops-alerts` (`TestOpsAlert*`).

## Backlog features (contracts/additions/notifier.md)

- **BL-06 incidents:** alerts of one site within `WM_INCIDENT_WINDOW` (3m) that share a rule family or a camera form one incident. The incident gets one WhatsApp thread with rate-limited updates and escalates once. One ack acknowledges all its alerts. The notifier publishes `wm.alert.incident.<tenant>`.
- **BL-03 clips:** `wm.cmd.clip.ready` → the clip is sent as a WhatsApp video (ffmpeg transcode when `WM_FFMPEG_PATH` is set, 16 MB cap). It falls back to the snapshot image, then a 24 h link. Outside the session it uses `wm_clip_v1` or `wm_clip_link_v1`.
- **BL-04:** in session, a "More actions" list follows the alert (snooze 30m/2h/today, call, speaker). Outside the session, `WM_WHATSAPP_TEMPLATES_V2` enables the 7-button `wm_alert_v2`. Life-safety rules are never snoozable and always pass quiet hours. `chat.outbound` gains `buttons`, `kind` (selects a template outside the session) and `context_wa_message_id`.
- **BL-05:** `false_alarm` and `real_incident` acks publish `wm.event.feedback.<tenant>` for vision-worker.
- **BL-13:** `alert.raise.deterrence.auto` triggers gateway `deterrence.trigger` (`POST /internal/v1/actions`) for verified high/critical alerts, with a per-site cooldown.

- **v1.2.1 drills:** `flags.drill` alerts get a `DRILL:` / `பயிற்சி:` title. They have no voice calls, no incident grouping and no auto-deterrence, and support is not paged unless `WM_DRILL_PAGE_SUPPORT=true` (`internal/engine/drill.go`).
- **v1.2.1 shipment proof:** `POST /internal/v1/shares/whatsapp` (internal bearer, `Idempotency-Key: share:<id>`) sends template `shipment_proof` (`wm_shipment_proof_v1`). A repeated share id answers `duplicate`. Errors: 400 invalid, 502 provider error, 503 when WhatsApp is not configured (`internal/engine/share.go`).

New templates (en/ta, UTILITY) live in `templates/whatsapp_v2.json`. `templates/catalog.json` is unchanged.

## Known limitations

* WhatsApp templates (`wm_alert_v1`, `wm_alert_text_v1`, `wm_notice_v1`, `wm_digest_v1`, en + ta) must be created and
  approved in Meta Business Manager with the body parameters listed in `templates/catalog.json`.
* Push targets come from `public.push_subscriptions` (Expo, FCM, APNs, Web Push are all delivered). APNs needs the team's
  `.p8` key and Web Push needs a VAPID key pair in production; delivery to real devices has only been tested against fakes.
* The per-recipient hourly cap is tracked per replica.
* Real provider credentials (Meta, Exotel/Twilio, FCM/Expo, APNs, VAPID) are required for end-to-end delivery; tests use fakes.
