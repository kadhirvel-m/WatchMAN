# vision-worker

GPU video-analytics worker for WatchMAN. It pulls MJPEG frames from `stream-gateway`, batches
detection across cameras on the GPU, tracks objects, runs the jewellery / logistics / platform
rule packs, verifies events through `ai-brain`, and publishes `wm.event.detected.<tenant_id>`.
It never connects to DVRs itself (ADR 2) and never runs a VLM on continuous video.

## Architecture

```
stream-gateway ──MJPEG (X-WM-Frame-Ts)──▶ MjpegSource (per camera, reconnect + backoff)
                                            │  fps gate (BatchScheduler.due) · ring buffer of JPEGs
                                            ▼
                     decode ─▶ TamperAnalyzer (V05) + DayNightSelector (V06)
                                            ▼
              BatchScheduler: latest-frame-wins, priority+ageing, groups by model@version,
              GPU OOM => halve batch (A07) ──▶ Detector (ONNX RF-DETR / D-FINE / RT-DETR | Fake)
                                            ▼
              ByteTracker (numpy, class-aware) ─▶ secondary models on demand per active rule:
              attribute classifiers (face cover / PPE / phone), PaddleOCR plates + voting,
              RTMPose (flagged v2), YuNet+SFace consented staff faces, safe-door ROI model
                                            ▼
              CameraRuleEngine: 28 pluggable rules, crash-isolated ─▶ Suppressor (A05:
              cooldown · per-camera rate limit · storm collapse into platform.health.alert_storm)
                                            ▼
              verify (ai-brain POST /v1/verify, ≤ 8 frames, breaker; A01 fallback)
                                            ▼
              snapshot ─▶ Supabase Storage `snapshots/<tenant>/<site>/<camera>/<yyyy>/<mm>/<dd>/<event>.jpg`
              clip     ─▶ wm.cmd.clip.request.<tenant>.<camera> (main stream, ≤ 120 s; R1/R9)
              event    ─▶ wm.event.detected.<tenant> (JetStream, Nats-Msg-Id = event_id)
                          └─ NATS down ─▶ DiskSpool (bounded, priority lane) ─▶ replay (P04)
```

Control plane: `wm.cmd.config.changed.<tenant>` (hot reload, validated, P13) and
`wm.cmd.emergency.<tenant|global>` (R2 payload: pause/resume analysis, lockdown/lift_lockdown,
panic/end_panic arm the lockdown rules) arrive through a per-replica **ephemeral ordered consumer on
`WM_CTRL`** (DeliverNew, contract v1.1 R1; core-NATS fallback if JetStream is unavailable); heartbeats on
`wm.health.service.vision-worker` (dynamic shard ring). Every camera runs in its own supervised
asyncio task; a crash restarts only that camera with backoff.

Sharding: consistent hashing over worker ordinals (StatefulSet `vision-worker-<n>`) on the camera id
(the ANPR visit ledger moved to the gateway, R9, so nothing needs site co-location). Frames come from
the stream-gateway replica that owns the camera: `fnv1a32(camera_id) % WM_STREAM_GATEWAY_SHARDS` ⇒
`http://stream-gateway-<n>.<WM_STREAM_GATEWAY_HEADLESS>:8090` (byte-identical to stream-gateway and
the NATS partition transform; one shard or no headless name ⇒ `WM_STREAM_GATEWAY_URL`). `static` membership uses
`WM_WORKER_COUNT`; `dynamic` uses live heartbeats and moves a dead worker's cameras (~1/N) to the
survivors.

### Modules (`src/vision_worker/`)

