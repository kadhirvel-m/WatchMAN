//! Prometheus metrics for the v1.3 paths (live/playback media, recorder
//! health, evidence escrow, bandwidth budgets). Registered on the same
//! registry as [`crate::metrics::Metrics`] (namespace `wm_sg_`).

use prometheus::{
    GaugeVec, HistogramOpts, HistogramVec, IntCounterVec, IntGauge, IntGaugeVec, Opts, Registry,
};

pub struct ExtMetrics {
    pub live_sessions: IntGaugeVec,
    pub live_sessions_created: IntCounterVec,
    pub live_sessions_rejected: IntCounterVec,
    pub live_sessions_closed: IntCounterVec,
    pub media_requests: IntCounterVec,
    pub media_bytes_served: IntCounterVec,
    pub media_package_seconds: HistogramVec,
    pub media_cache_bytes: IntGauge,
    pub media_token_rejected: IntCounterVec,
    pub playback_sessions: IntGaugeVec,
    pub playback_created: IntCounterVec,
    pub recordings_queries: IntCounterVec,
    pub recorder_polls: IntCounterVec,
    pub recorder_api_requests: IntCounterVec,
    /// v1.2.1 deterrence executions by result status.
    pub deterrence: IntCounterVec,
    pub recorder_hdd_free_ratio: GaugeVec,
    pub recorder_clock_offset_seconds: GaugeVec,
    pub recorder_channels_recording: IntGaugeVec,
    pub recorder_poll_stopped: IntGaugeVec,
    pub escrow_objects: IntCounterVec,
    pub escrow_spool_bytes: IntGauge,
    pub escrow_spool_items: IntGauge,
    pub escrow_armed_cameras: IntGauge,
    pub escrow_offline_alarms: prometheus::IntCounter,
    pub escrow_upload_seconds: HistogramVec,
    pub bandwidth_site_kbps: GaugeVec,
    pub bandwidth_site_bytes: IntCounterVec,
    pub bandwidth_budget_ratio: GaugeVec,
    pub bandwidth_budget_level: IntGaugeVec,
    pub bandwidth_events: IntCounterVec,
}

fn reg<T: prometheus::core::Collector + Clone + 'static>(r: &Registry, c: T) -> T {
    if let Err(e) = r.register(Box::new(c.clone())) {
        panic!("metric registration failed: {e}");
    }
    c
}

fn o(name: &str, help: &str) -> Opts {
    Opts::new(name, help).namespace("wm_sg")
}

fn cv(r: &Registry, name: &str, help: &str, labels: &[&str]) -> IntCounterVec {
    reg(
        r,
        IntCounterVec::new(o(name, help), labels).expect("metric"),
    )
}

fn gv(r: &Registry, name: &str, help: &str, labels: &[&str]) -> IntGaugeVec {
    reg(r, IntGaugeVec::new(o(name, help), labels).expect("metric"))
}

fn fv(r: &Registry, name: &str, help: &str, labels: &[&str]) -> GaugeVec {
    reg(r, GaugeVec::new(o(name, help), labels).expect("metric"))
}

fn hv(r: &Registry, name: &str, help: &str, labels: &[&str], buckets: Vec<f64>) -> HistogramVec {
    reg(
        r,
        HistogramVec::new(
            HistogramOpts::new(name, help)
                .namespace("wm_sg")
                .buckets(buckets),
            labels,
        )
        .expect("metric"),
    )
}

