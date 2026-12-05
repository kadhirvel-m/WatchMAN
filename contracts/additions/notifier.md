# notifier contract additions (competitor backlog)

Status: **proposed**. Implemented in `services/notifier` on branch `ui-rebuild`. This file is not part of `contracts/README.md` yet. The gateway, infra and Meta-template owners need to adopt the parts marked **NEEDS** before these features go live.

Every addition is optional and off-safe:

- The existing `templates/catalog.json` is unchanged and stays byte-identical to the gateway copy.
- The new templates live in `services/notifier/templates/whatsapp_v2.json`.
- New capabilities are optional ports. Without them the engine behaves exactly as before.

JSON Schemas live in `contracts/additions/schemas/notifier/`, with `$id` `https://schemas.watchman.in/v1/additions/notifier/<file>`. The feedback payload reuses `schemas/ai-brain/event.feedback.json`, and the gateway action body is a subset of `schemas/ai-brain/gateway.action.request.json`. Engine tests validate every published payload against these schemas (`internal/engine/backlog_test.go`).

Safety rules kept:

- **Life-safety alerts** (rule id contains `fire`, `smoke`, `platform.emergency.`, `man_down`, `fall_detect` or `fight`):
  - always pass quiet hours;
  - are never offered snooze buttons;
  - never join an incident of another family;
  - never wait for the 60 s incident-update throttle.
- **Panic, lockdown and force-escalate alerts** are never grouped.
- **A03:** clip keys and chat media must sit under `<tenant_id>/`. The tenant always comes from the message, never from the content.

| BL | Feature |
|---|---|
| BL-03 | Clip delivered as a WhatsApp video (transcode and size cap, bilingual caption). Falls back to the snapshot image, then a 24 h signed link. Respects the 24 h session rule, using `wm_clip_v1` (video header) outside it. |
| BL-04 | 7-button alert template outside the session. In session, a "More actions" list (snooze 30m/2h/today, call, speaker). Life-safety alerts pass quiet hours. Assistant buttons, kind templates and reply context. |
| BL-05 | `wm.event.feedback.<tenant>` on false-alarm and real-incident acks |
| BL-06 | Incident grouping per site and time window, one WhatsApp thread, one ack acknowledges all, escalation per incident, `wm.alert.incident.<tenant>` |
| BL-13 | Automatic deterrence through gateway `deterrence.trigger` after verification, with a per-site cooldown |

---

## 1. BL-06 incident grouping

**Grouping rule.** An alert joins the site's open incident when all of the following hold:

1. `now - incident.last_at <= WM_INCIDENT_WINDOW` (default 3 min; 0 disables grouping).
2. The incident is not acknowledged.
3. The alert has the same rule family (first two rule-id segments) or the same camera. A life-safety alert only joins its own family.
4. The alert is not panic, lockdown, force-escalate, storm-summary or resolved.

**Primary alert.** The first alert of an incident is planned exactly as before: send, escalation timers and fallbacks. The notifier records the WhatsApp message id of the first message per phone; this is the thread root.

**Later alerts of the same or lower severity** create one coalesced update job per level-0 WhatsApp recipient (`u.<incident>.<user>`):

- In session: an interactive message threaded under the root (`context.message_id`) with one **OK** button (`ACK:<primary alert>`).
- Outside the session: `wm_incident_update_v1`, also threaded.
- Updates are rate-limited to one per `WM_INCIDENT_UPDATE_MIN_GAP` (60 s) per user. Life-safety updates go out at once.
- These alerts do **not** start their own escalation; the incident escalates once, through the primary alert.

**A later alert of higher severity** is delivered and escalated as a full alert in the same thread.

**Ack.** Any ack of any alert in the incident (except `escalate`) does all of the following:

- marks every alert of the incident acknowledged;
- deletes their pending escalation and update jobs;
- publishes `wm.alert.incident.<tenant>` with `status: acknowledged`.

Sibling alerts are acknowledged with action `ack`. Only the alert the user actually labelled carries `false_alarm` or `real_incident`, and only that alert produces feedback.