| Module | Responsibility |
|---|---|
| `config.py` | `WM_*` settings (pydantic-settings, validated, fail-fast) |
| `app.py`, `__main__.py` | wiring, sharding/rebalance, supervisors, bus handlers, graceful shutdown |
| `camera_worker.py` | per-camera pipeline, secondary models, door-state model, event handling |
| `intake/mjpeg.py` | streaming multipart parser, reconnect/backoff, stall detection |
| `scheduler.py` | cross-camera GPU batching, fps targets, priority, OOM backoff |
| `models/` | `Detector` protocol, ONNX backend (TRT/CUDA/CPU), fakes, registry (pins/canary/rollback/sha256/licence), secondary models, faces |
| `tracking/` | ByteTrack + Hungarian assignment in numpy |
| `rules/` | rule framework + `jewellery.py`, `logistics.py`, `platform.py`, engine |
| `suppression.py` | A05 cooldown / rate limit / storm collapse |
| `verification.py` | ai-brain client, circuit breaker, A01 policy |
| `publisher.py` | contract payload, schema validation, clip requests, snapshots, spool replay |
| `spool.py`, `bus.py` | P04 disk spool, NATS JetStream / in-memory bus |
| `geometry.py`, `schedules.py`, `plates.py`, `tamper.py` | zones & tripwires, TZ schedules + day/night, Indian plates, tamper |
| `eval/` | replay harness + synthetic scenarios (used by `ml/eval`) |
| `health.py`, `metrics.py`, `tracing.py`, `logging_setup.py` | `/healthz` `/readyz` `/metrics` on :9100, OTel, JSON logs with PII scrubbing |

### Rules (every row of docs/07-product-spec-mvp.md that is a vision task)

| Rule id | Severity | Notes |
|---|---|---|
| `jewellery.security.covered_face_entry` | high | door zone, business hours, helmet/mask/covered-face classifier |
| `jewellery.security.after_hours_intrusion` | critical | outside hours or during emergency lockdown |
| `jewellery.security.safe_opening` | info / high | door-state ROI model; high if outside allowed hours or no authorised staff; clip always |
| `jewellery.security.crowd_distraction` | high | v1.5: ≥N customers, ≤M staff, rapid movement |
| `jewellery.counter.tray_out_too_long` | high | gap-tolerant presence timer |
| `jewellery.counter.customer_alone_with_tray` | high | tray + customer side occupied + staff side empty |
| `jewellery.counter.counter_unattended` | medium | staff zone empty during hours |
| `jewellery.counter.tray_count` | info / high | v1.5: out vs in per session (tripwire or presence) |
| `jewellery.counter.item_swap_suspicion` | high | v2, flag `item_swap_v2`, RTMPose tray→pocket, always VLM-verified |
| `jewellery.staff.phone_use` | low | phone detection in hand region or classifier |
| `jewellery.staff.staff_absence` | medium | named consented staff not seen |
| `jewellery.staff.face_attendance` | info | consented YuNet+SFace in/out records |
| `jewellery.staff.workshop_zone_violation` | high | v2 karigar workshop zone |
| `jewellery.sales.footfall` | info | door tripwire, hourly local-time buckets |
| `jewellery.sales.counter_dwell` | info | visitor sessions (gateway joins ERP bills for walk-outs / conversion) |
| `logistics.gate.plate_seen` | info | raw ANPR sighting at the gate line: voted plate, direction, vehicle class (R9: the gateway pairs entry/exit in `vehicles_seen` and computes time on site and detention). Old id `logistics.gate.vehicle_movement` is accepted as an alias |
| `logistics.gate.unknown_vehicle` | medium | plate not in ERP / e-way-bill expected list |
| `logistics.dock.occupancy` | info / medium | occupied / vacated + turnaround (medium if exceeded) |
| `logistics.dock.idle_with_truck` | medium | truck present, no loading activity |
| `logistics.dock.carton_count` | info | v1.5 tripwire counting loaded / unloaded |
| `logistics.safety.ppe_violation` | medium | vest / hard hat; never alerts on unclassified people |
| `logistics.safety.fire_smoke` | critical | k-of-n voting, ignore zones (puja lamp), always verified, never dropped |
| `logistics.safety.intrusion` | high | after-hours intrusion for yards |
| `logistics.safety.idle_labour` | low | stationary person during hours |
| `logistics.safety.unauthorised_zone` | high | restricted zone, staff allow-list |
| `logistics.safety.forklift_proximity` | high | v2 moving forklift near pedestrian (scale-relative distance) |
| `platform.health.camera_tamper` | high | V05 black / covered / blurred / moved, persistence + re-arm; added to every camera |
| `platform.health.alert_storm` | medium / info | A05 summary emitted by the suppressor |

