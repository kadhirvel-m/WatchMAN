# stream-gateway

Rust service (tokio + axum) that is the **single owner of every DVR/NVR RTSP connection** in WatchMAN.
For each camera it:

- keeps one upstream session per stream. The substream is always connected. The main stream is connected only when the camera has `use_main_stream` set and the recorder's session budget allows it (V03).
- stream-copies the video into a rolling 2 s MPEG-TS **segment ring buffer**, with a hard quota per camera.
- decodes the substream once to JPEG and fans it out to any number of MJPEG/snapshot consumers (vision workers, web) over `tokio::broadcast`.
- cuts evidence clips (MP4 with faststart, SHA-256) and uploads them to Supabase Storage.
- publishes camera health on NATS. When NATS is down, outbound messages go to a bounded disk spool.

Contracts: `contracts/README.md` §1–2 and `contracts/schemas/{health.camera,health.service,cmd.clip.request,cmd.clip.ready,dlq}.json`.
Failure modes owned here: V01–V04, V07–V11, P04, P08 (see the table below).

## Architecture

```
               ┌──────────── per camera (own tokio task, panic-isolated) ────────────┐
DVR ──RTSP──▶  │ Supervisor ── state machine + backoff + watchdogs + degrade ctrl     │
 (1 session    │    │ spawns/kills                                                    │
  per stream)  │    ▼                                                                 │
               │ ffmpeg (child) ──-c copy──▶ incoming/seg_N.ts ──rename──▶ ring buffer │──▶ clips (concat→mp4, sha256, upload)
               │        └─decode sub─▶ JPEG pipe ──▶ FrameHub (broadcast) ─────────────│──▶ /mjpeg  /snapshot.jpg
               │        └─stderr: segment list, -progress, stream info ─▶ live stats  │──▶ health (state change + 30 s)
               └──────────────────────────────────────────────────────────────────────┘
Registry ◀── Postgres (cameras+recorders+sites+tenants, wm.get_camera_credentials) ◀── reload on wm.cmd.config.changed.<tenant> + every 5 min
Publisher ──▶ JetStream (ack) ──fallback──▶ disk spool (FIFO replay)        Disk monitor ──▶ V11 alert at 85 %, emergency eviction at 95 %
```

| Module | Responsibility |
|---|---|
| `config.rs` | `WM_*` env config (figment) with validation |
| `camera.rs`, `rtsp_url.rs` | Camera model and per-vendor RTSP URL builders (XMEye/XiongMai, Dahua/CP Plus, Hikvision/Prama, Uniview, generic ONVIF template). Credentials are percent-encoded and wrapped in `SecretUrl` |
| `secret.rs` | `Secret` / `SecretUrl` (redacted `Debug`/`Display`, zeroized). Scrubs credentials from ffmpeg output |
| `source.rs` | `CameraSource` trait with three implementations: `PgSource` (real Supabase schema), `FileSource` (JSON) and `StaticSource` (tests) |
| `registry.rs` | Reconciles the cameras in the DB with the running supervisors (add, update, remove), with a mass-deletion safety guard |
| `supervisor.rs` | Per-camera task: one ffmpeg pipeline per stream, a recorder session budget, panic restart, and a drop guard that kills ffmpeg |
| `state.rs`, `backoff.rs`, `circuit.rs` | Pure state machine (connecting/online/degraded/offline/auth_failed/unreachable/disabled), backoff with jitter, circuit breaker |
| `media/ffmpeg.rs`, `media/pipeline.rs` | ffmpeg argument builder, stderr parser and failure classifier (401→auth, 453/503→overloaded, …), child process runner |
| `media/jpeg.rs`, `media/frames.rs` | JPEG stream splitter, frame hub, fps throttle and downscaler |
| `segments.rs`, `runtime.rs` | Segment index (gateway receive timestamps), quota ring buffer, clip range selection, watchdogs, adaptive degrade |
| `clips.rs`, `storage.rs`, `media/tools.rs` | Clip cutting, SHA-256, Supabase Storage upload (retries and circuit breaker), local store for dev |
| `bus.rs`, `spool.rs`, `nats.rs` | JetStream publisher, disk spool, clip consumer (durable, explicit ack, progress acks, DLQ) and config listener |
| `http.rs` | Internal API, bearer auth, tenant scoping, RFC 9457 errors |
| `disk.rs`, `metrics.rs`, `telemetry.rs` | Disk monitor, Prometheus metrics, JSON logs with the contract fields, OpenTelemetry with W3C traceparent over NATS |

