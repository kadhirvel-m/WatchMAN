# stream-gateway additions (live video, playback, recorder health, evidence escrow, bandwidth budget)

Status: implemented in `services/stream-gateway` (branch `ui-rebuild`), Dec 2026.
Backlog: **BL-01** evidence escrow, **BL-02** recorder health, **BL-21** bandwidth meter / budget mode, and the
stream-gateway side of the UI-2 live-session and recorded-playback operations (`routes_ui2.go`). The time-boxed
share link (**BL-35**) can use `purpose: "share_link"` + `max_seconds`.

All schemas live in `contracts/additions/schemas/stream-gateway/` (JSON Schema 2020-12). Everything here is
**additive**. No existing subject, payload or endpoint changes.

Shared rules:

- **R9 sharding.** A camera belongs to shard `fnv1a(camera_id) % N`. A recorder belongs to shard `fnv1a(recorder_id) % N`, which is
  the shard that polls it. Live and playback sessions live **in memory on the shard that owns the camera**. The gateway must
  send every camera-scoped call, and every `/v1/media/{camera_id}/…` fetch, to `owner_of(camera_id)`.
- **Auth.** Internal endpoints need `Authorization: Bearer $WM_INTERNAL_API_TOKEN` (R5), plus the optional
  `X-WM-Tenant-Id` scope. A camera from another tenant answers 404. Media endpoints take **no bearer**; the signed token in the
  path authorises them (see below).
- **Errors.** RFC 9457 `application/problem+json`. A 503 carries `Retry-After`.
- **Clock skew (V07).** Every timestamp is gateway or true UTC. DVR times are corrected with the recorder clock offset,
  which is measured on each health poll and otherwise taken from `recorders.clock_offset_ms`.

---

## 1. Signed media URLs

`/v1/media/{camera_id}/{token}/…` where `token = base64url(json claims) "." base64url(HMAC-SHA256(key, claims_b64))`.

| claim | meaning |
|---|---|
| `v` | 1 |
| `k` | `live` \| `playback` |
| `sid` | session id (live session or playback id) |
| `t` | tenant id |
| `c` | camera id. Must equal the path camera. |
| `exp` | unix seconds. TTL is `WM_LIVE_TOKEN_TTL_SECS` / `WM_PLAYBACK_TOKEN_TTL_SECS`, and never later than the session end. |

- **Key.** `WM_MEDIA_TOKEN_SECRET` (≥ 32 chars). If unset, the key is `hex(HMAC-SHA256(WM_INTERNAL_API_TOKEN, "wm-media-token-v1"))`, so all shards
  derive the same key without new configuration.
- **Checks.** A token is accepted only when the signature, expiry, kind, camera and tenant are all valid **and** the session is still open on
  this shard.
- **Rejections.**
  - 403 for a malformed token, bad signature, or wrong camera/kind.
  - 401 for an expired token. Renew it with `POST …/renew`.
  - **410** when the session has been closed, reaped or has expired.
- **Gateway.** It returns these URLs (prefixed with its public origin, e.g. `https://media.watchman.in`) and proxies them to the owning
  shard unchanged. The browser never reaches the DVR, and no request opens a DVR connection: live media comes from the shared ring buffer and frame hub (V03).

---

## 2. Internal HTTP endpoints (bearer)