### Backlog rules and features (contract: `contracts/additions/vision-worker.md`)

| rule_id / feature | sev | BL | notes |
|---|---|---|---|
| `platform.security.loitering` | info open / high armed | BL-12 | dwell, repeat passes (appearance re-visits, no face), vehicle dwell |
| `platform.security.object_left` / `object_removed` | medium / high | BL-28, BL-44 | unattended bag/parcel; display ROI background change |
| `platform.safety.man_down` | critical, never suppressible | BL-17 | pose keypoints or bbox-aspect fallback |
| `platform.safety.fight` / `crowding` | high / medium | BL-18 | fight is VLM-verified |
| `platform.ops.queue_length` (+ `queue_summary`), `zone_headcount` | medium / info | BL-26 | `queue` zones |
| `platform.security.guard_post_empty` / `guard_inactive` / `patrol_missed` (+ `patrol_round`) | medium | BL-22 | `guard` / `checkpoint` zones |
| `platform.health.image_quality` | low / medium | BL-20 | added to every camera; reports on `wm.health.quality.<t>` |
| `jewellery.security.shutter_state` / `shutter_left_open` / `shutter_opened_while_armed` / `closing_checklist` / `two_person_rule` | info..critical | BL-07 | `shutter` ROI (classifier or heuristic), auto-arm hint, armed state from `cmd.emergency arm` |
| `jewellery.sales.customer_unattended` (+ `time_to_greet`) | medium | BL-19 | |
| `logistics.safety.smoking` | high | BL-27 | classifier and/or hand-to-mouth pose + cigarette |
| `logistics.dock.door_open_no_truck` / `activity_segment` | medium / info | BL-24, BL-30 | shipment / LR ref from `dock_assignments`, proof frames |
| `logistics.gate.photo_set` (+ `seal_mismatch`) | info / medium | BL-23 | multi-frame + seal crop + seal OCR vs ERP |
| `custom.<family>.<key>` | spec | BL-11 | prompt / ai-brain compiled rules, VLM question, per-tenant daily VLM cap, shadow mode |
| Learned suppression | — | BL-05 | `wm.cmd.suppression`, `wm.event.feedback` → proposals, masks + exemplars, decay, caps, hit audit; never life safety |
| Heat map / entry-exit / conversion proxy | — | BL-19 | `cameras.heatmap.enabled`, hourly, k-anonymous |
| Appearance descriptors | — | BL-15 | opt-in flag `appearance_search`, head stripped, pgvector 256-d |
| Escrow keyframes | — | BL-01 | `wm.cmd.escrow.keyframe.<t>.<cam>` while armed + critical events |
| Rule test-on-clip | — | BL-11 | core NATS queue group `vision-worker-rule-test` on `wm.cmd.rule_test.request.<t>` |
| Privacy masks | — | BL-09 | `privacy_mask` zones blacked out before any analysis |

Every rule supports zones (normalised polygons, `group` ties counter/staff/customer zones),
schedule mode (`always` / `during` / `outside` business hours in the tenant TZ), cooldown,
severity override, per-profile (day/night) thresholds, and verification policy
(`auto|always|never`, `on_verifier_unavailable: publish|drop`).

## Configuration (`WM_*`)

