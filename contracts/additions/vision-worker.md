# vision-worker contract additions (competitor backlog)

Status: **proposed**. Implemented in `services/vision-worker` (plus `ml/`) on branch `ui-rebuild`. This file is not yet part of `contracts/README.md`. Items marked **NEEDS** must be adopted by the owner named (gateway = api-gateway, supabase, infra/nats, stream-gateway, ai-brain) before the feature is live in production.

Until then every feature degrades safely:

- Optional tables that are missing are logged once and treated as "nothing configured" (`SupabaseConfigSource._optional`).
- Optional models that are missing switch their capability off. The rule then does nothing, and the worker does not crash.
- New subjects that nobody consumes are kept by JetStream (`wm.event.>` / `wm.health.>`) until max age.

JSON Schemas are in `contracts/additions/schemas/vision-worker/`. They use draft 2020-12, with `$id` `https://schemas.watchman.in/v1/additions/vision-worker/<file>`. `services/vision-worker/tests/unit/test_contract_schemas.py` validates every payload that is actually produced against these schemas.

The base contract still holds everywhere:

- **P05:** tenant isolation. Every handler checks that the subject tenant equals the payload tenant equals the owned camera's tenant.
- **A05:** suppression and storm limits.
- **R1:** never suppress life safety. `domain.never_suppress()` covers `logistics.safety.fire_smoke`, `platform.emergency.*`, panic, lockdown and `platform.safety.man_down`. These are never learned away, never get suppression exemplars and never get a proposal.
- **DPDP:**
  - None of these features uses face identity.
  - Privacy-mask zones (`kind = privacy_mask`) are blacked out on the decoded frame **before** detection, the ring buffer, snapshots, quality, appearance and rule tests.
  - Appearance embeddings are opt-in per tenant and are computed with the head region removed.

## 0. Feature map

| BL | Feature | Where (services/vision-worker/src/vision_worker) |
|---|---|---|
| BL-01 | Evidence-escrow keyframe hook (best frame per interval while armed + every critical event) | `escrow.py`, `camera_extras.py`, §1.3 |
| BL-05 | Learned suppression "not a threat here": feedback → proposal → active masks/exemplars, decay, caps, hit audit; never life safety | `learned_suppression.py`, `app.py`, §1.5–1.8 |
| BL-07 | Shutter state, auto-arm, opened-while-armed, left open, closing checklist, two-person rule | `rules/premises.py`, `camera_extras.py` (shutter ROI classifier) |
| BL-09 | Privacy masks applied before analysis | `privacy.py`, `camera_worker._decode_masked` |
| BL-11 | Custom rules (`custom.<family>.<key>`) incl. ai-brain compiled rules, VLM question, per-tenant daily VLM cost cap, shadow mode; rule test-on-clip worker | `rules/custom.py`, `rule_test.py`, §1.9–1.10, §3 |
| BL-12 | Loitering / recce (dwell, repeat passes using appearance re-visits, vehicle dwell), armed severity | `rules/behaviour.py`, `appearance.py` |
| BL-15 | Appearance descriptors without face ID (opt-in, pgvector), coarse search attributes on every event | `appearance.py`, §1.4, §2.2 |
| BL-17 | Fall / man-down (pose keypoints when available, bbox aspect fallback) | `rules/behaviour.py` |
| BL-18 | Crowding, fight (VLM-verified) | `rules/behaviour.py` |
| BL-19 | Footfall heatmap, entry/exit line counts, conversion proxy (counter visits) | `analytics.py`, §1.2 |
| BL-20 | Image quality / camera health (blur, dirty lens, IR failure, obstruction, colour cast, exposure, noise, view shift) | `quality.py`, §1.1 |
| BL-22 | Guard post empty, guard inactive (VLM), patrol rounds / missed checkpoints | `rules/behaviour.py` |
| BL-23 | Gate photo set (multi-frame + seal crop + seal OCR) and seal mismatch against ERP | `rules/logistics_ext.py` |
| BL-24 | Dock activity segments with shipment / LR ref, cartons in/out, proof frames | `rules/logistics_ext.py` |
| BL-26 | Queue length + periodic queue summary (gate trucks, billing queue), zone headcount | `rules/behaviour.py` |
| BL-27 | Smoking (classifier and/or hand-to-mouth pose + cigarette detections) | `rules/logistics_ext.py` |
| BL-28 | Object left (unattended) / object removed (display background change) | `rules/behaviour.py` |
| BL-29 / BL-30 | Dock occupancy / idle (existing rules) + dock door open with no truck | `rules/logistics.py`, `rules/logistics_ext.py` |
| BL-44 | Display / showcase item removed | `platform.security.object_removed` on `display` zones |
| (existing) | Forklift proximity, PPE: unchanged existing rules `logistics.safety.forklift_proximity` / `logistics.safety.ppe_violation` (now also emit `attributes.appearance`) | `rules/logistics.py` |

---

## 1. NATS subjects and payloads