| Method & path | Body / query | Response |
|---|---|---|
| `POST /v1/cameras/{camera_id}/live-sessions` | `live-session.request.json` | 201 `live-session.response.json`. 400 on bad or unknown fields. 503 when the shard is at `WM_LIVE_MAX_SESSIONS_TOTAL`. |
| `GET /v1/cameras/{camera_id}/live-sessions` | – | `{camera_id, viewers, sessions:[{session_id, mode, quality, purpose, viewer_ref, started_at, expires_at, idle_seconds, bytes_served}]}` |
| `GET /v1/cameras/{camera_id}/live-sessions/{session_id}` | – | `live-session.response.json` (with a fresh token) |
| `POST /v1/cameras/{camera_id}/live-sessions/{session_id}/renew` | – | `live-session.response.json` (new token; also counts as activity) |
| `DELETE /v1/cameras/{camera_id}/live-sessions/{session_id}` | – | 204. Media URLs answer 410 afterwards. 404 if unknown. |
| `GET /v1/cameras/{camera_id}/recordings` | `from`, `to` (RFC 3339), `source=auto\|buffer\|dvr` | `recordings.response.json`. 400 if params are missing. 503 when `source=dvr` and the recorder search failed. |
| `POST /v1/cameras/{camera_id}/playback` | `playback.request.json` | 201 `playback.response.json`. 400 when the range exceeds `WM_PLAYBACK_MAX_RANGE_SECS` or is invalid. 404 `No Recording`. 503 when DVR slots or the V03 budget are exhausted (`source=dvr`). |
| `GET /v1/cameras/{camera_id}/playback/{playback_id}` | – | `playback.response.json` (fresh token) |
| `DELETE /v1/cameras/{camera_id}/playback/{playback_id}` | – | 204 |
| `POST /v1/cameras/{camera_id}/escrow/hints` | `escrow-hint.request.json` | 202 `{camera_id, trail_until, clip_request_id, interval_seconds}` |
| `PUT /v1/sites/{site_id}/arm-state` | `arm-state.request.json` | 200 `{site_id, override, cameras_on_shard, status}`. 404 if `tenant_id` does not own the site's cameras on this shard. |
| `GET /v1/sites/{site_id}/arm-state` | – | `{site_id, tenant_id, armed, source: emergency\|override\|schedule\|disarmed, override, schedule, cameras, cameras_armed, spool_items}`. 404 if the site has no cameras on this shard. |
| `PUT /v1/sites/{site_id}/bandwidth-budget` | `bandwidth-budget.request.json` | 200 `{site_id, cameras_on_shard, report}`. The new level applies immediately. |
| `GET /v1/sites/{site_id}/bandwidth-budget` | – | `health.bandwidth.json` (current view, `events: []`) |
| `GET /v1/bandwidth` | – | `{sites: [health.bandwidth.json…]}`, all sites on this shard |
| `GET /v1/recorders` | – | `{recorders:[{recorder_id, tenant_id, site_id, vendor, api, channels, health}]}`, recorders polled by this shard |
| `GET /v1/recorders/{recorder_id}/health` | – | `health.recorder.json` (last poll). 421 if another shard polls it. 503 if not polled yet. |

**Mapping to the public gateway operations (`routes_ui2.go`):**

- `POST /cameras/{id}/live-sessions` → shard `POST …/live-sessions`.
  - `mode: webrtc` is served as HLS.
  - `fallback.reason` is one of `max_viewers | camera_offline | bandwidth`.
  - `RespLiveSession.url = public_origin + url`.
- `DELETE …/live-sessions/{sid}` → shard `DELETE`.
- `GET /cameras/{id}/recordings?from&to` → shard `GET …/recordings`.
  - `segments` and `gaps` are already in contract shape.
  - The gateway adds `retention_days` and `events`.
- `POST /cameras/{id}/playback` → shard `POST …/playback`.
  - `coverage_ratio` and `gaps` pass straight through.
  - `format=mp4` gives `url = …/playback.mp4`. For a DVR source it is available once `state=complete`; until then the shard answers 503.

**Live mode selection (pure function `live::decide`):**

- HLS when sub-stream segments are fresh. MJPEG when only decoded frames are fresh. Otherwise snapshot.
- Main stream is offered only when it is being recorded, the budget level is 0 or there is an emergency, and `client_bandwidth_kbps` (if given) is at least 1.2 × the main bitrate.
- A request over the per-camera or per-tenant viewer limit gets a **snapshot** session with `fallback.reason = max_viewers`. A snapshot session does not count as a viewer.
- Sessions are reaped after `WM_LIVE_IDLE_SECS` with no media request, at `session_expires_at`, or when the camera is removed.

---

## 3. Media endpoints (signed token, no bearer)

Base: `/v1/media/{camera_id}/{token}`