| Variable | Default | Purpose |
|---|---|---|
| `WM_ENV` | `dev` | `dev/test/staging/prod` (fake backend refused in prod) |
| `WM_LOG_LEVEL` | `INFO` | log level |
| `WM_NATS_URL` | `nats://nats:4222` | comma-separated servers |
| `WM_NATS_TOKEN` / `WM_NATS_CREDS_FILE` | – | NATS auth (k8s Secret) |
| `WM_STREAM_GATEWAY_URL` | `http://stream-gateway:8090` | frame source (single shard / compose) |
| `WM_STREAM_GATEWAY_SHARDS` / `WM_STREAM_GATEWAY_HEADLESS` / `WM_STREAM_GATEWAY_PORT` | `1` / unset / `8090` | R9 per-camera stream-gateway addressing |
| `WM_AI_BRAIN_URL` | `http://ai-brain:8070` | verifier |
| `WM_INTERNAL_API_TOKEN` (or `WM_INTERNAL_TOKEN`) | required in staging/prod | R5 bearer sent to stream-gateway and ai-brain `/v1/verify` |
| `WM_FACE_TEMPLATE_KEYS` | unset | JSON `{key_id: base64 32-byte key}` to decrypt AES-256-GCM staff face templates (P10/R6) and to encrypt newly enrolled ones |
| `WM_FACE_TEMPLATE_ACTIVE_KEY_ID` | unset (= the only key) | v1.2.1: key id used to encrypt new templates; required when the ring holds several keys |
| `WM_FACE_ENROL_ENABLED` / `WM_FACE_ENROL_MAX_ATTEMPTS` | `true` / `5` | v1.2.1 `wm.cmd.face.enrol` consumer (durable `vision-worker-face-enrol`; needs Supabase URL + service key) |
| `WM_SUPABASE_URL`, `WM_SUPABASE_SERVICE_ROLE_KEY` | – | config (PostgREST) + snapshot storage |
| `WM_OTEL_EXPORTER_OTLP_ENDPOINT` | – | OTLP gRPC traces |
| `WM_METRICS_PORT` / `WM_HTTP_HOST` | `9100` / `0.0.0.0` | health + metrics |
| `WM_WORKER_INDEX` | from `HOSTNAME` ordinal | shard index |
| `WM_WORKER_COUNT` | `1` | replicas (static ring) |
| `WM_SHARD_MEMBERSHIP` | `static` | `static` or `dynamic` (heartbeat ring) |
| `WM_CONFIG_SOURCE` / `WM_CONFIG_FILE` | `supabase` / – | `file` for dev (see `config.example.yaml`) |
| `WM_TENANT_IDS` | all active | restrict tenants |
| `WM_CONFIG_REFRESH_S` | `300` | periodic reload (in addition to `config.changed`) |
| `WM_MODELS_FILE` / `WM_MODELS_DIR` | `/app/ml/models.yaml` / `/models` | registry + weights volume |
| `WM_MODELS_EXTRA_DIRS` | unset (image: `/app/models`) | CSV of extra weight roots searched after `WM_MODELS_DIR`; the images bake the sha256-verified face weights into `/app/models` |
| `WM_FACE_DNN_TARGET` | `cpu` | `cpu`, `cuda` or `cuda_fp16` for YuNet/SFace (OpenCV DNN). CUDA needs a CUDA OpenCV build and a visible device, otherwise it falls back to CPU with a warning. The pip wheels are CPU-only |
| `WM_FACE_MATCH_THRESHOLD` | unset (= registry `cosine_match` 0.45) | service-wide SFace cosine threshold. Per tenant: feature flag `face_match_threshold` (`{"value": 0.5}`). Both are clamped to [0.363, 0.8] |
| `WM_FACE_MODELS_REQUIRED` | `false` | `true`: `/readyz` fails while the face models are missing or unverified (attendance sites) |
| `WM_FACE_MODEL_RETRY_S` | `300` | after a failed face model load, wait this long before re-reading and re-hashing (recovers without restart) |
| `WM_MODEL_PINS` | `{}` | JSON `{name: version}` global pins (A08 rollback) |
| `WM_INFERENCE_BACKEND` | `onnx` | `onnx` or `fake` |
| `WM_ONNX_PROVIDERS` | `Tensorrt…,CUDA…,CPU…` | provider preference |
| `WM_TRT_CACHE_DIR` | `/var/lib/vision-worker/trt-cache` | TensorRT engine cache |
| `WM_MAX_BATCH_SIZE` / `WM_BATCH_TIMEOUT_MS` | `16` / `25` | batching |
| `WM_DEFAULT_FPS` / `WM_PRIORITY_FPS` | `3` / `8` | per-camera targets (counter/ANPR = priority) |
| `WM_OOM_RECOVER_AFTER_BATCHES` | `200` | batch-size recovery after OOM |
| `WM_MJPEG_WIDTH` | `960` | requested frame width |
| `WM_INTAKE_*` | 5 s / 10 s / 1→60 s | connect / read timeout / backoff |
| `WM_VERIFY_MIN_SEVERITY` / `WM_VERIFY_TIMEOUT_S` / `WM_VERIFY_MAX_FRAMES` | `medium` / `8` / `8` | verification |
| `WM_PUBLISH_REJECTED` | `true` | publish VLM-rejected events (training data; gateway does not alert) |
| `WM_VERIFIER_BREAKER_FAILURES` / `_RESET_S` | `5` / `30` | circuit breaker |
| `WM_SPOOL_DIR` / `WM_SPOOL_MAX_BYTES` | `/var/lib/vision-worker/spool` / 512 MiB | P04 spool (PVC) |
| `WM_STATE_DIR` | `/var/lib/vision-worker/state` | local state (PVC) |
| `WM_EVENT_SCHEMA_PATH` | `/app/contracts/schemas/event.detected.json` | contract validation if present |
| `WM_CLIP_PRE_S` / `WM_CLIP_POST_S` | `10` / `10` | clip window (capped at 120 s) |
| `WM_RATE_LIMIT_PER_CAMERA_PER_HOUR` | `30` | A05 |
| `WM_STORM_THRESHOLD` / `WM_STORM_WINDOW_S` / `WM_STORM_QUIET_S` | `12` / `300` / `300` | A05 |
| `WM_TAMPER_CHECK_INTERVAL_S` | `5` | V05 |
| `WM_FACE_TEMPLATE_TTL_S` | `3600` | consent refresh (P10 ≤ 24 h) |
| `WM_SHUTDOWN_GRACE_S` | `20` | drain in-flight events on SIGTERM |
| `WM_FEATURE_FLAGS` | `{}` | process-level flags (tenant flags come from DB) |
| `WM_QUALITY_ENABLED` / `WM_QUALITY_INTERVAL_S` | `true` / `300` | BL-20 quality reports |
| `WM_LEARNED_SUPPRESSION_ENABLED` / `WM_SUPPRESSION_HITS_FLUSH_S` | `true` / `60` | BL-05 |
| `WM_CUSTOM_RULE_VLM_CAP_PAISE` / `WM_CUSTOM_RULE_VLM_EST_PAISE` | `5000` / `10` | BL-11 daily VLM budget default / reservation |
| `WM_POSE_INTERVAL_S` | `0.5` | body-pose cadence per person |
| `WM_RULE_TEST_ENABLED` / `WM_RULE_TEST_TIMEOUT_S` | `true` / `300` | BL-11 test-on-clip |
| `WM_RULE_TEST_MAX_INLINE_FRAMES` / `WM_RULE_TEST_MAX_CLIP_BYTES` | `120` / 200 MiB | limits |
| `WM_CLIP_BUCKET` | `clips` | bucket for rule-test clip sources |