## HTTP API (port 8090, cluster-only)

All `/v1/*` routes require `Authorization: Bearer $WM_INTERNAL_API_TOKEN` (contract v1.1 R5; `WM_INTERNAL_TOKEN` is accepted as the legacy name); the comparison is constant-time.
The optional `X-WM-Tenant-Id: <uuid>` header scopes a request to one tenant. A camera that belongs to another tenant returns **404**, so ids of other tenants are never disclosed.

| Route | Notes |
|---|---|
| `GET /v1/cameras/{id}/snapshot.jpg?quality=sub\|main&max_age_s=10` | Returns the latest decoded frame. `main` grabs a frame from the newest main-stream segment, so it opens no extra DVR session, and falls back to `sub`. Headers: `X-WM-Frame-Ts`, `X-WM-Quality`. Returns 503 with `Retry-After` when the frame is stale |
| `GET /v1/cameras/{id}/mjpeg?fps=1..15&width=` | `multipart/x-mixed-replace; boundary=wmframe`, with an `X-WM-Frame-Ts` header on each part. Decoding is shared, slow clients skip frames, and the stream ends after 60 s without frames. Limits apply per camera and globally |
| `POST /v1/clips` | Body is `cmd.clip.request`. Returns 202, or 200 with the cached result for a duplicate `request_id`. The result is published asynchronously on `wm.cmd.clip.ready.<tenant>`. Returns 422 for an invalid window and 404 for an unknown camera or tenant mismatch |
| `GET /v1/cameras[?tenant_id=]` | Status list: state, reason, fps_in, bitrate, buffer range and bytes, media info, degrade level, PTS drift |
| `POST /v1/cameras/{id}/reconnect` | 202. Operator reset, which also clears a V02 auth stop |
| `GET /v1/emergency` | Active emergency commands seen on `WM_CTRL` (R2), with this replica's shard index/count; `X-WM-Tenant-Id` limits it to global + that tenant |
| `GET /healthz` · `GET /readyz` · `GET /metrics` | Liveness, readiness, and Prometheus metrics, including `wm_stream_gateway_http_requests_total{route,method,status}` and `wm_stream_gateway_http_request_duration_seconds` (R8) (`/metrics` needs no auth unless `WM_METRICS_REQUIRE_AUTH=true`) |

### Live video, playback, recorder health, escrow, bandwidth (BL-01, BL-02, BL-21)

Full contract: `contracts/additions/stream-gateway.md` (schemas in `contracts/additions/schemas/stream-gateway/`).

| Route | Notes |
|---|---|
| `POST/GET /v1/cameras/{id}/live-sessions`, `GET/DELETE …/{sid}`, `POST …/{sid}/renew` | Live sessions (HLS fMP4 / MJPEG / snapshot) with signed short-lived media URLs. Viewer limits per camera, per tenant and per shard; idle teardown. No extra DVR session (V03) |
| `GET /v1/cameras/{id}/recordings?from&to&source=` | Buffer + DVR (ISAPI / Dahua CGI / ONVIF Profile G) segments and gaps, corrected for clock skew (V07) |
| `POST /v1/cameras/{id}/playback`, `GET/DELETE …/{pid}` | HLS VOD/EVENT or MP4 from the ring buffer or the DVR archive (vendor RTSP playback URL) |
| `PUT/GET /v1/sites/{site}/arm-state`, `POST /v1/cameras/{id}/escrow/hints` | Evidence escrow: keyframe trail to `evidence`, plus the offline-while-armed alarm |
| `PUT/GET /v1/sites/{site}/bandwidth-budget`, `GET /v1/bandwidth` | Uplink meter and auto-degrade (low fps → keyframes → snapshot polling) |
| `GET /v1/recorders`, `GET /v1/recorders/{id}/health` | Recorder health (HDD, recording, gaps, clock, firmware); V02-safe polling |
| `GET /v1/media/{camera}/{token}/…` | **No bearer.** `index.m3u8`, `live/{q}.m3u8[?_HLS_msn]`, `live/{q}/{init-sig.mp4\|seq.m4s}`, `mjpeg`, `snapshot.jpg`, `vod.m3u8`, `pb/…`, `playback.mp4`. Authorised by the HMAC token; a closed session returns 410 |