Every payload carries `schema_version: 1`. Timestamps are RFC 3339 UTC with milliseconds (`iso_ms`). UUIDs are canonical lowercase. The JetStream `Nats-Msg-Id` is listed for each subject, and the duplicate window is 2 min.

| # | Subject | Stream | Producer → consumer(s) | Schema | Msg-Id |
|---|---|---|---|---|---|
| 1.1 | `wm.health.quality.<tenant_id>` | WM_HEALTH (existing filter) | vision-worker → gateway | `health.quality.json` | `q:<camera_id>:<unix_s>` |
| 1.2 | `wm.event.heatmap.<tenant_id>` | WM_EVENTS | vision-worker → gateway | `event.heatmap.json` | `hm:<camera_id>:<hour_start>:<0\|1 partial>` |
| 1.3 | `wm.cmd.escrow.keyframe.<tenant_id>.<camera_id>` | **NEEDS** WM_CMD | vision-worker → stream-gateway | `cmd.escrow.keyframe.json` | `esc:<camera_id>:<frame_ts>` |
| 1.4 | `wm.event.appearance.<tenant_id>` | WM_EVENTS | vision-worker → gateway | `event.appearance.json` | `app:<appearance_id>` |
| 1.5 | `wm.event.suppression_hits.<tenant_id>` | WM_EVENTS | vision-worker → gateway | `event.suppression_hits.json` | `sh:<camera_id>:<unix_s>` |
| 1.6 | `wm.event.suppression_proposed.<tenant_id>` | WM_EVENTS | vision-worker → gateway | `event.suppression_proposed.json` | `sp:<feedback_id>` |
| 1.7 | `wm.cmd.suppression.<tenant_id>` | **NEEDS** WM_CTRL | gateway → vision-worker (all replicas) | `cmd.suppression.json` | gateway's choice |
| 1.8 | `wm.event.feedback.<tenant_id>` (consumed) | WM_EVENTS | ai-brain / gateway → vision-worker | `contracts/additions/schemas/ai-brain/event.feedback.json` | — |
| 1.9 | `wm.cmd.rule_test.request.<tenant_id>` | **none** (core NATS, queue group) | gateway / ai-brain → vision-worker (one replica) | `cmd.rule_test.request.json` | — |
| 1.10 | `wm.event.rule_test.result.<tenant_id>` | WM_EVENTS | vision-worker → gateway, ai-brain | `event.rule_test.result.json` | `rt:<job_id>` |

**NEEDS (gateway, ai-brain):** the durable consumers `gateway-events` and `ai-brain-events` filter on `wm.event.>`, so they will receive these new subjects. Each consumer must route by subject prefix. Subjects it does not handle must be acked and ignored, not dead-lettered. ai-brain should ignore everything except `wm.event.detected.*` and `wm.event.rule_test.result.*`.

### 1.1 Image quality (BL-20)
- vision-worker samples one analysed frame per camera every `WM_QUALITY_INTERVAL_S` (default 300 s). It uses learned per-profile baselines (day/night) and needs 3 warm-up samples.
- It always publishes the full report. This is separate from the event of the `platform.health.image_quality` rule, which fires only after an issue has persisted for `persist_s`.
- **Scores** (0..1, 1 = healthy): sharpness, exposure_low, exposure_high, noise, haze, colour_cast, ir, obstruction, view. `overall` is the minimum of the scores.
- **Issues:** blur, dirty_lens, ir_failure, obstruction, colour_cast, underexposed, overexposed, noisy, view_shift.
- `obstructed_cells` are indexes into an 8×6 grid (row-major).
- View-shift reference: the worker uses `cameras.reference_snapshot_key` when it is set (V05). Otherwise it uses its learned baseline.
- Baselines persist under `WM_STATE_DIR/quality/<camera_id>.npz`.
- **NEEDS (gateway):** upsert into `camera_quality` (§2.4) and show it on the camera health page.

### 1.2 Footfall heat map / entry-exit / conversion proxy (BL-19)
- Applies only to cameras with `cameras.heatmap.enabled = true`. Accumulation uses person foot points.
- Staff are excluded when `exclude_staff` is set. Staff-ness comes from the `staff` zone and the existing staff attribute; there is no face lookup.
- Buckets are hourly in site local time.
- **k-anonymity:** cells with fewer than `min_visits_per_cell` distinct tracks are dropped and counted in `suppressed_cells`.
- `entries` / `exits` count crossings of `line` zones, using `in_direction`.
- `counter_visits` counts tracks that dwelt at least `counter_min_dwell_s` in a `customer` zone. This is the numerator of the conversion proxy. The gateway divides it by entries, or by bills when POS data exists.
- A partial bucket is sent on camera release or shutdown with `partial: true`. A later full bucket for the same hour replaces it, because the Msg-Id differs.
- **NEEDS (gateway):** upsert into `heatmap_hourly` (§2.5) on (camera_id, hour_start).
  - If a partial bucket arrives after a full one, keep the full one.
  - If two partials arrive (a restart mid-hour), merge them by adding cells, people, entries and exits.