## Run / test

```bash
cd services/vision-worker
uv venv .venv && uv pip install -e '.[dev]'          # or: pip install -r requirements.lock -e '.[dev]'
.venv/bin/pytest -q                                   # ~450 tests, CPU only, no Docker
python ../../ml/scripts/fetch_models.py --dest ~/.cache/watchman/models   # YuNet + SFace (sha256-verified)
.venv/bin/pytest -q -m real_models                     # real-weight face tests (skipped without the fetch)
NATS_SERVER_BIN=/path/to/nats-server .venv/bin/pytest tests/integration/test_nats_ctrl_real.py  # R1 WM_CTRL fan-out (skipped without the binary)
.venv/bin/ruff check src tests && .venv/bin/ruff format --check src tests
.venv/bin/mypy src                                     # strict
python ../../ml/eval/run_replay.py --gate              # replay regression gate (A08)
python ../../ml/scripts/check_licences.py --python-env --pyproject pyproject.toml

# local run against the example config with the fake detector
WM_CONFIG_SOURCE=file WM_CONFIG_FILE=config.example.yaml WM_INFERENCE_BACKEND=fake \
WM_SPOOL_DIR=/tmp/vw/spool WM_STATE_DIR=/tmp/vw/state python -m vision_worker

# images (build from the repo root)
docker build -f services/vision-worker/Dockerfile -t watchman/vision-worker:gpu .      # CUDA 12 / cuDNN 9
docker build -f services/vision-worker/Dockerfile --build-arg WITH_TENSORRT=1 -t watchman/vision-worker:gpu-trt .
docker build -f services/vision-worker/Dockerfile.cpu -t watchman/vision-worker:cpu .
```