| Path | Token kind | Content |
|---|---|---|
| `/index.m3u8` | live (HLS session) | HLS master playlist: `live/sub.m3u8`, plus `live/main.m3u8` if offered |
| `/live/{sub\|main}.m3u8[?_HLS_msn=N]` | live | Sliding-window fMP4 media playlist (`WM_LIVE_PLAYLIST_SEGMENTS` × 2 s, version 7) with `EXT-X-MAP`, `EXT-X-PROGRAM-DATE-TIME` (gateway time), `EXT-X-DISCONTINUITY` on gaps or codec changes, and `EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES`. With `_HLS_msn` the request blocks until that segment exists (at most 3 × segment + 2 s). |
| `/live/{q}/init-{sig}.mp4`, `/live/{q}/{seq}.m4s` | live | fMP4 init and media fragments. Each is remuxed (`-c copy`) from the ring buffer on first request, retimed to the gateway timeline, and LRU-cached (`WM_MEDIA_CACHE_MB`). |
| `/mjpeg?fps=1..15&width=` | live (not snapshot sessions) | `multipart/x-mixed-replace; boundary=wmframe` |
| `/snapshot.jpg` | live | Latest frame of any age. `X-WM-Stale: true` when older than 10 s. `X-WM-Frame-Ts`. |
| `/vod.m3u8` | playback | VOD playlist for a buffer source; EVENT playlist (ENDLIST when complete) for a DVR source. |
| `/pb/init-{sig}.mp4`, `/pb/{index}.m4s` | playback | fMP4 fragments |
| `/playback.mp4` | playback | Whole range as one faststart MP4 (`Content-Disposition: attachment`) |

All media responses send `Access-Control-Allow-Origin: *`. Playlists are `no-cache`. Fragments are `private, max-age=60..600`; the token in the
URL makes them unique per session.

---

## 4. NATS subjects (new, publish only)

| Subject | Schema | Producer → consumers | Notes |
|---|---|---|---|
| `wm.health.recorder.<tenant_id>` | `health.recorder.json` | stream-gateway → gateway, notifier | After every poll (`WM_RECORDER_POLL_SECS`). Gateway: upsert the latest per recorder, persist `clock.offset_ms`, and raise or clear alerts by `issues[].rule_id` (`platform.health.recorder_auth_failed`, `…recorder_unreachable`, `…recorder_unsupported`, `…hdd_error`, `…clock_drift`, `…recording_stopped`). |
| `wm.health.bandwidth.<tenant_id>` | `health.bandwidth.json` | stream-gateway → gateway, notifier | Per (site, shard). Sent periodically and immediately when `events` is non-empty (`budget_80`, `budget_exceeded`, `step_down`, `step_up`). Gateway sums by site over shards. |
| `wm.event.escrow.<tenant_id>` | `event.escrow.json` | stream-gateway → gateway | Batched manifest of uploaded escrow objects with sha256. Insert idempotently on `object_id`. |
| `wm.event.detected.<tenant_id>` (existing subject, new rule) | `event.detected.recorder_offline_armed.json` (⊂ `event.detected.json`) | stream-gateway → gateway, ai-brain | `rule_id = platform.health.recorder_offline_armed`, `pack = platform.health`, `severity = critical`, `verification.status = skipped`. msg_id `recorder-offline-armed-<event_id>`. |

All messages carry a `traceparent` header and `trace_id`. When NATS is down, they are spooled to disk and replayed (P04), the same as existing messages.

**Infra request (nats.conf permissions for the `stream-gateway` user).** Today it may publish only to `wm.health.camera.>`, `wm.cmd.clip.ready.>`,
`wm.health.service.stream-gateway` and `wm.dlq.>`. **Add:** `wm.health.recorder.>`, `wm.health.bandwidth.>`, `wm.event.escrow.>` and
`wm.event.detected.>`. All four fall inside existing streams: `WM_HEALTH` covers `wm.health.>` and `WM_EVENTS` covers `wm.event.>`. **No new durables or consumers**:
stream-gateway receives arm state, hints and budgets over HTTP. The gateway needs consumers for the three new subjects, plus one for the
new rule on its existing `wm.event.detected` consumer.