**State.** Incident state lives in the notifier KV bucket as JSON documents with compare-and-set:

| Key | Contents |
|---|---|
| `doc.inc.<id>` | the incident |
| `doc.inc.open.<tenant>.<site>` | pointer to the open incident |
| `doc.alert.<alert_id>` | alert snapshot, incident id, ack action |
| `doc.event.<event_id>` | alert id, for clip lookup |

The bucket is the existing notifier state bucket. Its TTL should be at least 7 days, the same as dedupe.

## 2. BL-03 clip delivery

The notifier consumes `wm.cmd.clip.ready.<tenant>` (stream WM_CTRL) through an ephemeral ordered consumer on every replica. A shared `FirstSeen(clip:<request_id>)` claim queues delivery exactly once.

**Matching the clip to an alert.** The notifier uses `alert_id` when it is present (an optional addition, `cmd.clip.ready.additions.json`). Otherwise it uses `event_id` and looks up the alert it delivered. Clips for unknown alerts, resolved alerts, alerts already marked **false alarm**, or with `status=failed` are ignored. A key outside `<tenant_id>/` is a permanent error.

**Recipients.** Level-0 WhatsApp recipients of the alert get one `v.<alert>.<user>` job each, threaded under the incident root when grouped.

**Delivery ladder:**

1. **Video.**
   - Sign `storage_bucket` (default `clips`) and `storage_key`, then download at most 8 × the cap.
   - If the clip is not `video/mp4` or is larger than `WM_CLIP_MAX_MB` (16 MB), transcode it with ffmpeg (`WM_FFMPEG_PATH`): H.264 baseline 3.1, AAC mono 64k, faststart, ≤1280 px wide, trimmed to `WM_CLIP_MAX_SECONDS`, bitrate fitted to the cap.
   - Upload it to WhatsApp.
   - In session: a video message with a bilingual caption (recipient language first), e.g. "🎥 Clip: <title> – <site>, <time>" plus the Tamil "🎥 வீடியோ: …".
   - Outside the session: `wm_clip_v1` with a video header and ACK/REAL/FALSE buttons.
2. **Snapshot image.** Session only; outside the session the alert template already carried the snapshot. The alert snapshot is sent with the same caption.
3. **Link.** A 24 h signed URL: text in session, `wm_clip_link_v1` outside.

Transient failures retry with the standard backoff. Permanent failures end in `wm_notify_dlq_total{reason="clip_failed"}`.

## 3. NATS

| Subject | Stream | Direction | Schema | Notes |
|---|---|---|---|---|
| `wm.alert.incident.<tenant>` | WM_ALERTS | publish | `notifier/alert.incident.json` | **New.** Statuses `opened`, `updated`, `acknowledged`. Nats-Msg-Id `<incident>.<status>.<count>`. Consumers: gateway (persist `alerts.incident_id`, app timeline) and ai-brain. |
| `wm.event.feedback.<tenant>` | WM_EVENTS | publish | `ai-brain/event.feedback.json` | **New.** `source: alert_ack`, `via` from the ack. Carries `site_id`, `camera_id`, `event_id`, `rule_id` and `incident_id` from the alert snapshot. `suppressible: false` for life-safety rules. `feedback_id` is uuid5 (namespace `8f0b7a52-3c1d-4e8f-a0b2-6d5e4c3b2a19`, name `<alert>:<user>:<label>:alert_ack`), and is also the Nats-Msg-Id. |
| `wm.cmd.clip.ready.<tenant>` | WM_CTRL | consume (ordered, per replica) | `cmd.clip.ready.json` (+ additions) | BL-03 |
| `wm.alert.raise.<tenant>` | WM_ALERTS | consume | `alert.raise.json` (+ `notifier/alert.raise.additions.json`) | Optional `deterrence` object (BL-13) |
| `wm.chat.outbound.<tenant>` | WM_CHAT | consume | `chat.outbound.json` (+ `ai-brain/chat.outbound.additions.json`) | `buttons`, `kind`, `context_wa_message_id`, `template_params` |