impl ExtMetrics {
    #[allow(clippy::too_many_lines)]
    pub fn new(r: &Registry) -> Self {
        let site = &["tenant_id", "site_id"];
        let rec = &["tenant_id", "recorder_id"];
        Self {
            live_sessions: gv(r, "live_sessions", "Open live sessions by mode", &["mode"]),
            live_sessions_created: cv(
                r,
                "live_sessions_created_total",
                "Live sessions created",
                &["mode", "quality"],
            ),
            live_sessions_rejected: cv(
                r,
                "live_sessions_rejected_total",
                "Live session requests refused or downgraded (reason)",
                &["reason"],
            ),
            live_sessions_closed: cv(
                r,
                "live_sessions_closed_total",
                "Live/playback sessions closed (client|idle|expired|camera_removed)",
                &["kind", "reason"],
            ),
            media_requests: cv(
                r,
                "media_requests_total",
                "Signed media requests (master|playlist|init|segment|mjpeg|snapshot|dvr|mp4)",
                &["kind", "status"],
            ),
            media_bytes_served: cv(
                r,
                "media_bytes_served_total",
                "Bytes served on signed media URLs",
                &["kind"],
            ),
            media_package_seconds: hv(
                r,
                "media_package_seconds",
                "TS -> fMP4 remux latency",
                &["source"],
                vec![0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0],
            ),
            media_cache_bytes: reg(
                r,
                IntGauge::with_opts(o("media_cache_bytes", "fMP4 fragment cache size"))
                    .expect("metric"),
            ),
            media_token_rejected: cv(
                r,
                "media_token_rejected_total",
                "Rejected media tokens (malformed|bad_signature|expired|mismatch|no_session)",
                &["reason"],
            ),
            playback_sessions: gv(
                r,
                "playback_sessions",
                "Open playback sessions by source (buffer|dvr)",
                &["source"],
            ),
            playback_created: cv(
                r,
                "playback_created_total",
                "Playback sessions created",
                &["source", "format"],
            ),
            recordings_queries: cv(
                r,
                "recordings_queries_total",
                "Recording searches by source and outcome",
                &["source", "outcome"],
            ),
            recorder_polls: cv(
                r,
                "recorder_polls_total",
                "Recorder health polls by API and outcome",
                &["api", "outcome"],
            ),
            recorder_api_requests: cv(
                r,
                "recorder_api_requests_total",
                "HTTP requests to recorder APIs by API and status class",
                &["api", "status"],
            ),
            deterrence: cv(
                r,
                "deterrence_total",
                "Deterrence commands executed, by result status",
                &["status"],
            ),
            recorder_hdd_free_ratio: fv(
                r,
                "recorder_hdd_free_ratio",
                "Free / capacity over all recorder disks",
                rec,
            ),
            recorder_clock_offset_seconds: fv(
                r,
                "recorder_clock_offset_seconds",
                "Recorder wall clock minus gateway UTC (V07)",
                rec,
            ),
            recorder_channels_recording: gv(
                r,
                "recorder_channels_recording",
                "Channels with recent recordings on the recorder",
                rec,
            ),
            recorder_poll_stopped: gv(
                r,
                "recorder_poll_stopped",
                "1 when API polling is stopped to protect the DVR account (V02)",
                rec,
            ),
            escrow_objects: cv(
                r,
                "escrow_objects_total",
                "Escrow objects by kind (keyframe|clip|alarm_frame) and outcome (uploaded|spooled|dropped|failed)",
                &["kind", "outcome"],
            ),
            escrow_spool_bytes: reg(
                r,
                IntGauge::with_opts(o("escrow_spool_bytes", "Escrow upload spool size"))
                    .expect("metric"),
            ),
            escrow_spool_items: reg(
                r,
                IntGauge::with_opts(o("escrow_spool_items", "Escrow objects waiting for upload"))
                    .expect("metric"),
            ),
            escrow_armed_cameras: reg(
                r,
                IntGauge::with_opts(o("escrow_armed_cameras", "Cameras currently armed"))
                    .expect("metric"),
            ),
            escrow_offline_alarms: reg(
                r,
                prometheus::IntCounter::with_opts(o(
                    "escrow_offline_alarms_total",
                    "Recorder/stream offline while armed alarms raised",
                ))
                .expect("metric"),
            ),
            escrow_upload_seconds: hv(
                r,
                "escrow_upload_seconds",
                "Escrow object upload latency",
                &["kind"],
                vec![0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0],
            ),
            bandwidth_site_kbps: fv(
                r,
                "bandwidth_site_kbps",
                "Measured site uplink usage (this shard's cameras)",
                site,
            ),
            bandwidth_site_bytes: cv(
                r,
                "bandwidth_site_bytes_total",
                "Bytes pulled from the site (this shard's cameras)",
                site,
            ),
            bandwidth_budget_ratio: fv(
                r,
                "bandwidth_budget_ratio",
                "Usage / budget (max of daily and monthly)",
                site,
            ),
            bandwidth_budget_level: gv(
                r,
                "bandwidth_budget_level",
                "Budget degrade floor (0 normal, 1 low fps + no main, 2 keyframes, 3 snapshot polling)",
                site,
            ),
            bandwidth_events: cv(
                r,
                "bandwidth_events_total",
                "Budget events (budget_80|budget_exceeded|step_down|step_up)",
                &["event"],
            ),
        }
    }
}