---

## 5. Storage (Supabase Storage, service role)

| Bucket | Key | Written by | Semantics |
|---|---|---|---|
| `evidence` (`WM_ESCROW_BUCKET`) | `<tenant_id>/<site_id>/<camera_id>/escrow/<yyyy>/<mm>/<dd>/<HH>/<unix_ms>.jpg` (UTC) | escrow keyframe trail | **Write-once.** Uploaded with `x-upsert: false`; 409 / "Duplicate" counts as success. sha256 is in the manifest. |
| `snapshots` (`WM_SNAPSHOTS_BUCKET`) | `<tenant_id>/<site_id>/<camera_id>/<yyyy>/<mm>/<dd>/<event_id>.jpg` | recorder-offline-armed alarm (last good frame) | Write-once |
| `clips` (existing) | existing clip key | escrow hint key clips through `ClipService` (`reason: evidence`) | existing `cmd.clip.ready` |

Buckets must be private, with tenant-scoped RLS on the first path segment (same rule as `clips`). **Gap:** Supabase Storage has no object lock
(WORM). Write-once is enforced by the client plus `x-upsert:false`; immutability against the service role needs a bucket policy that denies
update/delete, or replication to object-locked S3.

**Local disk** (`$WM_DATA_DIR`):

- `escrow-spool/`: bounded upload spool.
- `playback/<playback_id>/`: per-session hard links / DVR copy. Wiped at start and on teardown.
- `bandwidth/state.json`: usage counters and budgets.

---

## 6. Database (proposals for the gateway / migrations owner)

stream-gateway only **reads**. Its camera query now also selects these existing columns: `recorders.http_port`, `recorders.clock_offset_ms`
and `sites.timezone`. All are read tolerantly: missing columns are treated as NULL.

| Change | Purpose |
|---|---|
| `recorders.clock_offset_ms BIGINT` (existing). **Semantics: DVR wall clock minus true UTC, in ms, excluding the site time zone.** The gateway writes `health.recorder.clock.offset_ms` here. | V07 when a poll is unavailable |
| `recorders.http_port INT NULL` (existing) | ISAPI/CGI/ONVIF port (XMEye: the ONVIF port, often 8899) |
| new `recorder_health (recorder_id PK, tenant_id, status, payload JSONB, polled_at)` | latest BL-02 snapshot for the UI |
| new `escrow_objects (object_id PK, tenant_id, site_id, camera_id, bucket, key UNIQUE, sha256, bytes, captured_at, uploaded_at, trigger, hint_kind)` + RLS by tenant | BL-01 evidence timeline and chain of custody |
| new `site_arm_state (site_id PK, tenant_id, armed, until, reason, actor, updated_at)` | Source of truth for `PUT …/arm-state`. Re-send to all shards on change and every few minutes, since shard state is in memory. |
| new `site_bandwidth_budgets (site_id PK, tenant_id, daily_mb, monthly_mb, mode, updated_at)` | Source of truth for `PUT …/bandwidth-budget`. Send it with `total_cameras`. |

---

## 7. Behaviour summary

**Recorder health (BL-02).**

- **APIs per vendor.**
  - Hikvision/Prama ISAPI: `deviceInfo`, `time`, `ContentMgmt/Storage`, `ContentMgmt/search`.
  - Dahua/CP Plus CGI: `magicBox`, `global.cgi getCurrentTime`, `storageDevice`, `mediaFileFind`.
  - Uniview/Generic, and XMEye with `http_port`: ONVIF `GetDeviceInformation`, `GetSystemDateAndTime`, Profile G `FindRecordings`.
