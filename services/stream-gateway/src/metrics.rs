//! Prometheus metrics (namespace `wm_sg_`; HTTP metrics use the contract v1.1 R8
//! names `wm_stream_gateway_http_requests_total` / `..._http_request_duration_seconds`).

use crate::state::CameraState;
use prometheus::{
    Encoder, GaugeVec, HistogramOpts, HistogramVec, IntCounterVec, IntGauge, IntGaugeVec, Opts,
    Registry, TextEncoder,
};

pub struct Metrics {
    pub registry: Registry,
    pub camera_state: IntGaugeVec,
    pub camera_fps_in: GaugeVec,
    pub camera_bitrate_kbps: GaugeVec,
    pub camera_reconnects: IntCounterVec,
    pub camera_bytes: IntCounterVec,
    pub camera_frames: IntCounterVec,
    pub camera_frame_age_seconds: GaugeVec,
    pub camera_failures: IntCounterVec,
    pub camera_degrade_level: IntGaugeVec,
    pub camera_media_changes: IntCounterVec,
    pub buffer_bytes: IntGaugeVec,
    pub buffer_quota_ratio: GaugeVec,
    pub segments_evicted: IntCounterVec,
    pub disk_usage_ratio: prometheus::Gauge,
    pub disk_emergency_evictions: prometheus::IntCounter,
    pub clip_requests: IntCounterVec,
    pub clip_duration_seconds: HistogramVec,
    pub clip_bytes: prometheus::IntCounter,
    pub storage_upload_failures: prometheus::IntCounter,
    pub spool_messages: IntGauge,
    pub spool_bytes: IntGauge,
    pub spool_dropped: prometheus::IntCounter,
    pub dest_blocked: prometheus::IntCounter,
    pub bus_publish: IntCounterVec,
    pub mjpeg_clients: IntGaugeVec,
    pub http_requests: IntCounterVec,
    pub http_latency: HistogramVec,
    pub supervisor_restarts: IntCounterVec,
    pub registry_reloads: IntCounterVec,
    pub cameras_configured: IntGauge,
    pub clip_routing: IntCounterVec,
    pub emergency_active: IntGaugeVec,
    /// v1.3 additions (media, recorder health, escrow, bandwidth).
    pub ext: crate::ext_metrics::ExtMetrics,
}

fn reg<T: prometheus::core::Collector + Clone + 'static>(r: &Registry, c: T) -> T {
    // Registration only fails on duplicate names, which is a programming
    // error caught by tests.
    if let Err(e) = r.register(Box::new(c.clone())) {
        panic!("metric registration failed: {e}");
    }
    c
}

macro_rules! opts {
    ($name:expr, $help:expr) => {
        Opts::new($name, $help).namespace("wm_sg")
    };
}