**NEEDS (infra/nats/nats.conf):**

- notifier user `publish` += `wm.alert.incident.>` and `wm.event.feedback.>`.
- notifier user `subscribe` += `wm.cmd.clip.ready.>` (WM_CTRL ordered consumer, same as `wm.cmd.config.changed.>`).
- WM_ALERTS must capture `wm.alert.incident.>`. It already captures `wm.alert.>`; confirm with infra.

## 4. BL-13 automatic deterrence — **NEEDS (gateway)**

**Raise-side contract.** The gateway adds `alert.raise.deterrence = {auto, output_ids[], message_key, cooldown_s}` from the site's deterrence configuration.

**Conditions.** The notifier calls the gateway once per alert (job `t.<alert>`) only when all of these hold:

- `auto` is true, and an output or message is configured;
- `flags.unverified`, `shadow_mode`, `resolved` and `storm_summary` are all false;
- severity is high or critical;
- `FirstSeen(deter:<tenant>:<site>, cooldown)` is free. The cooldown is `cooldown_s`, or `WM_DETERRENCE_COOLDOWN` (2 min) when unset.

**Cancellation.** A `false_alarm` or `resolve` ack that arrives before the job runs cancels it.

**The call:**

```
POST {WM_GATEWAY_URL}/internal/v1/actions
Authorization: Bearer <WM_GATEWAY_ACTION_TOKEN>
X-WM-Tenant-Id: <tenant>
Idempotency-Key: <action_id = uuid5("<alert_id>:deterrence:auto")>
body: notifier/deterrence.trigger.request.json
      (source=system, actor_user_id=null, kind=deterrence.trigger, params.trigger=auto_verified)
```

**Responses:**

| Gateway answer | Notifier behaviour |
|---|---|
| 200 `{status}` | Counted as `wm_notify_messages_total{channel="gateway",status="deterrence_<status>"}` |
| 404, 405, 501 | `unavailable`: the endpoint is not deployed yet; no retry |
| Other 4xx | `rejected` |
| 5xx, 429, transport errors | Retried up to 3 attempts; the cooldown claim is not re-checked on retries |

One-tap deterrence (`TALK:<alert>`) is handled by ai-brain → gateway with `trigger: one_tap`, see ai-brain.md §2.1.

## 5. WhatsApp templates — **NEEDS (Meta approval)**

All templates are category **UTILITY**, submitted in `en` and `ta`. Template quick-reply button *text* is fixed at approval; the payloads below are sent per message. `wm_alert_v2` and `wm_alert_text_v2` are used only when `WM_WHATSAPP_TEMPLATES_V2=true`, and never for life-safety alerts, which keep `wm_alert_v1` without snooze. All other templates are used whenever their feature fires. If a template is rejected or missing, Meta returns error 132001: alert jobs then fall back to SMS/voice as today, and chat jobs go to the DLQ.

| Key | Name | Category | Header | Body params | Quick replies (payloads) |
|---|---|---|---|---|---|
| `alert_v2` | `wm_alert_v2` | UTILITY | image | title, site, camera, time, body | `ACK:<alert>`, `REAL:<alert>`, `FALSE:<alert>`, `SNZ30:<alert>`, `SNZ2H:<alert>`, `SNZDAY:<alert>`, `CALL:<alert>` |
| `alert_text_v2` | `wm_alert_text_v2` | UTILITY | none | title, site, camera, time, body | `ACK:<alert>`, `REAL:<alert>`, `FALSE:<alert>`, `SNZ30:<alert>`, `SNZ2H:<alert>`, `SNZDAY:<alert>`, `CALL:<alert>` |
| `alert_video` | `wm_alert_video_v1` | UTILITY | video | title, site, camera, time, body | `ACK:<alert>`, `REAL:<alert>`, `FALSE:<alert>` |
| `clip` | `wm_clip_v1` | UTILITY | video | title, site, time | `ACK:<alert>`, `REAL:<alert>`, `FALSE:<alert>` |
| `clip_link` | `wm_clip_link_v1` | UTILITY | none | title, site, time, link | — |
| `incident_update` | `wm_incident_update_v1` | UTILITY | none | count, site, summary | `ACK:<alert>` |
| `report` | `wm_report_v1` | UTILITY | image | site, events | — |
| `duty_check` | `wm_duty_check_v1` | UTILITY | none | site, time | `WCHK:<run>` |
| `duty_missed` | `wm_duty_missed_v1` | UTILITY | none | site, time | — |
| `closing_checklist` | `wm_closing_check_v1` | UTILITY | none | site, time | `CLOK:<run>`, `CLISSUE:<run>`, `ARM:<site>` |
| `confirmation` | `wm_confirm_v1` | UTILITY | none | summary | `CONFIRM:<token>`, `CANCEL:<token>` |