k8s: run as a StatefulSet (stable ordinals) with PVCs for `/var/lib/vision-worker` (spool, state,
TRT cache), the models volume read-only at `/models`, `readOnlyRootFilesystem`, non-root uid 10001,
liveness `/healthz`, readiness `/readyz`, `terminationGracePeriodSeconds` ≥ 30.

## Failure-mode coverage

| ID | Behaviour | Tests |
|---|---|---|
| A01 | all verifiers failed (down/timeout/breaker open/401/ai-brain answers `unverified`) ⇒ `verification.status="unverified"` (R3): ≥ high always published (gateway alerts with an "Unverified" prefix), lower severities per rule policy; `rejected` events are still published for training (gateway never alerts); critical never dropped | `test_verification_A01.py`, `test_A01_pipeline_*`, `test_e2e_intrusion_event_published_with_clip_and_A01_unverified`, `test_v11_contract.py::test_R3_*` |
| A05 | per-rule cooldown, per-camera hourly rate limit, storm ⇒ one `platform.health.alert_storm` start + closing summary; critical bypass | `test_suppression_A05.py` |
| A07 | GPU OOM ⇒ batch halving + retry + recovery; repeated OOM at batch 1 ⇒ unhealthy (liveness fails → restart); per-camera task crash isolation; shard rebalance on worker loss | `test_scheduler_A07.py`, `test_sharding_A07.py`, `test_engine_isolates_a_crashing_rule_*` |
| A08 | registry pins (global/tenant), canary cohorts, one-click rollback, sha256 + licence gate at load, replay promotion gate | `test_registry_A08.py`, `test_eval_regression.py` |
| V05 | black / covered / blurred / moved via luma, std, Laplacian, phase correlation + NCC vs learned per-profile reference; persistence + re-arm | `test_tamper.py`, `test_V05_*` |
| V06 | per-camera day/night profile (IR saturation + clock, hysteresis), per-profile thresholds and tamper references | `test_V06_*` |
| V07 | gateway `X-WM-Frame-Ts` is the time base; out-of-order frames ignored by the tracker | `test_mjpeg.py`, `test_out_of_order_frames_ignored` |
| P03 | DB down ⇒ keep last config, keep detecting | `test_P13_*`, `Service.load_all` |
| P04 | NATS down ⇒ bounded disk spool (priority lane), replay with original `Nats-Msg-Id`; startup never blocks on NATS | `test_spool_P04.py`, `test_P04_*`, `test_e2e_P04_nats_outage_spools_and_replays` |
| P05 | tenant isolation: config rejects foreign cameras, face gallery per tenant, emergency commands cannot cross tenants (R2 scope/body tenant checked), config messages checked against subject | `test_config_P13.py`, `test_faces_P10.py`, `test_emergency.py`, `test_e2e_cross_tenant_config_message_ignored` |
| P10 | consent withdrawal ⇒ template removed on refresh (≤ TTL, fail-closed after 24 h) | `test_faces_P10.py` |
| P10 | staff face templates: consent-withdrawn rows never used; encrypted templates that fail decryption/authentication are skipped, never loaded | `test_faces_P10.py`, `test_v11_contract.py::test_P10_*` |
| P13 | invalid config never replaces the last good one | `test_config_P13.py`, `test_e2e_config_reload_and_emergency_pause` |
| P14 | schedules in tenant TZ (Asia/Kolkata default), UTC everywhere else | `test_schedules_tz.py` |

## Privacy and security