impl Metrics {
    #[allow(clippy::too_many_lines)]
    pub fn new() -> Self {
        let r = Registry::new();
        let cam = &["tenant_id", "camera_id"];
        Self {
            camera_state: reg(
                &r,
                IntGaugeVec::new(
                    opts!("camera_state", "1 for the camera's current state"),
                    &["tenant_id", "camera_id", "state"],
                )
                .expect("metric"),
            ),
            camera_fps_in: reg(
                &r,
                GaugeVec::new(opts!("camera_fps_in", "Estimated input frame rate"), cam)
                    .expect("metric"),
            ),
            camera_bitrate_kbps: reg(
                &r,
                GaugeVec::new(
                    opts!(
                        "camera_bitrate_kbps",
                        "Recorded bitrate over the last segments"
                    ),
                    cam,
                )
                .expect("metric"),
            ),
            camera_reconnects: reg(
                &r,
                IntCounterVec::new(opts!("camera_reconnects_total", "Reconnect attempts"), cam)
                    .expect("metric"),
            ),
            camera_bytes: reg(
                &r,
                IntCounterVec::new(
                    opts!("camera_bytes_total", "Video bytes received (recorded)"),
                    &["tenant_id", "camera_id", "quality"],
                )
                .expect("metric"),
            ),
            camera_frames: reg(
                &r,
                IntCounterVec::new(
                    opts!("camera_frames_decoded_total", "JPEG frames decoded"),
                    cam,
                )
                .expect("metric"),
            ),
            camera_frame_age_seconds: reg(
                &r,
                GaugeVec::new(
                    opts!(
                        "camera_frame_age_seconds",
                        "Age of the latest decoded frame"
                    ),
                    cam,
                )
                .expect("metric"),
            ),
            camera_failures: reg(
                &r,
                IntCounterVec::new(
                    opts!("camera_failures_total", "Pipeline failures by kind"),
                    &["tenant_id", "camera_id", "kind"],
                )
                .expect("metric"),
            ),
            camera_degrade_level: reg(
                &r,
                IntGaugeVec::new(
                    opts!(
                        "camera_degrade_level",
                        "0=normal 1=reduced fps 2=keyframe-only (V09)"
                    ),
                    cam,
                )
                .expect("metric"),
            ),
            camera_media_changes: reg(
                &r,
                IntCounterVec::new(
                    opts!(
                        "camera_media_changes_total",
                        "Codec/resolution changes (V08)"
                    ),
                    cam,
                )
                .expect("metric"),
            ),
            buffer_bytes: reg(
                &r,
                IntGaugeVec::new(
                    opts!("buffer_bytes", "Bytes in the segment ring buffer"),
                    &["tenant_id", "camera_id", "quality"],
                )
                .expect("metric"),
            ),
            buffer_quota_ratio: reg(
                &r,
                GaugeVec::new(
                    opts!("buffer_quota_ratio", "Ring buffer usage / quota"),
                    &["tenant_id", "camera_id", "quality"],
                )
                .expect("metric"),
            ),
            segments_evicted: reg(
                &r,
                IntCounterVec::new(
                    opts!("segments_evicted_total", "Segments evicted by quota"),
                    &["tenant_id", "camera_id", "quality"],
                )
                .expect("metric"),
            ),
            disk_usage_ratio: reg(
                &r,
                prometheus::Gauge::with_opts(opts!(
                    "disk_usage_ratio",
                    "Filesystem usage of the data dir (alert at 0.85, V11)"
                ))
                .expect("metric"),
            ),
            disk_emergency_evictions: reg(
                &r,
                prometheus::IntCounter::with_opts(opts!(
                    "disk_emergency_evictions_total",
                    "Emergency evictions due to disk pressure"
                ))
                .expect("metric"),
            ),
            clip_requests: reg(
                &r,
                IntCounterVec::new(
                    opts!("clip_requests_total", "Clip requests by result status"),
                    &["status"],
                )
                .expect("metric"),
            ),
            clip_duration_seconds: reg(
                &r,
                HistogramVec::new(
                    HistogramOpts::new("clip_processing_seconds", "Clip cut+upload latency")
                        .namespace("wm_sg")
                        .buckets(vec![
                            0.25, 0.5, 1.0, 2.0, 5.0, 10.0, 20.0, 40.0, 80.0, 160.0,
                        ]),
                    &["status"],
                )
                .expect("metric"),
            ),
            clip_bytes: reg(
                &r,
                prometheus::IntCounter::with_opts(opts!("clip_bytes_total", "Clip bytes uploaded"))
                    .expect("metric"),
            ),
            storage_upload_failures: reg(
                &r,
                prometheus::IntCounter::with_opts(opts!(
                    "storage_upload_failures_total",
                    "Failed storage upload attempts"
                ))
                .expect("metric"),
            ),
            spool_messages: reg(
                &r,
                IntGauge::with_opts(opts!(
                    "spool_messages",
                    "Messages waiting in the disk spool"
                ))
                .expect("metric"),
            ),
            spool_bytes: reg(
                &r,
                IntGauge::with_opts(opts!("spool_bytes", "Bytes in the disk spool"))
                    .expect("metric"),
            ),
            spool_dropped: reg(
                &r,
                prometheus::IntCounter::with_opts(opts!(
                    "spool_dropped_total",
                    "Spooled messages dropped because the spool was full"
                ))
                .expect("metric"),
            ),
            dest_blocked: reg(
                &r,
                prometheus::IntCounter::with_opts(opts!(
                    "dest_blocked_total",
                    "Camera connections refused by the destination (SSRF) policy"
                ))
                .expect("metric"),
            ),
            bus_publish: reg(
                &r,
                IntCounterVec::new(
                    opts!("bus_publish_total", "NATS publishes by outcome"),
                    &["outcome"],
                )
                .expect("metric"),
            ),
            mjpeg_clients: reg(
                &r,
                IntGaugeVec::new(opts!("mjpeg_clients", "Active MJPEG subscribers"), cam)
                    .expect("metric"),
            ),
            http_requests: reg(
                &r,
                IntCounterVec::new(
                    Opts::new("http_requests_total", "HTTP requests (R8)")
                        .namespace("wm_stream_gateway"),
                    &["route", "method", "status"],
                )
                .expect("metric"),
            ),
            http_latency: reg(
                &r,
                HistogramVec::new(
                    HistogramOpts::new(
                        "http_request_duration_seconds",
                        "HTTP latency, time to headers (R8)",
                    )
                    .namespace("wm_stream_gateway")
                        .buckets(vec![
                            0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5,
                        ]),
                    &["route", "method"],
                )
                .expect("metric"),
            ),
            supervisor_restarts: reg(
                &r,
                IntCounterVec::new(
                    opts!(
                        "supervisor_restarts_total",
                        "Camera supervisor task restarts after panic"
                    ),
                    cam,
                )
                .expect("metric"),
            ),
            registry_reloads: reg(
                &r,
                IntCounterVec::new(
                    opts!("registry_reloads_total", "Camera registry reloads"),
                    &["outcome"],
                )
                .expect("metric"),
            ),
            cameras_configured: reg(
                &r,
                IntGauge::with_opts(opts!("cameras_configured", "Cameras in the registry"))
                    .expect("metric"),
            ),
            clip_routing: reg(
                &r,
                IntCounterVec::new(
                    opts!(
                        "clip_routing_total",
                        "Clip request deliveries by routing outcome (owned|not_owned|mismatch|malformed)"
                    ),
                    &["outcome"],
                )
                .expect("metric"),
            ),
            emergency_active: reg(
                &r,
                IntGaugeVec::new(
                    opts!("emergency_active", "Active emergency commands by action"),
                    &["action"],
                )
                .expect("metric"),
            ),
            ext: crate::ext_metrics::ExtMetrics::new(&r),
            registry: r,
        }
    }

