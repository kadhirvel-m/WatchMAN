"""Prometheus metrics (exposed on :9100/metrics). Labels never carry tenant PII; camera_id is a UUID."""

from __future__ import annotations

from prometheus_client import Counter, Gauge, Histogram

FRAMES_IN = Counter("wm_vw_frames_received_total", "JPEG frames received from stream-gateway", ["camera_id"])
FRAMES_ANALYSED = Counter("wm_vw_frames_analysed_total", "Frames that went through detection", ["camera_id"])
FRAMES_DROPPED = Counter("wm_vw_frames_dropped_total", "Frames skipped or dropped", ["reason"])
FRAME_AGE = Histogram(
    "wm_vw_frame_age_seconds",
    "Freshness: gateway frame timestamp to rule evaluation",
    buckets=(0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30),
)
INTAKE_STATE = Gauge("wm_vw_intake_connected", "1 if the MJPEG stream is connected", ["camera_id"])
INTAKE_RECONNECTS = Counter(
    "wm_vw_intake_reconnects_total", "MJPEG reconnect attempts", ["camera_id", "reason"]
)

QUEUE_DEPTH = Gauge("wm_vw_scheduler_queue_depth", "Pending frame jobs awaiting a GPU batch")
BATCH_SIZE = Histogram("wm_vw_batch_size", "Executed batch sizes", buckets=(1, 2, 4, 8, 16, 32, 64))
BATCH_SIZE_LIMIT = Gauge("wm_vw_batch_size_limit", "Current max batch size (shrinks on GPU OOM, A07)")
INFERENCE_LATENCY = Histogram(
    "wm_vw_inference_seconds",
    "Detector batch latency",
    ["model"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2),
)
INFERENCE_ERRORS = Counter("wm_vw_inference_errors_total", "Inference failures", ["kind"])

RULE_CANDIDATES = Counter("wm_vw_rule_candidates_total", "Rule firings before suppression", ["rule_id"])
RULE_ERRORS = Counter("wm_vw_rule_errors_total", "Exceptions raised by rules (isolated)", ["rule_id"])
SUPPRESSED = Counter("wm_vw_events_suppressed_total", "Events suppressed (A05)", ["rule_id", "reason"])
STORMS = Counter("wm_vw_alert_storms_total", "Alert storms detected (A05)")

FACE_TEMPLATES_REJECTED = Counter(
    "wm_vw_face_templates_rejected_total",
    "Staff face templates skipped because they failed decryption/validation (P10)",
    ["reason"],
)

VERIFY_RESULTS = Counter("wm_vw_verify_total", "Verification outcomes", ["status"])
VERIFY_LATENCY = Histogram(
    "wm_vw_verify_seconds", "ai-brain /v1/verify latency", buckets=(0.25, 0.5, 1, 2, 4, 8, 16)
)

EVENTS_PUBLISHED = Counter(
    "wm_vw_events_published_total", "event.detected published", ["rule_id", "severity"]
)
EVENTS_DROPPED = Counter("wm_vw_events_dropped_total", "Events intentionally not published", ["reason"])
PUBLISH_ERRORS = Counter("wm_vw_publish_errors_total", "NATS publish failures (spooled)", ["subject_kind"])
SPOOL_BYTES = Gauge("wm_vw_spool_bytes", "Bytes in the local disk spool (P04)")
SPOOL_EVICTED = Counter(
    "wm_vw_spool_evicted_total", "Spooled messages evicted because the spool was full", ["lane"]
)
SPOOL_REPLAYED = Counter("wm_vw_spool_replayed_total", "Spooled messages replayed after reconnect")
SNAPSHOT_ERRORS = Counter("wm_vw_snapshot_errors_total", "Snapshot upload failures")
EVENT_LATENCY = Histogram(
    "wm_vw_event_publish_latency_seconds",
    "Frame timestamp to event published (part of the 30 s alert SLO)",
    buckets=(0.5, 1, 2, 4, 8, 15, 30, 60),
)

CAMERAS_ASSIGNED = Gauge("wm_vw_cameras_assigned", "Cameras owned by this worker shard")
CAMERA_TASK_RESTARTS = Counter(
    "wm_vw_camera_task_restarts_total", "Per-camera task crashes / restarts", ["camera_id"]
)
CONFIG_RELOADS = Counter("wm_vw_config_reloads_total", "Config reloads", ["result"])
PAUSED = Gauge("wm_vw_analysis_paused", "1 when analysis is paused by an emergency command", ["scope"])
TAMPER_STATUS = Gauge("wm_vw_tamper_state", "1 when a tamper condition is currently observed", ["camera_id"])
MODEL_INFO = Gauge("wm_vw_model_info", "Model versions in use", ["name", "version", "role"])
MODEL_INTEGRITY_FAILURES = Counter(
    "wm_vw_model_integrity_failures_total",
    "Model artifacts refused at load (missing|unrecorded|size_mismatch|sha256_mismatch|load_error)",
    ["name", "reason"],
)
FACE_MODELS_READY = Gauge(
    "wm_vw_face_models_ready", "1 if YuNet + SFace are present, sha256-verified and loaded, else 0"
)

# --- competitor backlog (contracts/additions/vision-worker.md §7) --------------------------------
CAMERA_QUALITY = Gauge(
    "wm_vw_camera_quality_score", "Image-quality overall score 0..1 (BL-20)", ["camera_id"]
)
QUALITY_REPORTS = Counter("wm_vw_quality_reports_total", "Image-quality reports published", ["status"])
LEARNED_SUPPRESSED = Counter(
    "wm_vw_learned_suppressed_total", "Candidates dropped by a learned suppression (BL-05)", ["rule_id"]
)
SUPPRESSION_PROPOSALS = Counter(
    "wm_vw_suppression_proposals_total", "Suppression proposals built from false-alarm feedback", ["result"]
)
APPEARANCE_RECORDS = Counter(
    "wm_vw_appearance_records_total", "Appearance descriptors published (opt-in, BL-15)", ["object_class"]
)
HEATMAP_BUCKETS = Counter("wm_vw_heatmap_buckets_total", "Hourly heat-map buckets published (BL-19)")
ESCROW_SELECTIONS = Counter("wm_vw_escrow_keyframes_total", "Escrow keyframes selected (BL-01)", ["reason"])
VLM_BUDGET_DENIED = Counter(
    "wm_vw_vlm_budget_denied_total",
    "Custom-rule VLM checks skipped by the daily cap / rate (BL-11)",
    ["reason"],
)
RULE_TEST_JOBS = Counter("wm_vw_rule_test_jobs_total", "Rule test-on-clip jobs (BL-11)", ["status"])
RULE_TEST_SECONDS = Histogram(
    "wm_vw_rule_test_seconds", "Rule test-on-clip job duration", buckets=(1, 5, 15, 60, 300, 900, 3600)
)

FACE_ENROLMENTS = Counter(
    "wm_vw_face_enrolments_total",
    "wm.cmd.face.enrol jobs by outcome (enrolled|failed|replayed|malformed|photo_delete_failed)",
    ["outcome"],
)