#### `wm_alert_v2`

Category UTILITY, header image, languages `en` and `ta`.

```text
[en]
🚨 *{{1}}*
Site: {{2}}
Camera: {{3}}
Time: {{4}}
{{5}}

[ta]
🚨 *{{1}}*
தளம்: {{2}}
கேமரா: {{3}}
நேரம்: {{4}}
{{5}}
```

Footer: en “WatchMAN – reply STOP to opt out”, ta “WatchMAN – நிறுத்த STOP அனுப்பவும்”.

Quick replies: en “✅ OK seen”, ta “✅ பார்த்தேன்”; en “🚨 Real issue”, ta “🚨 உண்மைச் சிக்கல்”; en “❌ False alarm”, ta “❌ தவறான எச்சரிக்கை”; en “🔕 Snooze 30m”, ta “🔕 30 நிமி நிறுத்து”; en “🔕 Snooze 2h”, ta “🔕 2 மணி நிறுத்து”; en “🔕 Snooze today”, ta “🔕 இன்று நிறுத்து”; en “📞 Call”, ta “📞 அழை”.

#### `wm_alert_text_v2`

Category UTILITY, header none, languages `en` and `ta`.

```text
[en]
🚨 *{{1}}*
Site: {{2}}
Camera: {{3}}
Time: {{4}}
{{5}}

[ta]
🚨 *{{1}}*
தளம்: {{2}}
கேமரா: {{3}}
நேரம்: {{4}}
{{5}}
```

Footer: en “WatchMAN – reply STOP to opt out”, ta “WatchMAN – நிறுத்த STOP அனுப்பவும்”.

Quick replies: en “✅ OK seen”, ta “✅ பார்த்தேன்”; en “🚨 Real issue”, ta “🚨 உண்மைச் சிக்கல்”; en “❌ False alarm”, ta “❌ தவறான எச்சரிக்கை”; en “🔕 Snooze 30m”, ta “🔕 30 நிமி நிறுத்து”; en “🔕 Snooze 2h”, ta “🔕 2 மணி நிறுத்து”; en “🔕 Snooze today”, ta “🔕 இன்று நிறுத்து”; en “📞 Call”, ta “📞 அழை”.

#### `wm_alert_video_v1`

Category UTILITY, header video, languages `en` and `ta`.

```text
[en]
🎥 *{{1}}*
Site: {{2}}
Camera: {{3}}
Time: {{4}}
{{5}}

[ta]
🎥 *{{1}}*
தளம்: {{2}}
கேமரா: {{3}}
நேரம்: {{4}}
{{5}}
```

Quick replies: en “✅ OK seen”, ta “✅ பார்த்தேன்”; en “🚨 Real issue”, ta “🚨 உண்மைச் சிக்கல்”; en “❌ False alarm”, ta “❌ தவறான எச்சரிக்கை”.

#### `wm_clip_v1`

Category UTILITY, header video, languages `en` and `ta`.

```text
[en]
🎥 Video clip for *{{1}}* at {{2}} ({{3}}).

[ta]
🎥 *{{1}}* – {{2}} ({{3}}) காணொளி.
```