    pub fn set_camera_state(&self, tenant: &str, camera: &str, state: CameraState) {
        for s in CameraState::ALL {
            self.camera_state
                .with_label_values(&[tenant, camera, s.as_str()])
                .set(i64::from(s == state));
        }
    }

    pub fn remove_camera(&self, tenant: &str, camera: &str) {
        for s in CameraState::ALL {
            let _ = self
                .camera_state
                .remove_label_values(&[tenant, camera, s.as_str()]);
        }
        for g in [
            &self.camera_fps_in,
            &self.camera_bitrate_kbps,
            &self.camera_frame_age_seconds,
        ] {
            let _ = g.remove_label_values(&[tenant, camera]);
        }
        let _ = self
            .camera_degrade_level
            .remove_label_values(&[tenant, camera]);
        let _ = self.mjpeg_clients.remove_label_values(&[tenant, camera]);
    }

    pub fn render(&self) -> String {
        let mut buf = Vec::new();
        let enc = TextEncoder::new();
        if enc.encode(&self.registry.gather(), &mut buf).is_err() {
            return String::new();
        }
        String::from_utf8(buf).unwrap_or_default()
    }
}

impl Default for Metrics {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registers_and_renders() {
        let m = Metrics::new();
        m.set_camera_state("t", "c", CameraState::Online);
        m.camera_fps_in.with_label_values(&["t", "c"]).set(5.0);
        let out = m.render();
        assert!(
            out.contains("wm_sg_camera_state{camera_id=\"c\",state=\"online\",tenant_id=\"t\"} 1")
        );
        assert!(out.contains("wm_sg_camera_fps_in"));
        m.remove_camera("t", "c");
        assert!(!m.render().contains("state=\"online\""));
    }
}