### 1.3 Evidence-escrow keyframe (BL-01)
- While the site or camera is armed (`cmd.emergency` `arm`, §4.1, or the after-hours schedule):
  - Per `escrow.interval_s` (default 10 s), the worker picks the best frame. The score combines persons, vehicles, sharpness and motion.
  - It sends the selection with reason `armed_interval`.
- Every **critical** event additionally sends an immediate selection with reason `critical_event`, carrying `event_id` and priority publishing.
- The JPEG itself is not sent. Instead:
  - stream-gateway copies its nearest buffered frame to `frame_ts` (privacy masks applied), write-once, into the evidence bucket under the 72 h rolling trail.
  - It stores `jpeg_sha256` from vision-worker as the audit hash of the analysed frame.
- Per-camera opt-out: `cameras.escrow.enabled = false`.
- **NEEDS (infra/nats):** add `wm.cmd.escrow.keyframe.>` to `WM_CMD`, with the same partition subject transform as `wm.cmd.clip.request.>`. Add the durable consumer `stream-gateway-escrow-keyframe` per partition.
- **NEEDS (stream-gateway):** the consumer and the write-once copy.

### 1.4 Appearance records (BL-15, opt-in)
- Published only when the tenant feature flag `appearance_search` is true.
- One record per finished `person` / vehicle track: at least 2 samples, at most 8, boxes at least 8 % of frame height.
- **Embedding:** a 256-d L2-normalised vector. The model is one of:
  - the CPU fallback `hsv-parts-v1@1.0.0`: upper/lower-body HSV histograms plus a shape descriptor
  - `reid-appearance@<ver>` from the model registry, when deployed
- **The head region (top 20 % of a person box) is removed before embedding. Thumbnails have the head blurred.** The vector cannot identify a face. It must never be joined with `staff_face_templates` and is not used for attendance.
- `track_ref` = sha256(camera:track:day)[:16]. It cannot be chained across days.
- **NEEDS (gateway):** insert into `appearance_embeddings` (§2.2). Retention is at most 30 days, and rows are deleted when the flag is turned off or the tenant is deleted. The DPDP notice must name this processing.
- Every event (`wm.event.detected`) also carries the coarse `attributes.appearance` (§3.2), regardless of the flag. It holds no vector.

### 1.5 Suppression hits (BL-05 audit)
Sent at most once per camera per `WM_SUPPRESSION_HITS_FLUSH_S` (60 s), and on release. It counts candidates that each active suppression silenced since the last report.

**NEEDS (gateway):**
- `suppression_rules.hit_count += count` and `last_hit_at = max(...)`.
- Append a row to the suppression audit log (`suppression_events` or the existing audit table).

### 1.6 Suppression proposed (BL-05)
- Built by the replica that owns the camera, from §1.7 `propose` or §1.8 feedback. Steps:
  1. Region: the union of the event's object boxes plus a 15 % margin.
  2. Classes.
  3. At most 8 exemplar embeddings: the cached ones from the remembered event (last 256 events / 24 h per camera), or else computed from the downloaded snapshot.
  4. Optional ±1 h `time_of_day`, when time-scoped or the class hint is `light_shadow`.
  5. `suggested_expires_at` = now + 30 days.
- **Never produced** for `never_suppress` rules or the `known_staff` hint.
- Metric `wm_vw_suppression_proposals_total{result=exemplar|region_only|refused}`.
- **NEEDS (gateway):**
  - Insert into `suppression_rules` with status `proposed`. Show the one-tap "Ignore this here" card.
  - On accept: set the row `active`, then publish §1.7 `upsert` and `config.changed` kind `suppression`.

### 1.7 `wm.cmd.suppression.<tenant_id>` (gateway → vision-worker)
- `propose`: the same information as feedback, used when the gateway already has the event's `snapshot_key` and objects.
- `upsert`: carries the full `suppression_rules` row as `suppression`.
- `revoke`: carries `camera_id` and `suppression_id`.

Every replica receives it, and only the one that owns `camera_id` acts. A tenant mismatch is dropped and logged.

**NEEDS (infra/nats):** add `wm.cmd.suppression.>` to `WM_CTRL`. vision-worker uses an ephemeral ordered consumer with DeliverNew, like `config.changed`.