- Faces: only on cameras with face rules, only if the tenant has consented templates, matched only
  against that tenant's templates; embeddings are never logged, stored or published.
- Logs: JSON, secrets redacted by key, phone numbers masked to last 4 digits.
- Models: only registry entries with permissive licences and matching sha256 are loaded; model
  paths cannot escape `WM_MODELS_DIR` / `WM_MODELS_EXTRA_DIRS`. Face models are read once and their
  size + sha256 checked on exactly the bytes OpenCV then parses (no swap between check and load).
- Service-role key is used only cluster-internally (config read + snapshot upload).

## Known limitations / needs real hardware or credentials

- No trained weights are in the repo: our own `ml/models.yaml` entries have `sha256: TBD` until
  exported with `ml/export/export_onnx.py --write-registry`. Real accuracy needs labelled site data.
  The exception is the third-party face models (YuNet 2023mar MIT, SFace 2021dec Apache-2.0). They
  are pinned by sha256 and fetched at image build (`ml/scripts/fetch_models.py`, see
  `ml/README.md`).
- DB names follow R6: `public.vision_staff_face_templates(p_tenant_id)` (service role) returns base64
  AES-256-GCM ciphertext + `key_id`/`nonce`/`algo`; vision-worker decrypts with
  `WM_FACE_TEMPLATE_KEYS` (plaintext = float32 LE vector, empty AAD) and skips any row that fails to
  authenticate (`wm_vw_face_templates_rejected_total`). `xchacha20-poly1305` rows are rejected
  (not supported). Model pins are `feature_flags` rows `model_pin:<name>` with `value={"version": …}`.
- Face enrolment (v1.2.1, `face_enrol.py`) consumes `wm.cmd.face.enrol.<t>` through the durable pull consumer `vision-worker-face-enrol`.
  - Flow: claim with RPC `vision_start_face_enrolment` (consent active?), download the photos from `imports/<tenant>/face-enrolment/<job>/`, run YuNet + SFace (exactly one face ≥ 80 px, score ≥ 0.9, sharp), seal with AES-256-GCM, then `vision_complete_face_enrolment` (consent re-checked under lock). Photos are deleted whatever the outcome.
  - No embedding is logged or published.
  - Without verified YuNet/SFace weights (missing or tampered), jobs are retried and then fail with
    `face_models_unavailable`. The startup check logs the reason, counts it in
    `wm_vw_model_integrity_failures_total{name,reason}`, sets `wm_vw_face_models_ready` and shows it
    under `face_models` in `/readyz`.
- Faces in detail (`models/faces.py`):
  - YuNet finds the face and its 5 landmarks (enrolment: the whole photo, downscaled to at most
    1280 px; cameras: the top 45 % of each person box).
  - `FaceRecognizerSF.alignCrop` warps the face to 112x112, and SFace returns a 128-d feature that
    is L2-normalised.
  - Matching is by cosine: default 0.45, with OpenCV's 0.363 as the floor for tenant overrides. A
    match must beat the next *different* staff member by 0.05.
  - Camera faces under 36 px are skipped.
  - Enrolment quality gates are unchanged: exactly one face, ≥ 80 px, score ≥ 0.9, Laplacian
    sharpness ≥ 40.
  - `tests/integration/test_face_models_real.py` runs the real weights on public-domain portraits:
    detection, enrolment, same-person match, impostor rejection, no-face and multi-face rejection,
    the full enrol → encrypt → decrypt → camera match → `face_attendance` record path, and tamper
    refusal.
  - There is no presentation-attack (liveness) model. Spoofing with a printed photo is mitigated
    only by the enrolment gates, the camera placement and the ambiguity margin.
- `wm.cmd.config.changed.global` (nil tenant, `scope: platform`, v1.2.1) reloads every served tenant.
- Events are validated against `contracts/schemas/event.detected.json` before publish.
- Walk-out / conversion analytics need the ERP join in gateway/ai-brain (worker emits sessions).
- Monocular forklift distance is approximate (person-height units); needs per-camera calibration.
- TensorRT/CUDA paths are exercised only on GPU nodes; CI runs CPU + fake detector.