Quick replies: en “✅ OK seen”, ta “✅ பார்த்தேன்”; en “🚨 Real issue”, ta “🚨 உண்மைச் சிக்கல்”; en “❌ False alarm”, ta “❌ தவறான எச்சரிக்கை”.

#### `wm_clip_link_v1`

Category UTILITY, header none, languages `en` and `ta`.

```text
[en]
🎥 The clip for *{{1}}* at {{2}} ({{3}}) is too large for WhatsApp. Watch it here (link valid 24 h): {{4}}

[ta]
🎥 *{{1}}* – {{2}} ({{3}}) காணொளி WhatsApp-க்கு பெரியது. இங்கே பார்க்கவும் (24 மணி நேரம் செல்லும்): {{4}}
```

#### `wm_incident_update_v1`

Category UTILITY, header none, languages `en` and `ta`.

```text
[en]
➕ {{1}} more alert(s) in the same incident at {{2}}:
{{3}}
One OK acknowledges all.

[ta]
➕ {{2}}-இல் அதே சம்பவத்தில் மேலும் {{1}} எச்சரிக்கை(கள்):
{{3}}
ஒரு சரி அனைத்தையும் ஏற்கும்.
```

Quick replies: en “✅ OK seen”, ta “✅ பார்த்தேன்”.

#### `wm_report_v1`

Category UTILITY, header image, languages `en` and `ta`.

```text
[en]
📊 WatchMAN report for {{1}}: {{2}} events. Reply to see the full summary.

[ta]
📊 {{1}} WatchMAN அறிக்கை: {{2}} நிகழ்வுகள். முழு சுருக்கத்தைப் பார்க்க பதிலளிக்கவும்.
```

#### `wm_duty_check_v1`

Category UTILITY, header none, languages `en` and `ta`.

```text
[en]
🌙 Night check – {{1}} ({{2}}). Please walk around and tap All OK.

[ta]
🌙 இரவு சோதனை – {{1}} ({{2}}). சுற்றிப் பார்த்து எல்லாம் சரி என்பதைத் தட்டவும்.
```

Quick replies: en “✅ All OK”, ta “✅ எல்லாம் சரி”.

#### `wm_duty_missed_v1`

Category UTILITY, header none, languages `en` and `ta`.

```text
[en]
⚠️ {{1}}: the {{2}} check was not answered. Please call the staff on duty.

[ta]
⚠️ {{1}}: {{2}} சோதனைக்கு பதில் இல்லை. பணியில் உள்ளவரை அழைக்கவும்.
```

#### `wm_closing_check_v1`

Category UTILITY, header none, languages `en` and `ta`.

```text
[en]
🔒 Closing checklist – {{1}} ({{2}}): trays in safe, safe locked, cash cleared, staff out, alarm on. Tap when done.

[ta]
🔒 கடை மூடும் சரிபார்ப்பு – {{1}} ({{2}}): தட்டுகள் பெட்டகத்தில், பெட்டகம் பூட்டு, பணம், ஊழியர்கள் வெளியே, அலாரம். முடிந்ததும் தட்டவும்.
```

Quick replies: en “✅ All done”, ta “✅ முடிந்தது”; en “⚠️ Issue”, ta “⚠️ சிக்கல்”; en “🛡️ Arm now”, ta “🛡️ இப்போது ஆர்ம்”.

#### `wm_confirm_v1`

Category UTILITY, header none, languages `en` and `ta`.

```text
[en]
Please confirm: {{1}}

[ta]
உறுதிப்படுத்தவும்: {{1}}
```

Quick replies: en “✅ Yes, do it”, ta “✅ ஆம், செய்”; en “❌ Cancel”, ta “❌ வேண்டாம்”.

**Session-only interactive texts.** These are not templates.

List rows for the BL-04 "More actions" list (≤24 chars):

| Row | en | ta |
|---|---|---|
| `snooze_30m` | Snooze camera 30 min | கேமரா 30 நிமி நிறுத்து |
| `snooze_2h` | Snooze camera 2 hours | கேமரா 2 மணி நிறுத்து |
| `snooze_today` | Snooze type for today | இன்று இந்த வகை வேண்டாம் |
| `call` | Show contacts / call | தொடர்புகள் / அழைப்பு |
| `talkdown` | Warn on speaker | ஸ்பீக்கர் எச்சரிக்கை |