**Matching at runtime:** this is a pre-filter before the A05 suppressor. A candidate is suppressed when all of the following hold:
- same camera
- `rule_id` matches (or the entry's rule is `*`/null)
- object class is in `classes` (empty means any)
- the object box centre lies inside `region`, or its IoU with `region` ≥ `min_overlap` (default 0.3), or its containment in `region` ≥ max(`min_overlap`, 0.5)
- inside `time_of_day` if one is set

Additional constraints:
- **Critical** candidates are suppressed only when an exemplar from the same embedding model also matches (cosine ≥ `similarity`, default 0.86). A region match alone never suppresses a critical candidate.
- Candidates without objects are never suppressed.

**Decay:** an entry is ignored when:
- it is `expired`, `revoked` or past `expires_at`, or
- it has had no hit for `max_idle_days` (default 14) since acceptance or the last hit.

**Caps:**
- 64 entries per camera (newest kept)
- 8 exemplars per entry
- entries for other cameras are ignored

### 1.8 Feedback consumption (`wm.event.feedback`)
vision-worker consumes ai-brain's `EventFeedback` (`contracts/additions/schemas/ai-brain/event.feedback.json`) on WM_EVENTS.

**NEEDS (infra/nats):** a per-replica ephemeral consumer is used. No new durable is needed, because only the owning replica acts and it is idempotent on `feedback_id`.

A feedback message becomes a proposal only when all of these hold:
- `label = false_alarm`
- `suppressible = true`
- `class_hint != known_staff`
- `camera_id` and `rule_id` are known, from the payload or the remembered event
- the rule is not life safety

A `region` polygon in the feedback is reduced to its bounding box.

### 1.9 Rule test request (BL-11)
- The request uses core NATS and does not need a stream. vision-worker subscribes with queue group `vision-worker-rule-test`, so exactly one replica runs each job, in a background task.
- **No redelivery:** the requester retries if no result arrives within its timeout. The server-side limit is `WM_RULE_TEST_TIMEOUT_S` (300 s).
- **Sources:**
  - `frames`: inline base64 JPEGs, at most `WM_RULE_TEST_MAX_INLINE_FRAMES` (120 by default; the schema allows up to 600)
  - `clip`: `storage_key` in the `clips` bucket (`WM_CLIP_BUCKET`), with no `..`, at most `WM_RULE_TEST_MAX_CLIP_BYTES` (200 MB), decoded with OpenCV
- A camera time range is turned into a clip by the requester first, via the existing `wm.cmd.clip.request` → `wm.cmd.clip.ready` flow. No new stream-gateway endpoint is needed.
- Sampling: `fps` ≤ 5 (default 2), `max_frames` ≤ 3600.
- `zones` overrides the camera's saved zones with editor drafts.
- `ignore_schedule` (default true) evaluates the rule as "always".
- **NEEDS (gateway):** a `POST /rules/test` endpoint that writes a `rule_test_jobs` row (§2.6), requests the clip if needed, publishes this request, and updates the row from §1.10.

### 1.10 Rule test result
- `status`:
  - `ok`: carries `frames_analysed`, `duration_s`, `would_fire`, `fires[]` (≤ 100), `timeline[]` (≤ 240 downsampled points) and `summary`
  - `error`: unknown rule, camera not found, decode failure or timeout; carries `error`
  - `rejected`: an invalid request that still had `job_id` and `tenant_id`
- A request on another tenant's subject is ignored, with nothing published (P05).
- **Sandbox:** the camera contains only the tested rule, platform defaults are off, and it uses the same detector, tracker and secondary models as live. It publishes no events, clips, uploads, escrow selections or appearance records, and makes no VLM calls.
- `fires[].suppressed` holds the reason the live pipeline would have dropped the fire (cooldown / rate_limit / storm / learned), or null.

---

## 2. Database (NEEDS: supabase migrations; gateway owns writes unless noted)

vision-worker reads all of these with the service role and treats a missing table as empty.

### 2.1 `suppression_rules` (BL-05)
```sql
create table suppression_rules (
  id text primary key default gen_random_uuid()::text,
  tenant_id uuid not null references tenants(id) on delete cascade,
  site_id uuid references sites(id) on delete cascade,
  camera_id uuid not null references cameras(id) on delete cascade,
  rule_id text,                       -- null or '*' = any suppressible rule
  classes text[] not null default '{}',
  region real[4] not null,            -- normalised xyxy
  min_overlap real not null default 0.3,
  exemplars jsonb not null default '[]',  -- ≤ 8 × float[256]
  embedding_model text,
  similarity real not null default 0.86,
  time_of_day jsonb,                  -- {"start":"HH:MM","end":"HH:MM"} site local, may cross midnight
  status text not null check (status in ('proposed','active','revoked','expired')),
  reason text, note text,
  source_event_id uuid, source_feedback_id uuid unique,
  created_at timestamptz not null default now(), created_by uuid,
  accepted_at timestamptz, accepted_by uuid,
  expires_at timestamptz, max_idle_days real default 14,
  hit_count bigint not null default 0, last_hit_at timestamptz
);
create index on suppression_rules (tenant_id, camera_id) where status = 'active';
```
- RLS: tenant members can read, owners can write.
- The gateway must refuse to activate a row whose `rule_id` is life safety, with the same list as `never_suppress`.
- vision-worker loads rows with `status=eq.active`. The per-camera cap is 64.

### 2.2 `appearance_embeddings` (BL-15, pgvector)
```sql
create extension if not exists vector;
create table appearance_embeddings (
  id uuid primary key,                -- appearance_id
  tenant_id uuid not null references tenants(id) on delete cascade,
  site_id uuid not null, camera_id uuid not null,
  object_class text not null,
  first_seen_at timestamptz not null, last_seen_at timestamptz not null,
  track_ref text not null,
  embedding vector(256) not null,
  embedding_model text not null,      -- only compare rows with the same model
  attributes jsonb not null default '{}',
  samples int not null, thumbnail_key text,
  created_at timestamptz not null default now()
);
create index on appearance_embeddings using hnsw (embedding vector_cosine_ops);
create index on appearance_embeddings (tenant_id, last_seen_at);
```
- Retention job: delete rows older than 30 days.
- When `appearance_search` is turned off, delete the tenant's rows and thumbnails.

### 2.3 `dock_assignments` (BL-24)
`(id uuid pk, tenant_id, site_id, dock_key text, shipment_ref text, lr_number text, active bool default true, assigned_at timestamptz, released_at timestamptz)`, with a unique `(site_id, dock_key) where active`.

- `dock_key` is either a `dock` zone id or a zone `group`.
- vision-worker reads `active=eq.true` and copies `shipment_ref` / `lr_number` into `logistics.dock.activity_segment` events.

### 2.4 `camera_quality` (BL-20)
`(camera_id uuid pk references cameras, tenant_id, status text, overall real, scores jsonb, issues text[], profile text, obstructed_cells int[], at timestamptz)`

This is the latest report per camera. History can live in a separate `camera_quality_history` table if the gateway wants trends.

### 2.5 `heatmap_hourly` (BL-19)
`(tenant_id, site_id, camera_id, hour_start timestamptz, hour_start_local text, grid_w int, grid_h int, cells jsonb, suppressed_cells int, total_dwell_s real, people int, entries int, exits int, counter_visits int, partial bool, primary key (camera_id, hour_start))`

### 2.6 `rule_test_jobs` (BL-11)
`(job_id uuid pk, tenant_id, camera_id, rule_id text, request jsonb, status text check (status in ('queued','running','ok','error','rejected','timeout')), result jsonb, requested_by uuid, created_at, finished_at)`

### 2.7 New columns
| Table.column | Type | Default | Used for |
|---|---|---|---|
| `cameras.heatmap` | jsonb | `{"enabled": false}` | BL-19. Keys: `enabled, grid_w (32), grid_h (18), min_visits_per_cell (2), exclude_staff (true), max_dt_s (2), counter_min_dwell_s (20)` |
| `cameras.escrow` | jsonb | `{"enabled": true, "interval_s": 10}` | BL-01. Active only while armed |
| `cameras.reference_snapshot_key` | text | null | BL-20 view-shift reference (snapshots bucket key) |
| `erp_records.seal_number` | text | null | BL-23 seal mismatch. vision-worker maps normalised `vehicle_number` → seal for `kind=trip` rows expected in the last 24 h |
| `zones.group_key` / `zones.in_direction` | text / smallint (±1) | null / 1 | Counter / dock grouping, line direction. **Already read by the existing `SupabaseConfigSource` but missing from migrations; see §8** |

### 2.8 Feature flags (`feature_flags` rows, per tenant)
- `appearance_search` (bool, default false): BL-15 opt-in.
- `custom_rule_vlm_cap_paise` (`value: {"value": <int>}`): BL-11 per-tenant daily VLM cap for custom rules. Precedence: spec cap, then this flag, then `WM_CUSTOM_RULE_VLM_CAP_PAISE` (5000).

---

## 3. Events (`wm.event.detected`): new rule ids and attributes

### 3.1 Rule ids
The pack prefixes are unchanged. Default severities are listed, and the threshold keys go in `rule_configs.thresholds`. Companion ids are emitted by the same rule plugin. They are separate rule ids in `rule_configs` for routing and notification policy.

**NEEDS:**
- gateway / supabase: seed the `rules` catalogue with these ids (name en/ta, pack, default severity, `never_suppressible` for man_down).
- notifier: add templates for them.

| rule_id | sev | Zones | Key thresholds | Main attributes |
|---|---|---|---|---|
| `platform.security.loitering` | high (info when not armed) | `outside`/`door`/`generic` | dwell_s_open 180, dwell_s_armed 60, repeat_passes 3, repeat_window_s 1800, vehicle_dwell_s 300 | kind (dwell\|repeat\|vehicle_dwell), armed, object_class, dwell_s, passes |
| `platform.security.object_left` | medium (high armed) | any | min_stationary_s 60, unattended_s 30, owner_distance 1.5 | object_class, stationary_s, unattended_s, armed |
| `platform.security.object_removed` | high | `display` (ROI) | min_change 18, persist_s 20 | change_score, kind=background_change |
| `platform.safety.man_down` | critical, **never suppressible** | any | fall_window_s 3, still_s 30, lying_ratio 1.15 | fall_detected, still_s, posture_source (pose\|bbox) |
| `platform.safety.fight` | high (VLM-verified) | any | proximity 0.7, min_speed 0.08, min_duration_s 3 | people, mean_speed |
| `platform.safety.crowding` | medium | any | max_people 10, min_duration_s 30 | people, max_people |
| `platform.ops.queue_length` | medium | `queue` | classes, max_count 5, min_duration_s 300, summary_every_s 900 | count, max_count, longest_wait_s |
| `platform.ops.queue_summary` (companion) | info | `queue` | — | avg_count, peak_count, completed_waits, avg_wait_s, max_wait_s, plates[] |
| `platform.ops.zone_headcount` | info | any | interval_minutes 15 | interval_start_local, avg, peak, observed_s |
| `platform.security.guard_post_empty` | medium | `guard` | empty_minutes 10 | empty_s |
| `platform.security.guard_inactive` | medium (VLM) | `guard` | still_minutes 20 | posture, inactive_s, notify=owner_only |
| `platform.security.patrol_missed` | medium | `checkpoint` | round_minutes 60, visit_s 5 | round, checkpoint, round_minutes |
| `platform.security.patrol_round` (companion) | info | `checkpoint` | — | round, visited[], missed[], compliance, round_started_local |
| `platform.health.image_quality` | low (medium for ir_failure/obstruction/view_shift) | — | persist_s 900, clear_s 1800, issues | issues, overall, scores, profile |
| `jewellery.security.shutter_state` | info | `shutter` | auto_arm true, auto_arm_after_open_hours 6 | state (open\|closed\|partial), previous, closed_fraction, local_time, opening_of_day, auto_arm |
| `jewellery.security.shutter_left_open` | high | `shutter` | grace_minutes 30 (after close) | state, open_s |
| `jewellery.security.shutter_opened_while_armed` | critical | `shutter` | after_hours_counts_as_armed true | state, previous, armed_reason |
| `jewellery.security.closing_checklist` | medium | `counter`, `safe_door` | run_after_close_minutes 15, require_lights_off, require_safe_closed, require_premises_empty, vlm_check | trigger, items{}, failed[], passed, local_time, crop_keys |
| `jewellery.security.two_person_rule` | high | `safe` (+ `safe_door`) | min_people 2, min_s 10 | people, required, door_zone_ids, staff_ids |
| `jewellery.sales.customer_unattended` | medium | `customer` (+ `staff`) | max_wait_s 60, greet_distance 1.0 | wait_s, counter |
| `jewellery.sales.time_to_greet` (companion) | info | `customer` | — | wait_s, greeted, abandoned, alerted |
| `logistics.safety.smoking` | high | any | classifier_score 0.7, window_s 60, min_gestures 2, min_cigarette_hits 3 | evidence (classifier\|pose+object), smoking_score, gestures, cigarette_hits |
| `logistics.dock.door_open_no_truck` | medium (high armed) | `dock_door` + `dock` | open_minutes 10, armed_open_minutes 2 | state, open_s, armed, dock |
| `logistics.dock.activity_segment` | info | `dock`/`dock_activity` | idle_gap_s 120, min_segment_s 60, proof_frames 3 | dock, active_s, segment_s, plate, shipment_ref, lr_number, direction, cartons_loaded/unloaded, peak_people, photo_keys |
| `logistics.gate.photo_set` | info | `gate` / `line` + `seal` | frames 4, wait_s 6, seal_min_confidence 0.6 | direction, vehicle_class, plate, photo_count, seal_number, seal_confidence, gate_zone_id, photo_keys, crop_keys |
| `logistics.gate.seal_mismatch` (companion) | medium | `seal` | — | plate, seal_number, expected_seal, crop_keys |
| `custom.<family>.<key>` | spec (default medium) | spec / rule_config | see §3.3 | custom_rule, condition, shadow_mode, vlm_confirm_answer, track_dwell_s / direction / count |

### 3.2 New event attributes
These are additive and optional in `event.detected.attributes`:

- `photo_keys: string[]`: extra proof frames in the snapshots bucket. Key: `<event snapshot key stem>-<n>.jpg`.
- `crop_keys: {name: key}`: named ROI crops such as `seal-<zone>`, `counter-<zone>` or `safe_door-<zone>`. Key: `<stem>-<name>.jpg`.
- `appearance`: coarse search attributes. It is never face-derived. Keys match ai-brain's search filters:
  - persons: `upper_color`, `lower_color`, optional `carrying: "bag"`, optional `headwear: "helmet"`
  - vehicles: `vehicle_type`, `vehicle_color`
- `shadow_mode: true`: a custom rule in shadow (before `shadow_until`). **NEEDS (gateway):** persist the event but do not raise an alert (`flags.shadow_mode` already exists in alert.raise).
- `vlm_skipped: "vlm_budget_exhausted" | "vlm_rate_limited"`: a custom-rule VLM check was skipped by the budget. High and critical candidates are still published, unverified. Lower severities are dropped.

### 3.3 Custom rules (BL-11)
- `rule_configs.rule_id` must match `^custom\.[a-z0-9_]+\.[a-z0-9_]{1,48}$`. `thresholds.spec` is either:
  - a native spec (`custom.rule.spec.json`), or
  - ai-brain's `rules.compile` `rule` object verbatim, which vision-worker converts:
    - classes: `cell_phone→phone`, `vehicle→vehicle classes`, `bag→bag classes`, `helmet→person + helmet≥0.5`, `animal→dog/cat/cow`
    - conditions: `presence/count_gte→present`, `dwell`, `absence→absent`
    - `zone_kind` uses the zone-kind aliases
    - `vlm_question.en` becomes the VLM question
  - A compiled rule with a `zone_kind` that has no matching zone on the camera never fires. It does not fall back to "anywhere".
- Conditions: present, absent, count_at_most, dwell, stationary, enter, cross_line.
- Optional `attribute_filters` on secondary-model attributes (helmet, vest, face_cover, phone, smoking). These enable the capability for the camera.
- **VLM:**
  - The candidate requires verification. The verify call sends top-level `vlm_question` (≤ 300 chars) and `rule_source: "prompt"`.
  - `confirm_answer` (yes/no) is carried as `vlm_confirm_answer`.
  - `min_interval_s` (≥ 10) applies per camera.
- **Budget:** `VlmBudget` keeps a per-tenant daily spend in paise, reset at the site-local day. A call reserves `WM_CUSTOM_RULE_VLM_EST_PAISE` (10) and settles to the `cost_paise` ai-brain returns. The cap order is listed in §2.8.

## 4. Changes to existing contract messages

### 4.1 `cmd.emergency` (NEEDS: add enum values)
- New `action` values: `arm` and `disarm`. Scope is the same as `pause_analysis`: tenant / site / camera, with optional `until`.
- Being armed:
  - raises `loitering`, `object_left` and `door_open_no_truck` severity
  - turns `shutter_opened_while_armed` on
  - activates escrow keyframes
  - stops the quality baseline from learning
- The after-hours schedule also counts as armed when `after_hours_counts_as_armed` is set.
- `jewellery.security.shutter_state` events with `auto_arm: true` ask the gateway to publish `arm` for the site (**NEEDS gateway**). Owners can turn this off per rule.

### 4.2 `cmd.config.changed` (NEEDS: add kind)
- New `kind: "suppression"`, published after a `suppression_rules` change. Replicas reload the tenant, and the table is the source of truth after a restart.
- `flags` changes (appearance_search, VLM cap) already use kind `flags`.

### 4.3 ai-brain `/v1/verify` (aligned with `contracts/additions/ai-brain.md`)
- Request: top-level `vlm_question` (≤ 300) and `rule_source: "prompt"`, for custom rules and the VLM checks in guard_inactive, fight and closing_checklist. These keys are removed from `policy`.
- Response: `cost_paise` is read when present. It is used only for budgeting and is not put on the event.

### 4.4 Zone kinds
- New worker kinds: `shutter`, `dock_door`, `queue`, `guard`, `checkpoint`, `seal`, `display`, `outside`, `privacy_mask`.
- DB spellings accepted as aliases:

| DB spelling | Worker kind |
|---|---|
| `entrance` | door |
| `door_line`, `gate_line`, `dock_door_line` | line |
| `counter_staff`, `staff_area` | staff |
| `counter_customer` | customer |
| `counter_surface` | counter |
| `gate_lane` | gate |
| `yard`, `parking`, `walkway`, `custom` | generic |
| `perimeter` | outside |

- **NEEDS (supabase):** add the new kinds to the `zones.kind` check / enum.

## 5. vision-worker settings (env, prefix `WM_`)
| Env | Default | Meaning |
|---|---|---|
| `WM_QUALITY_ENABLED` | true | BL-20 quality sampling |
| `WM_QUALITY_INTERVAL_S` | 300 | Quality report cadence per camera |
| `WM_LEARNED_SUPPRESSION_ENABLED` | true | BL-05 pre-filter and subscriptions |
| `WM_SUPPRESSION_HITS_FLUSH_S` | 60 | §1.5 cadence |
| `WM_CUSTOM_RULE_VLM_CAP_PAISE` | 5000 | Default per-tenant daily cap |
| `WM_CUSTOM_RULE_VLM_EST_PAISE` | 10 | Reservation per VLM call |
| `WM_POSE_INTERVAL_S` | 0.5 | Body-pose cadence per person (fall / smoking / guard) |
| `WM_RULE_TEST_ENABLED` | true | §1.9 subscription |
| `WM_RULE_TEST_TIMEOUT_S` | 300 | Job wall-clock limit |
| `WM_RULE_TEST_MAX_INLINE_FRAMES` | 120 | Inline frames limit |
| `WM_RULE_TEST_MAX_CLIP_BYTES` | 209715200 | Clip download limit |
| `WM_CLIP_BUCKET` | clips | Bucket for clip sources |

## 6. Metrics (Prometheus, vision-worker)
- `wm_vw_camera_quality_score{camera_id}`
- `wm_vw_quality_reports_total{status}`
- `wm_vw_learned_suppressed_total{rule_id}`
- `wm_vw_suppression_proposals_total{result}`
- `wm_vw_appearance_records_total{object_class}`
- `wm_vw_heatmap_buckets_total`
- `wm_vw_escrow_keyframes_total{reason}`
- `wm_vw_vlm_budget_denied_total{reason}`
- `wm_vw_rule_test_jobs_total{status}`
- `wm_vw_rule_test_seconds`

## 7. Models (`ml/models.yaml`; licence check passes, no AGPL / non-commercial weights)
| Name | Task | Arch / licence (code / weights) | CPU fallback when the artifact is absent |
|---|---|---|---|
| `attr-smoking` | attribute | MobileNetV3-S, Apache-2.0 / Proprietary-WatchMAN | pose hand-to-mouth + `cigarette` detections |
| `attr-shutter-state` | attribute (shutter_open / closed / partial) | MobileNetV3-S, Apache-2.0 / Proprietary-WatchMAN | ROI edge/texture heuristic (`camera_extras` shutter detector) |
| `seal-ocr` | ocr | PP-OCRv4 rec, Apache-2.0 / Apache-2.0 | none: `seal_number` null, mismatch never raised |
| `reid-appearance` | embedding (256-d, head stripped) | OSNet-x0.25 in-house weights, MIT / Proprietary-WatchMAN | `hsv-parts-v1` histogram embedder |
| `pose-rtmpose` (existing) | body pose | — | bbox aspect ratio (man_down), no gestures (smoking) |

The artifacts' `sha256` values are `TBD` until the training runs (`ml/training/configs/attr_smoking.yaml`, `attr_shutter_state.yaml`) publish them. The hub disables optional capabilities whose artifact is missing and warns once. Core models still fail fast.

## 8. Known gaps (NEEDS: supabase / gateway)
- **Existing schema drift:** the existing `SupabaseConfigSource` reads columns that the DB migrations do not define:
  - `zones.group_key`, `zones.in_direction`
  - `cameras.role`, `priority`, `day_night`, `detector`
  - the new `heatmap`, `escrow`, `reference_snapshot_key` (§2.7)
  
  PostgREST rejects a select that names an unknown column, so supabase must add these columns, or the gateway must expose a view, before the Supabase config source works against a fresh database. vision-worker only adds zone-kind aliases. It does not change the select.
- The new tables (§2) and enum values (§4.1, §4.2, §4.4) are not created yet.
- BL-31 weighbridge is gateway-only and not part of vision-worker.

## 9. v1.2.1 status (as built; supersedes §2 / §8 where they differ)
- **Tables as migrated:**
  - `suppression_rules`: uuid `id`; `region` jsonb `[x1,y1,x2,y2]`; `exemplars` jsonb (float arrays or `{embedding}` objects). Rows are validated one by one, and a bad row is skipped and logged.
  - `heatmap_hourly` is `camera_heatmaps`.
  - `camera_quality` is hourly history, with view `camera_quality_latest`.
  - `rule_test_jobs.status` is `queued|running|succeeded|failed`; result `ok` maps to `succeeded`, anything else to `failed`.
  - ERP rows are `erp_records(record_type, scheduled_at, occurred_at, data)`. The worker reads `record_type in (trip, lr, dock_schedule)` from the last 24 h, with the seal from `data.seal_number`.
- **Face enrolment (`wm.cmd.face.enrol.<t>`):**
  - Consumed through the durable pull consumer `vision-worker-face-enrol` (WM_CMD work-queue, one replica per job, `in_progress` heartbeats). Code: `face_enrol.py`.
  - The job is claimed with RPC `vision_start_face_enrolment`, which returns the authoritative photo keys and whether consent is active.
  - Every photo must be under `<tenant>/face-enrolment/<job>/` in bucket `imports`. It must contain exactly one face, at least 80 px, YuNet score ≥ 0.9 and Laplacian sharpness ≥ 40. Otherwise it is rejected with `no_face|multiple_faces|face_too_small|low_confidence|blurry|not_an_image|photo_missing|photo_too_large|invalid_key`.
  - SFace embeddings are sealed with AES-256-GCM: a random nonce per template, key `WM_FACE_TEMPLATE_ACTIVE_KEY_ID` (or the only key in `WM_FACE_TEMPLATE_KEYS`), model `opencv_sface_2021dec`. They are stored with `vision_complete_face_enrolment`, which re-checks consent under the job lock and replaces the old templates.
  - Photos are deleted afterwards whatever the outcome. The local gallery is refreshed.
  - Malformed or cross-tenant messages are terminated. Transient errors (DB, storage, missing weights, missing key) are retried with a growing delay, and after `WM_FACE_ENROL_MAX_ATTEMPTS` (5) the job fails.
  - Metric `wm_vw_face_enrolments_total{outcome}`.
  - Settings: `WM_FACE_ENROL_ENABLED` (true), `WM_FACE_TEMPLATE_ACTIVE_KEY_ID`, `WM_FACE_ENROL_MAX_ATTEMPTS`.
- **Platform config:** `wm.cmd.config.changed.global` (nil tenant, `scope: platform`) reloads every served tenant, which re-applies model pins. It is never treated as a tenant.