- **Auth.** Digest (MD5 / SHA-256, qop=auth) or Basic, over a per-recorder serial connection with 150 ms pacing.
- **V02: never lock DVR accounts.**
  - At most `WM_RECORDER_AUTH_FAILURE_LIMIT` (1..3) rejected credential sets. A stale cached nonce is retried once and not counted.
  - After that, polling stops until the host or credentials change.
  - A detected lockout backs off for `WM_RECORDER_LOCKOUT_BACKOFF_SECS`.
  - No API login is attempted while any RTSP camera of the recorder is in `auth_failed`.
- **Network.** The SSRF destination policy applies to every request.

**Live (V03).** Opens no extra DVR connections. HLS is packaged from the ring buffer; MJPEG and snapshots come from the frame hub.

**Playback.**

- **`source=auto`.** Uses the buffer when its coverage is ≥ 0.9 or the camera has no recorder; otherwise the DVR.
- **DVR source.** Built from the vendor RTSP playback URL in DVR local time with the clock offset applied:
  - Dahua `/cam/playback?channel=&subtype=&starttime=YYYY_MM_DD_HH_MM_SS&endtime=`
  - Hikvision `/Streaming/tracks/{ch}01?starttime=…Z` (local-time quirk, `WM_HIKVISION_TIMES_ARE_LOCAL`)
  - Uniview `/c{ch}/b{epoch}/e{epoch}/replay/`
  - XMEye only if `WM_XMEYE_PLAYBACK=true` (unverified)
- **DVR session limits.** Each DVR playback takes one recorder session permit (V03) and one `WM_PLAYBACK_MAX_DVR_SESSIONS` slot. When either is unavailable, `auto` falls back to the buffer.
- **Teardown.** Sessions are torn down after 120 s idle or 3 h total.

**Escrow (BL-01).**

- **Armed** means any one of: panic/lockdown active, an arm override (`PUT arm-state`), or the `WM_ESCROW_AFTER_HOURS` window in site-local time.
- **Trail.** Armed or hinted cameras upload the newest frame every `WM_ESCROW_KEYFRAME_INTERVAL_SECS`.
- **Offline alarm.**
  - Fires when an armed camera has had no frame for `WM_ESCROW_OFFLINE_ALARM_SECS`.
  - At budget level 3, the threshold is `max(offline, 2 × snapshot interval + rtsp timeout + 10 s)`.
  - One alarm per recorder outage.
- **Spool (P04).** Bounded by `WM_ESCROW_SPOOL_MAX_MB` and `WM_ESCROW_RETENTION_HOURS`. Oldest items are dropped first, and drops are counted in the manifest.

**Bandwidth (BL-21).**

- **Metering.** Per-site bytes pulled by this shard: ring-buffer sub+main, DVR playback copies and snapshot polls.
- **Periods.** Per site-local day and month.
- **Auto levels.** At usage ratios ≥ `WM_BANDWIDTH_STEP_RATIOS` (default 0.8 / 0.9 / 1.0):
  1. 1 fps decode and no main stream.
  2. Keyframe-only decode.
  3. Snapshot polling: connect, grab one keyframe, disconnect, every `WM_BUDGET_SNAPSHOT_INTERVAL_SECS`.
- **Fixed modes.** `saver` = level 1, `event_only` = level 3, `normal` = 0.
- **Emergency.** Panic/lockdown lifts the floor.

---

## 8. Environment variables (all optional)