New publishers: `wm.health.recorder.<tenant>`, `wm.health.bandwidth.<tenant>`, `wm.event.escrow.<tenant>`, and `wm.event.detected.<tenant>` (rule `platform.health.recorder_offline_armed`). These need the NATS publish permissions listed in the contract doc. The new `WM_*` variables (live, playback, recorder, escrow, bandwidth) are documented in §8 of the contract doc.

**Deployment security:** run only behind a NetworkPolicy that allows the vision-worker, gateway, ai-brain and Prometheus pods, or behind an mTLS mesh such as Linkerd or Istio. The service binds plain HTTP inside the pod. The bearer token is the second layer of defence.

## NATS

| Subject | Direction | Notes |
|---|---|---|
| `wm.health.camera.<tenant>` | publish | Sent on every state or reason change and every `WM_HEALTH_INTERVAL_SECS` (30 s). Each message has a UUIDv7 `Nats-Msg-Id` and a `traceparent` header |
| `wm.health.service.stream-gateway` | publish | Every 30 s. Checks: disk (V11 alert at 85 %), nats (spool depth), cameras online |
| `wm.cmd.clip.request.<tenant>.<camera>` | consume | `WM_CMD` is a work-queue (R1). The stream's subject transform appends `fnv1a32(camera_id) % WM_STREAM_GATEWAY_SHARDS`, and each replica pulls only from its own bootstrap-created durable `stream-gateway-clip-request-<WM_WORKER_INDEX>` (filter `wm.cmd.clip.request.*.*.<n>`). Explicit ack, `max_deliver=8`, NAK delays 5/15/30/60/120/300/600 s, `+WPI` progress acks every 2 s (the server normalises `ack_wait` to `backoff[0]` = 5 s). Each delivery is checked: subject tenant/camera must equal the payload (else DLQ + term, tenant isolation) and the camera must be owned by this shard (else NAK; DLQ on the last delivery). `panic`/`evidence` clips and clips for cameras under an active panic/lockdown use a separate priority lane. Malformed messages go to `wm.dlq.wm.cmd.clip.request.<tenant>.<camera>` |
| `wm.cmd.clip.ready.<tenant>` | publish | Status `ok`, `partial` or `failed`. `Nats-Msg-Id = clip-ready-<request_id>`, which makes it idempotent |
| `wm.cmd.config.changed.<tenant>` | `WM_CTRL` ordered consumer | Per-replica ephemeral ordered consumer (DeliverNew, R1). Kinds `camera`, `subscription` and `flags` trigger a debounced (500 ms) reload of that tenant |
| `wm.cmd.deterrence.<tenant>` | consume (v1.2.1) | Durable `stream-gateway-deterrence` on `WM_CMD`, shared by every shard. Drives DVR alarm outputs (Hikvision ISAPI, Dahua CGI, ONVIF relay) for `duration_s`, plays talk-down audio (Hikvision TwoWayAudio, Dahua `audio.cgi`; ffmpeg µ-law), and keeps a per-output minimum gap. Malformed or cross-tenant messages are terminated; a target that is not loaded yet is naked with backoff (`src/deterrence.rs`) |
| `wm.event.deterrence.<tenant>` | publish (v1.2.1) | One result per trigger (`event.deterrence.result.json`, `Nats-Msg-Id = deter-result:<trigger_id>`), consumed by the gateway |
| `wm.cmd.emergency.<tenant\|global>` | `WM_CTRL` ordered consumer | R2 payload (legacy `{type,id}` / `"type:id"` scopes tolerated). A tenant subject can never carry a global or foreign-tenant scope. Recording and frame fan-out never stop; active panic/lockdown raises clip priority. Gauge `wm_sg_emergency_active{action}` |