**How `chat.outbound.kind` maps to templates outside the session.** `report` maps to `wm_report_v1`; its image header is the first image part, which is required. `confirmation`, `duty_check`, `duty_missed` and `closing_checklist` map to the templates of the same name. The notifier falls back to the existing `wm_notice_v1` when any of these is true:

- the number of `template_params` differs from the template's parameters;
- a template quick reply has no payload;
- the kind is `assistant` or `control_result`.

## 6. Database

The notifier needs no new tables: its state lives in JetStream KV. The gateway persists `wm.alert.incident` (suggested: `alerts.incident_id uuid null` plus an `alert_incidents(id, tenant_id, site_id, status, opened_at, acked_at, acked_by, ack_action, max_severity)` table, with RLS on `tenant_id`). This is **NEEDS (supabase/gateway)** and optional for delivery.

## 7. Configuration (env)

| Variable | Default | Purpose |
|---|---|---|
| `WM_INCIDENT_WINDOW` | `3m` (0–30m, `0` disables) | BL-06 grouping window |
| `WM_INCIDENT_UPDATE_MIN_GAP` | `1m` (10s–10m) | BL-06 update throttle per user |
| `WM_ALERT_MORE_ACTIONS` | `true` | BL-04 "More actions" list in session |
| `WM_WHATSAPP_TEMPLATES_V2` | `false` | BL-04 7-button templates. Enable after Meta approves `wm_alert_v2` and `wm_alert_text_v2`. |
| `WM_CLIP_MAX_MB` | `16` (1–16) | BL-03 WhatsApp video cap |
| `WM_FFMPEG_PATH` | — | BL-03 transcoder. Unset means only small MP4 clips go as video; the rest fall back to snapshot or link. |
| `WM_CLIP_MAX_SECONDS` | `60` | BL-03 trim |
| `WM_DETERRENCE_COOLDOWN` | `2m` (30s–1h) | BL-13 |
| `WM_GATEWAY_URL` | — | BL-13. Unset disables automatic deterrence. |
| `WM_GATEWAY_ACTION_TOKEN` | — (≥32 chars when the URL is set) | BL-13 |
| `WM_DRILL_PAGE_SUPPORT` | `false` | v1.2.1: drills (`flags.drill`) also reach WatchMAN support recipients |

The container image needs `ffmpeg` when `WM_FFMPEG_PATH` is set. That is a Dockerfile change, **NEEDS (infra)**.

## 8. Known gaps

- `wm_alert_video_v1` (a video header on the alert itself at raise time) is defined but not used. The clip is usually not ready at raise time, so it follows as a threaded clip message (§2).
- Incident update text in session is hard-coded en/ta in `internal/engine/incident.go`, not taken from the catalog.
- The gateway endpoint (§4), the NATS permissions (§3), Meta template approval (§5) and the incident persistence (§6) are owned by other teams.
- An incident keeps at most the last 200 alerts in its document.

## 9. v1.2.1 additions
- **Drills:** an `alert.raise` with `flags.drill = true` is delivered through the normal plan. Titles are prefixed `DRILL: ` / `பயிற்சி: `. Voice calls are dropped (the fallback skips voice too), there is no incident grouping and no automatic deterrence. Recipients flagged `support` are dropped unless `WM_DRILL_PAGE_SUPPORT=true`.
- **Shipment proof:** `POST /internal/v1/shares/whatsapp` (internal bearer, `Idempotency-Key: share:<share_id>`) sends template `shipment_proof` (`wm_shipment_proof_v1`, UTILITY, body `{contact, reference, site, link, expires}`). The expiry is formatted in IST. A repeated `share_id` answers `duplicate`. Errors: 400 invalid, 502 provider error, 503 when WhatsApp is not configured. **NEEDS (Meta approval)** for the template.