| Variable | Default | Meaning |
|---|---|---|
| `WM_MEDIA_TOKEN_SECRET` | derived from `WM_INTERNAL_API_TOKEN` | HMAC key for media URLs (≥ 32 chars). Must be the same on all shards. |
| `WM_LIVE_TOKEN_TTL_SECS` | `300` | Live media token lifetime (renew before expiry) |
| `WM_LIVE_IDLE_SECS` | `30` (5..600) | Idle teardown |
| `WM_LIVE_DEFAULT_SECONDS` / `WM_LIVE_MAX_SECONDS` | `1800` / `7200` | Session length default and cap (`max_seconds` clamped to 30..max) |
| `WM_LIVE_MAX_VIEWERS_PER_CAMERA` / `_PER_TENANT` | `8` / `32` | Above the limit, sessions are snapshot-only (`max_viewers`) |
| `WM_LIVE_MAX_SESSIONS_TOTAL` | `512` | Per shard, live and playback each. Over the cap: 503. |
| `WM_LIVE_PLAYLIST_SEGMENTS` | `4` (3..12) | Live playlist window |
| `WM_MEDIA_CACHE_MB` | `256` (16..8192) | Packaged fMP4 fragment cache |
| `WM_PLAYBACK_MAX_RANGE_SECS` | `7200` | Max playback range (search allows 7 days) |
| `WM_PLAYBACK_TOKEN_TTL_SECS` | `600` | Playback media token lifetime |
| `WM_PLAYBACK_DVR_ENABLED` | `true` | Allow DVR-archive playback |
| `WM_PLAYBACK_MAX_DVR_SESSIONS` | `8` | Concurrent DVR playback copies per shard |
| `WM_XMEYE_PLAYBACK` | `false` | Enable the unverified XMEye RTSP playback URL |
| `WM_HIKVISION_TIMES_ARE_LOCAL` | `true` | ISAPI search and playback times are DVR local time despite the `Z` |
| `WM_RECORDER_POLL_ENABLED` | `true` | BL-02 polling |
| `WM_RECORDER_POLL_SECS` | `300` (≥ 30) | Health poll interval |
| `WM_RECORDER_COVERAGE_POLL_SECS` | `3600` | 24 h recording search interval |
| `WM_RECORDER_HTTP_TIMEOUT_SECS` | `8` | Per-request connect timeout (total 2×) |
| `WM_RECORDER_CLOCK_DRIFT_ALERT_SECS` | `120` | `clock_drift` issue threshold |
| `WM_RECORDER_RECORDING_LOOKBACK_SECS` | `900` | Window used for "is recording now" |
| `WM_RECORDER_AUTH_FAILURE_LIMIT` | `1` (1..3) | V02 rejected-credential budget before polling stops |
| `WM_RECORDER_LOCKOUT_BACKOFF_SECS` | `3600` | Back-off after a detected account lock |
| `WM_RECORDER_DEFAULT_UTC_OFFSET_MINUTES` | `330` | Site offset when `sites.timezone` is unknown (IST) |
| `WM_ESCROW_ENABLED` | `true` | BL-01 |
| `WM_ESCROW_BUCKET` / `WM_SNAPSHOTS_BUCKET` | `evidence` / `snapshots` | Storage buckets |
| `WM_ESCROW_AFTER_HOURS` | `21:00-09:00` | Default armed window in site-local time (`off` or empty disables it) |
| `WM_ESCROW_KEYFRAME_INTERVAL_SECS` | `10` (1..3600) | Trail interval |
| `WM_ESCROW_OFFLINE_ALARM_SECS` | `15` (3..600) | Video-loss time before the armed alarm |
| `WM_ESCROW_RETENTION_HOURS` | `72` | Max age of spooled items |
| `WM_ESCROW_SPOOL_MAX_MB` | `512` | Spool bound (P04) |
| `WM_ESCROW_UPLOAD_CONCURRENCY` | `4` | Parallel uploads |
| `WM_ESCROW_CLIP_PRE_SECS` / `_POST_SECS` | `30` / `60` | Hint key-clip window |
| `WM_ESCROW_MANIFEST_FLUSH_SECS` | `30` | Manifest batching |
| `WM_BANDWIDTH_REPORT_SECS` | `300` | Periodic bandwidth report |
| `WM_BANDWIDTH_DEFAULT_DAILY_MB` / `_MONTHLY_MB` | `0` / `0` | Default budgets (0 = unlimited) |
| `WM_BANDWIDTH_STEP_RATIOS` | `0.8,0.9,1.0` | Usage ratios for levels 1/2/3 (strictly increasing) |
| `WM_BUDGET_SNAPSHOT_INTERVAL_SECS` | `60` (5..3600) | Level-3 snapshot polling interval |

---

## 9. Metrics (Prometheus, prefix `wm_sg_`)