Sharding (R9): this replica supervises only cameras with `fnv1a32(camera_id) % WM_WORKER_COUNT == WM_WORKER_INDEX` (canonical lowercase UUID bytes, identical to the NATS `partition()` transform and to vision-worker's addressing of `stream-gateway-<n>.stream-gateway-headless:8090`). Streams and durables are defined only by `infra/nats` (dev: `WM_NATS_AUTO_CREATE=true` creates the identical definitions).

## Configuration (`WM_*`)

| Variable | Default | Notes |
|---|---|---|
| `WM_INTERNAL_API_TOKEN` (or `WM_INTERNAL_TOKEN`) | **required** | At least 32 characters (R5) |
| `WM_WORKER_INDEX` / `WM_WORKER_COUNT` (alias `WM_STREAM_GATEWAY_SHARDS`) | from pod hostname ordinal / `1` | Shard ownership (R9). The shard count must equal the StatefulSet replicas and the NATS bootstrap `WM_STREAM_GATEWAY_SHARDS` (ConfigMap `wm-common`). Either name may be set; startup fails if both are set and disagree |
| `WM_NATS_CLIP_CONSUMER` | `stream-gateway-clip-request` | Durable prefix; the shard durable is `<prefix>-<index>` |
| `WM_DEST_DENY_CIDRS` | `10.42.0.0/16,10.43.0.0/16,10.10.10.0/24,10.10.30.0/24,10.10.99.0/24,10.199.0.0/16` | SSRF guard: camera/recorder destinations in these ranges (k3s pods/services, office server/staff/mgmt VLANs, WireGuard tunnel /32s) are refused. Loopback, link-local/metadata (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`), unspecified, multicast and broadcast are always refused. Every resolved address must pass; plain `rtsp://` is pinned to the checked IP (anti DNS-rebinding). Refusals count in `wm_sg_dest_blocked_total` |
| `WM_DEST_ALLOW_CIDRS` | `10.200.0.0/16` | Overrides the deny list (WireGuard per-site routed ranges); never overrides the always-refused set |
| `WM_NATS_AUTO_CREATE` | `false` | Dev only: create `WM_CMD`/`WM_CTRL` and the shard durable if missing |
| `WM_DETERRENCE_ENABLED`, `WM_NATS_DETERRENCE_CONSUMER`, `WM_DETERRENCE_MIN_GAP_SECS` | `true`, `stream-gateway-deterrence`, `10` | v1.2.1 deterrence consumer |
| `WM_GATEWAY_INTERNAL_URL` | – | v1.2.1: on start, pull arm overrides and bandwidth budgets from `GET /internal/v1/stream-state` (internal bearer, backoff 2–60 s) instead of waiting for the 5-min resync (`src/stream_state.rs`) |
| `WM_HTTP_ADDR` | `0.0.0.0:8090` | |
| `WM_CAMERA_SOURCE` | `postgres` | `postgres` or `file` |
| `WM_DATABASE_URL` | required for postgres | Service role. Reads `public.cameras/recorders/sites/tenants` and calls `wm.get_camera_credentials()` |
| `WM_SECRETS_KEK` | – | Sets `wm.kek` for the pgcrypto secret backend (at least 32 characters). Not needed with Vault |
| `WM_CAMERAS_FILE` | – | JSON array of camera configs (see `examples/cameras.example.json`) |
| `WM_REGISTRY_REFRESH_SECS` | `300` | Safety-net full reload. Retries every 10 s until the first load succeeds |
| `WM_NATS_URL`, `WM_NATS_CREDS_FILE`, `WM_NATS_TOKEN` | – | Without NATS, messages go to the spool only |
| `WM_SUPABASE_URL`, `WM_SUPABASE_SERVICE_ROLE_KEY` | – | Clip upload. `https` is required in production. Without them, clips are written to `$WM_DATA_DIR/objects` |
| `WM_STORAGE_BUCKET` | `clips` | |
| `WM_DATA_DIR` | `/var/lib/wm-stream-gateway` | Holds the segment buffers, the spool and tmp files. Use a dedicated volume |
| `WM_SEGMENT_SECONDS` | `2` | 1–10. Segments are cut at the next keyframe |
| `WM_CAMERA_QUOTA_MB` | `1024` | Hard ring-buffer quota for each camera and quality |
| `WM_DISK_ALERT_RATIO` / `WM_DISK_EMERGENCY_RATIO` | `0.85` / `0.95` | Above the emergency ratio, the globally oldest data is evicted until usage falls to the ratio minus 5 % |
| `WM_SPOOL_DIR`, `WM_SPOOL_MAX_MB` | `$DATA/spool`, `256` | The oldest messages are dropped when the spool is full (`wm_sg_spool_dropped_total`) |
| `WM_FFMPEG_PATH`, `WM_FFPROBE_PATH` | `ffmpeg`, `ffprobe` | |
| `WM_FRAME_MAX_WIDTH`, `WM_JPEG_QUALITY` | `1280`, `5` | Decoder output size and ffmpeg qscale (2–31) |
| `WM_RTSP_TIMEOUT_SECS` | `10` | RTSP socket timeout |
| `WM_STALL_TIMEOUT_SECS`, `WM_FREEZE_SECS` | `15`, `30` | V04: no frames or PTS not advancing, and identical frames |
| `WM_HEALTH_INTERVAL_SECS` | `30` | |
| `WM_MAX_CLIP_SECONDS` | `120` | Capped at 120 by contract |
| `WM_CLIP_CONCURRENCY`, `WM_CLIP_POST_ROLL_WAIT_SECS`, `WM_CLIP_OK_COVERAGE` | `2`, `150`, `0.95` | |
| `WM_MJPEG_MAX_CLIENTS_PER_CAMERA`, `WM_MJPEG_MAX_CLIENTS_TOTAL` | `8`, `256` | |
| `WM_BACKOFF_INITIAL_MS`, `WM_BACKOFF_MAX_MS` | `1000`, `60000` | V01 |
| `WM_AUTH_FAILURE_LIMIT`, `WM_UNREACHABLE_AFTER`, `WM_SUBSTREAM_ONLY_RETRY_SECS` | `3`, `3`, `30` | V02, V01, V03 |
| `WM_LOG_LEVEL`, `WM_LOG_FORMAT` | `info`, `json` | JSON lines with `ts, level, service, msg, tenant_id, site_id, camera_id, trace_id` |
| `WM_OTEL_EXPORTER_OTLP_ENDPOINT` | – | OTLP over HTTP (`/v1/traces` is appended) |
| `WM_METRICS_REQUIRE_AUTH`, `WM_SHUTDOWN_GRACE_SECS`, `WM_ENVIRONMENT` | `false`, `20`, `production` | |

## Run and test

```bash
cargo fmt --check && cargo clippy --all-targets -- -D warnings
cargo test                       # unit + e2e (needs ffmpeg/ffprobe on PATH; apt-get install -y ffmpeg)
scripts/pg_contract_test.sh      # registry SQL vs real supabase/migrations on a throw-away PG16 (no Docker)
WM_INTERNAL_TOKEN=$(openssl rand -hex 24) WM_CAMERA_SOURCE=file \
  WM_CAMERAS_FILE=examples/cameras.example.json WM_DATA_DIR=/tmp/sg cargo run
docker build -t watchman/stream-gateway .     # LGPL static ffmpeg; pin FFMPEG_LGPL_URL/SHA256 in CI
```

The e2e tests (`tests/e2e.rs`) generate synthetic H.264 with ffmpeg `testsrc`, or a static colour for the freeze test. They run it through the **same ffmpeg pipeline** as production, using a file input instead of RTSP. They also use:

- a fake Supabase Storage server.
- a fake RTSP server that answers 401 or 453, which drives the real ffmpeg RTSP client.
- a closed port for the unreachable case.

The `mediamtx` binary could not be downloaded in the build sandbox because GitHub is blocked. The RTSP client error paths are covered through the fake RTSP server instead.

## Failure-mode coverage

| ID | Behaviour implemented | Tests |
|---|---|---|
| V01 | Backoff 1→2→…→60 s with ±20 % jitter that never exceeds the cap. `unreachable` after 3 consecutive network failures. Backoff resets after 30 s of stable streaming. Health published on every change | `test_V01_backoff_doubles_and_caps_at_60s`, `test_V01_jitter_is_bounded_…`, `test_V01_unreachable_after_three_failures_…` (unit + e2e), `test_V01_classifies_network_errors_as_unreachable` |
| V02 | RTSP 401/403 sets `auth_failed`. After 3 auth failures there are **no more attempts** until a config change (password or fingerprint) or an operator reconnect | `test_V02_auth_failure_stops_retrying_after_three`, `test_V02_config_change_resumes_after_auth_stop`, e2e `test_V02_auth_failure_stops_retrying_until_config_change` (fake RTSP), `test_V02_classifies_401_as_auth` |
| V03 | One session per stream per channel, owned only by the supervisor, with a per-recorder session budget (`recorders.max_sessions`). On 453/503 the camera becomes `degraded`, drops to substream only, and retries after 30 s. Main-stream failures never kill the substream. A drop guard prevents orphaned ffmpeg processes | `test_V03_connection_limit_switches_to_substream_only…`, `test_V03_session_budget_limits_sessions_per_recorder`, e2e `test_V03_connection_limit_degrades_and_waits_30s` |
| V04 | Frozen stream detection by identical frame hash for `WM_FREEZE_SECS`, PTS (`out_time`) not advancing, or no frames. The camera goes to `degraded` and reconnects | `test_V04_watchdog_detects_frozen_frames_and_stall`, `test_V04_pts_stall_detected`, e2e `test_V04_frozen_stream_is_detected_and_reconnected` |
| V07 | Segment times are the **gateway receive time**, not the DVR clock. They are clamped to stay monotonic, and DVR PTS jumps are capped. Clip cutting uses the gateway's own index. PTS drift is reported as `pts_drift_ms` | `test_V07_stamp_uses_gateway_time_and_clamps_overlap`, `test_V07_dvr_pts_jump_does_not_affect_index` |
| V08 | Codec and resolution are parsed per connection. A change mid-stream is detected from JPEG dimensions, renegotiated by a pipeline restart and counted. Clips spanning a change keep the largest consistent run and are marked `partial`. A supervisor panic is caught and restarted after 5 s while the other cameras keep running | `test_V08_resolution_change_is_flagged`, `test_V08_selection_keeps_largest_homogeneous_run`, `test_V08_classify_media_change_is_partial`, e2e `test_V08_panic_in_one_camera_task_is_isolated_and_restarted`, e2e isolation with a broken camera |
| V09 | Instantaneous input speed (Δpts/Δwall) is smoothed with an EWMA. Below 0.85× for 20 s the camera steps to level 1 (decode at 1 fps and stop main-stream recording, which is the step that actually saves bandwidth). A further step goes to level 2 (keyframe-only decode). Status is `degraded`. Recovery needs 180 s at ≥ 0.97×, and level changes are at least 60 s apart | `test_V09_degrade_steps_down_on_sustained_low_bandwidth_and_recovers`, `test_V09_brief_dips_do_not_degrade`, `test_V09_degraded_and_recovered_events` |
| V10 | Coverage of 95 % or more gives `ok`. Lower coverage gives `partial`, with the gaps listed in `error`. A window outside the buffer gives `failed` with `not_in_buffer` and a **snapshot fallback** (`snapshot_key`): the nearest recorded frame within ±5 min, or the live frame. Requests over 120 s are rejected | `test_V10_*` (unit), e2e `test_V10_clip_partial_and_failed_with_snapshot_fallback` |
| V11 | Hard ring-buffer quota for each camera and quality, evicted oldest first. Clip jobs hard-link their segments so eviction cannot break a cut. Filesystem usage is exported as a metric, with an alert log and service health `degraded` at 85 %. Above 95 %, the globally oldest data is evicted. Orphaned buffers are purged | `test_V11_ring_buffer_quota_evicts_oldest_first`, `test_V11_quota_shrink_…`, `test_V11_emergency_evict_bytes`, `test_V11_usage_ratio_and_bytes_to_free` |
| P04 | Every publish waits for the JetStream ack. On failure the message goes to the bounded disk spool (atomic files, FIFO). Replay runs on reconnect and preserves order: new messages queue behind the backlog. The spool survives restarts | `test_P04_spool_persists_and_replays_fifo_across_restart`, `test_P04_spool_is_bounded_and_drops_oldest`, `test_P04_publish_spools_when_nats_down…`, e2e `…_and_P04_spool_replay` |
| P08 | The SHA-256 of the exact uploaded MP4 bytes goes into `cmd.clip.ready`. Uploads use `x-upsert` and are idempotent per `request_id` | `test_P08_sha256_of_file`, e2e checks the hash against the stored bytes |
| P03 | If the DB is down, cameras keep running on the last known config and reloads retry. An empty result while cameras are running is refused (safety guard) | Covered by the reconcile logic. The real SQL is verified by `scripts/pg_contract_test.sh` |

## Security notes

- Credentials exist decrypted only in memory, inside the `Secret` type, which is zeroized on drop and never shown by `Debug`/`Display`. They are percent-encoded into URLs. ffmpeg stderr is scrubbed of the raw password, the encoded password, `user:pass@` and `password=` before it is logged.
- **ffmpeg argv contains the RTSP URL.** Inside the container only the same UID can read `/proc/<pid>/cmdline`. Run one service per pod with a non-root UID (10001), `readOnlyRootFilesystem`, and no shell access for other workloads.
- Hosts and templates are validated, so they cannot inject URL structure. Only `rtsp`/`rtsps` templates with known placeholders are accepted. Object keys are generated from UUIDs and validated before upload.
- Tenant isolation: a clip request must match the camera's `tenant_id` and `site_id`, and `X-WM-Tenant-Id` scoping applies on every camera route.
- The request body limit is 64 KiB, and the `Authorization` header is marked sensitive in traces.

## ffmpeg licensing

The gateway **does not link** FFmpeg. It runs `ffmpeg`/`ffprobe` as separate processes and only uses decoders, demuxers, the mjpeg encoder and the mp4/mpegts muxers, all of which are LGPL. The Docker image downloads an **LGPL-only static build** (BtbN `*-lgpl` variant) and fails the build if `--enable-gpl` appears in its configuration.

Distro packages (Debian/Ubuntu `ffmpeg`) are built with `--enable-gpl`. Use them only for local development (`--build-arg FFMPEG_SOURCE=debian`). Pin `FFMPEG_LGPL_URL` and `FFMPEG_LGPL_SHA256` to a dated release in CI, and ship the FFmpeg LGPL notice and a source offer with the image.

All Rust dependencies use permissive licences: MIT, Apache-2.0, BSD, ISC, Zlib, Unicode or CDLA-Permissive (`deny.toml` for `cargo deny check`).

## Known limitations

- **Resharding:** changing the replica count requires re-running the NATS bootstrap with the same `WM_STREAM_GATEWAY_SHARDS` (new per-shard durables, new partition count). Requests already partitioned for the old count are NAKed by non-owners and dead-lettered after 8 deliveries; ring buffers of moved cameras start empty on the new owner.
- **Emergency effects:** stream-gateway only prioritises clips during panic/lockdown; it does not cut clips on its own (the gateway owns the panic flow and requests clips).
- **DVR clock offset:** recorder health polls measure the DVR wall clock (`clock.offset_ms` in `wm.health.recorder`). Persisting it to `recorders.clock_offset_ms` is up to the gateway; it is used as the fallback when a poll is unavailable.
- **Live/playback:** no LL-HLS partial segments and no WebRTC. Sessions are in memory per shard. XMEye RTSP playback is unverified (off by default).
- **Clip trim accuracy:** the start of a clip is aligned to the keyframe before `from`, because there is no re-encode. The cut can start up to one GOP early. `duration_s` is measured with ffprobe.
- **Bandwidth adaptation:** RTSP cannot ask a DVR to lower its bitrate. V09 stops the main stream and reduces decode work, but the substream bitrate is set on the DVR.
- **Audio:** audio is not recorded, by design (privacy, and G.711 does not fit in MP4).
- **Unverified in this sandbox:** the Rust JetStream consumer was not run against a real NATS server (the shard partitioning, durables and permissions are exercised by `infra/nats/test.sh` with a real `nats-server`). That logic is covered by unit tests and a `MemoryBus` fake. The Docker image was not built, because the daemon was down and GitHub was unreachable.