- **Live sessions:** `live_sessions{mode}`, `live_sessions_created_total{mode,quality}`, `live_sessions_rejected_total{reason}`,
  `live_sessions_closed_total{kind=live|playback,reason}`.
- **Media serving:** `media_requests_total{kind,status}`, `media_bytes_served_total{kind}`,
  `media_package_seconds{source=live|playback|mp4|dvr_copy}`, `media_cache_bytes`, `media_token_rejected_total{reason}`.
- **Playback and search:** `playback_sessions{source}`, `playback_created_total{source,format}`,
  `recordings_queries_total{source,outcome}`.
- **Recorder health:** `recorder_polls_total{api,outcome}`, `recorder_api_requests_total{api,status}`,
  `recorder_hdd_free_ratio`, `recorder_clock_offset_seconds`, `recorder_channels_recording` and `recorder_poll_stopped`, all labelled `{tenant_id,recorder_id}`.
- **Escrow:** `escrow_objects_total{kind,outcome}`, `escrow_spool_bytes`, `escrow_spool_items`, `escrow_armed_cameras`,
  `escrow_offline_alarms_total`, `escrow_upload_seconds{kind}`.
- **Bandwidth:** `bandwidth_site_kbps`, `bandwidth_site_bytes_total`, `bandwidth_budget_ratio` and `bandwidth_budget_level`, all labelled `{tenant_id,site_id}`,
  plus `bandwidth_events_total{event}`.

---

## 10. Known gaps

- **LL-HLS.** No partial segments (`EXT-X-PART`). Latency is about 3 × 2 s segments. Blocking reload works at segment granularity.
- **WebRTC.** Not implemented; `mode: webrtc` is served as HLS.
- **Session state.** Live and playback sessions, arm overrides and hint state are in memory per shard. A shard restart drops them: viewers get 410, and the gateway must re-send arm state. Budgets persist on local disk.
- **XMEye.** RTSP playback is unverified and off by default. XMEye health needs an ONVIF port (`recorders.http_port`).
- **Recorder search.** ONVIF Profile G search returns recording extents (earliest/latest), not per-gap spans. Hikvision and Dahua return real spans.
- **Hint clip timing.** The hint key clip waits for its post-roll inside the shard. If the shard restarts during the wait, the clip is lost (the keyframe trail is not).
- **WORM storage.** Supabase Storage has no object lock (see §5).

## 11. v1.2.1 additions
- **Deterrence outputs** (`src/deterrence.rs`):
  - Durable `stream-gateway-deterrence` on `WM_CMD` (`wm.cmd.deterrence.>`). The durable is shared by every shard; any shard can execute a command because recorder credentials come from the full recorder index. A target that is not loaded yet is redelivered with backoff. On the last delivery it is reported `failed`.
  - Alarm outputs: Hikvision `PUT /ISAPI/System/IO/outputs/{n}/trigger`, Dahua `configManager.cgi AlarmOut[n].Mode`, ONVIF `SetRelayOutputState`. They are switched on for the requested duration and then off.
  - Talk-down: the clip is fetched over https (≤ 2 MiB) and transcoded by ffmpeg to G.711 µ-law 8 kHz. It plays through Hikvision TwoWayAudio or Dahua `audio.cgi`.
  - There is a per-target minimum gap (`WM_DETERRENCE_MIN_GAP_SECS`, 10 s), and results are idempotent per trigger.
  - Results are published on `wm.event.deterrence.<t>` (`event.deterrence.result.json`, `Nats-Msg-Id = deter-result:<trigger_id>`).
  - Env: `WM_DETERRENCE_ENABLED` (true), `WM_NATS_DETERRENCE_CONSUMER`. Metric `wm_sg_deterrence_total{status}`.
- **State on start:** with `WM_GATEWAY_INTERNAL_URL` set, each shard pulls `GET /internal/v1/stream-state` (internal bearer) on start and applies the arm overrides and bandwidth budgets, retrying with backoff from 2 s to 60 s. This closes the "gateway must re-send arm state" gap in §10.
- `recording_gap` issues use rule id `platform.health.recording_gap`, which the gateway turns into alerts.
