//! Live per-camera runtime state shared between the supervisor, the
//! ffmpeg reader tasks, the HTTP API and the clip service.

use crate::camera::StreamQuality;
use crate::media::frames::FrameHub;
use crate::media::pipeline::PipelineSink;
use crate::metrics::Metrics;
use crate::segments::{MediaInfo, SegmentIndex, SegmentMeta, segment_file_name, stamp_segment};
use crate::state::{CameraState, FailureKind};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Segment directory + index for one quality of one camera.
#[derive(Debug)]
pub struct SegmentStore {
    pub dir: PathBuf,
    pub incoming: PathBuf,
    pub index: SegmentIndex,
    pub media: MediaInfo,
    recent: VecDeque<(u64, Duration)>,
}

impl SegmentStore {
    pub fn open(
        dir: PathBuf,
        quality: StreamQuality,
        quota: u64,
    ) -> std::io::Result<(Self, Vec<SegmentMeta>)> {
        std::fs::create_dir_all(&dir)?;
        let incoming = dir.join("incoming");
        std::fs::create_dir_all(&incoming)?;
        let mut index = SegmentIndex::new(quality, quota);
        let evicted = index.rebuild_from_dir(&dir)?;
        Ok((
            Self {
                dir,
                incoming,
                index,
                media: MediaInfo::unknown(),
                recent: VecDeque::new(),
            },
            evicted,
        ))
    }

    /// Finalise a segment ffmpeg reported as complete (V07 stamping).
    pub fn complete(
        &mut self,
        file: &Path,
        pts_duration: Duration,
        received_at: DateTime<Utc>,
    ) -> std::io::Result<(SegmentMeta, Vec<SegmentMeta>)> {
        let bytes = std::fs::metadata(file)?.len();
        let prev_end = self.index.newest().map(|s| s.end);
        let (start, end) = stamp_segment(prev_end, received_at, pts_duration);
        let seq = self.index.next_seq();
        let name = segment_file_name(start, end, seq, &self.media);
        let path = self.dir.join(name);
        std::fs::rename(file, &path)?;
        let meta = SegmentMeta {
            seq,
            path,
            start,
            end,
            bytes,
            media: self.media.clone(),
        };
        if self.recent.len() == 5 {
            self.recent.pop_front();
        }
        self.recent.push_back((bytes, pts_duration));
        let evicted = self.index.push(meta.clone());
        Ok((meta, evicted))
    }

    pub fn bitrate_kbps(&self) -> u32 {
        let (b, d) = self
            .recent
            .iter()
            .fold((0u64, Duration::ZERO), |(b, d), (bb, dd)| (b + bb, d + *dd));
        if d.is_zero() {
            return 0;
        }
        ((b as f64 * 8.0 / 1000.0) / d.as_secs_f64()).round() as u32
    }

    pub fn stats(&self) -> BufferStats {
        BufferStats {
            oldest: self.index.oldest().map(|s| s.start),
            newest: self.index.newest().map(|s| s.end),
            bytes: self.index.total_bytes(),
            quota_bytes: self.index.quota_bytes(),
            segments: self.index.len(),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BufferStats {
    pub oldest: Option<DateTime<Utc>>,
    pub newest: Option<DateTime<Utc>>,
    pub bytes: u64,
    pub quota_bytes: u64,
    pub segments: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaStatus {
    pub codec: String,
    pub width: u32,
    pub height: u32,
    pub fps: Option<f64>,
}

/// Snapshot served by `GET /v1/cameras` and published as health.
#[derive(Debug, Clone, Serialize)]
pub struct CameraStatus {
    pub camera_id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub name: String,
    pub state: CameraState,
    pub status: &'static str,
    pub reason: Option<String>,
    pub fps_in: f64,
    pub bitrate_kbps: u32,
    pub last_frame_at: Option<DateTime<Utc>>,
    pub consecutive_failures: u32,
    pub degrade_level: u8,
    pub substream_only: bool,
    pub main_recording: bool,
    pub media: Option<MediaStatus>,
    pub buffer_sub: BufferStats,
    pub buffer_main: Option<BufferStats>,
    pub state_since: DateTime<Utc>,
    /// Gateway wall time minus stream PTS progression (V07 drift), ms.
    pub pts_drift_ms: Option<i64>,
    pub mjpeg_clients: usize,
}

/// `health.camera` contract payload.
#[derive(Debug, Clone, Serialize)]
pub struct HealthMessage {
    pub schema_version: u32,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub camera_id: Uuid,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub fps_in: f64,
    pub bitrate_kbps: u32,
    pub last_frame_at: Option<String>,
    pub consecutive_failures: u32,
    pub at: String,
    pub trace_id: String,
    // --- additive extras (schema allows additional properties) ---
    /// V07: gateway wall-clock minus stream PTS progression (DVR clock drift).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pts_drift_ms: Option<i64>,
    /// V09: 0 normal, 1 reduced fps / substream only, 2 keyframe-only.
    pub degrade_level: u8,
}

pub fn rfc3339_ms(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

impl CameraStatus {
    pub fn health_message(&self, trace_id: String) -> HealthMessage {
        HealthMessage {
            schema_version: 1,
            tenant_id: self.tenant_id,
            site_id: self.site_id,
            camera_id: self.camera_id,
            status: self.status,
            reason: self.reason.clone(),
            fps_in: (self.fps_in * 100.0).round() / 100.0,
            bitrate_kbps: self.bitrate_kbps,
            last_frame_at: self.last_frame_at.map(rfc3339_ms),
            consecutive_failures: self.consecutive_failures,
            at: rfc3339_ms(Utc::now()),
            trace_id,
            pts_drift_ms: self.pts_drift_ms,
            degrade_level: self.degrade_level,
        }
    }
}

/// Health of the stream inside the current attempt.
#[derive(Debug)]
struct Live {
    attempt_started: Instant,
    first_data: Option<Instant>,
    last_frame: Option<Instant>,
    last_frame_at: Option<DateTime<Utc>>,
    last_hash: Option<u64>,
    hash_since: Instant,
    last_dims: Option<(u32, u32)>,
    last_out_time: Option<i64>,
    out_time_since: Instant,
    last_progress: Option<(Instant, i64)>,
    inst_speed: Option<f64>,
    nominal_fps: Option<f64>,
    input_media: Option<MediaInfo>,
    media_changed: Option<String>,
    first_seg: Option<(DateTime<Utc>, Duration)>,
    pts_total: Duration,
    pts_drift_ms: Option<i64>,
}

impl Live {
    fn new(now: Instant) -> Self {
        Self {
            attempt_started: now,
            first_data: None,
            last_frame: None,
            last_frame_at: None,
            last_hash: None,
            hash_since: now,
            last_dims: None,
            last_out_time: None,
            out_time_since: now,
            last_progress: None,
            inst_speed: None,
            nominal_fps: None,
            input_media: None,
            media_changed: None,
            first_seg: None,
            pts_total: Duration::ZERO,
            pts_drift_ms: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct WatchdogConfig {
    pub connect_grace: Duration,
    pub stall_timeout: Duration,
    pub freeze_after: Duration,
}

pub struct CameraRuntime {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    labels: [String; 2],
    pub frames: FrameHub,
    pub sub_store: Mutex<SegmentStore>,
    pub main_store: Mutex<SegmentStore>,
    live: Mutex<Live>,
    status: RwLock<CameraStatus>,
    pub mjpeg_clients: AtomicUsize,
    main_active: AtomicBool,
    last_input_media: Mutex<Option<MediaInfo>>,
    metrics: Arc<Metrics>,
    /// BL-21 bandwidth-budget degrade floor (0..=3), set by the bandwidth
    /// manager; the supervisor runs at max(V09 level, budget level).
    budget_level: AtomicU8,
    /// Live viewers (HLS/MJPEG sessions) currently attached.
    pub live_viewers: AtomicUsize,
}

impl CameraRuntime {
    pub fn new(
        id: Uuid,
        tenant_id: Uuid,
        site_id: Uuid,
        name: String,
        camera_dir: &Path,
        quota: u64,
        metrics: Arc<Metrics>,
    ) -> std::io::Result<Self> {
        // Main stream gets 2/3 of the quota when recorded (higher bitrate).
        let (sub, ev1) = SegmentStore::open(camera_dir.join("sub"), StreamQuality::Sub, quota)?;
        let (main, ev2) = SegmentStore::open(camera_dir.join("main"), StreamQuality::Main, quota)?;
        delete_files(ev1.into_iter().chain(ev2));
        let now = Utc::now();
        let status = CameraStatus {
            camera_id: id,
            tenant_id,
            site_id,
            name,
            state: CameraState::Connecting,
            status: CameraState::Connecting.contract_status(),
            reason: None,
            fps_in: 0.0,
            bitrate_kbps: 0,
            last_frame_at: None,
            consecutive_failures: 0,
            degrade_level: 0,
            substream_only: false,
            main_recording: false,
            media: None,
            buffer_sub: sub.stats(),
            buffer_main: None,
            state_since: now,
            pts_drift_ms: None,
            mjpeg_clients: 0,
        };
        Ok(Self {
            id,
            tenant_id,
            site_id,
            labels: [tenant_id.to_string(), id.to_string()],
            frames: FrameHub::new(4),
            sub_store: Mutex::new(sub),
            main_store: Mutex::new(main),
            live: Mutex::new(Live::new(Instant::now())),
            status: RwLock::new(status),
            mjpeg_clients: AtomicUsize::new(0),
            main_active: AtomicBool::new(false),
            last_input_media: Mutex::new(None),
            metrics,
            budget_level: AtomicU8::new(0),
            live_viewers: AtomicUsize::new(0),
        })
    }

    pub fn labels(&self) -> [&str; 2] {
        [&self.labels[0], &self.labels[1]]
    }

    pub fn metrics(&self) -> &Metrics {
        &self.metrics
    }

    pub fn store(&self, q: StreamQuality) -> &Mutex<SegmentStore> {
        match q {
            StreamQuality::Sub => &self.sub_store,
            StreamQuality::Main => &self.main_store,
        }
    }

    pub fn set_quota(&self, quota: u64) {
        for q in [StreamQuality::Sub, StreamQuality::Main] {
            let evicted = self
                .store(q)
                .lock()
                .map(|mut s| s.index.set_quota_bytes(quota))
                .unwrap_or_default();
            self.record_evictions(q, evicted);
        }
    }

    fn record_evictions(&self, q: StreamQuality, evicted: Vec<SegmentMeta>) {
        if evicted.is_empty() {
            return;
        }
        let [t, c] = self.labels();
        self.metrics
            .segments_evicted
            .with_label_values(&[t, c, q.as_str()])
            .inc_by(evicted.len() as u64);
        delete_files(evicted);
    }

    pub fn begin_attempt(&self) {
        if let Ok(mut l) = self.live.lock() {
            let prev_media = l.input_media.take();
            *l = Live::new(Instant::now());
            if prev_media.is_some()
                && let Ok(mut m) = self.last_input_media.lock()
            {
                *m = prev_media;
            }
        }
    }

    /// BL-21: degrade floor requested by the bandwidth budget (0..=3).
    pub fn budget_level(&self) -> u8 {
        self.budget_level.load(Ordering::Relaxed)
    }

    pub fn set_budget_level(&self, level: u8) -> bool {
        self.budget_level.swap(level.min(3), Ordering::Relaxed) != level.min(3)
    }

    pub fn set_main_active(&self, on: bool) {
        self.main_active.store(on, Ordering::Relaxed);
    }

    pub fn main_active(&self) -> bool {
        self.main_active.load(Ordering::Relaxed)
    }

    /// True once frames or segments arrived in the current attempt.
    pub fn has_data(&self) -> bool {
        self.live
            .lock()
            .map(|l| l.first_data.is_some())
            .unwrap_or(false)
    }

    pub fn uptime(&self, now: Instant) -> Duration {
        self.live
            .lock()
            .ok()
            .and_then(|l| l.first_data.map(|f| now.duration_since(f)))
            .unwrap_or_default()
    }

    /// Input frame-rate estimate: nominal fps × instantaneous speed.
    pub fn fps_in(&self) -> f64 {
        self.live
            .lock()
            .ok()
            .and_then(|l| Some(l.nominal_fps? * l.inst_speed.unwrap_or(1.0)))
            .unwrap_or(0.0)
    }

    pub fn inst_speed(&self) -> Option<f64> {
        self.live.lock().ok().and_then(|l| l.inst_speed)
    }

    pub fn take_media_change(&self) -> Option<String> {
        self.live
            .lock()
            .ok()
            .and_then(|mut l| l.media_changed.take())
    }

    /// V04 / stall watchdogs. Returns a failure to act on.
    pub fn check_watchdogs(
        &self,
        now: Instant,
        wd: &WatchdogConfig,
    ) -> Option<(FailureKind, String)> {
        let l = self.live.lock().ok()?;
        match l.last_frame {
            None => {
                if now.duration_since(l.attempt_started) > wd.connect_grace {
                    return Some((
                        FailureKind::Stalled,
                        format!(
                            "no frames within {}s of connecting",
                            wd.connect_grace.as_secs()
                        ),
                    ));
                }
            }
            Some(last) => {
                if now.duration_since(last) > wd.stall_timeout {
                    return Some((
                        FailureKind::Stalled,
                        format!("no frames for {}s", now.duration_since(last).as_secs()),
                    ));
                }
                if l.last_hash.is_some() && now.duration_since(l.hash_since) > wd.freeze_after {
                    return Some((
                        FailureKind::Frozen,
                        format!(
                            "identical frames for {}s",
                            now.duration_since(l.hash_since).as_secs()
                        ),
                    ));
                }
                if l.last_out_time.is_some()
                    && now.duration_since(l.out_time_since) > wd.stall_timeout
                {
                    return Some((
                        FailureKind::Frozen,
                        format!(
                            "stream timestamps not advancing for {}s",
                            now.duration_since(l.out_time_since).as_secs()
                        ),
                    ));
                }
            }
        }
        None
    }

    pub fn status(&self) -> CameraStatus {
        let mut s = self
            .status
            .read()
            .map(|s| s.clone())
            .unwrap_or_else(|e| e.into_inner().clone());
        s.mjpeg_clients = self.mjpeg_clients.load(Ordering::Relaxed);
        s
    }

    /// Update the status snapshot (and gauges) from supervisor state.
    #[allow(clippy::too_many_arguments)]
    pub fn update_status(
        &self,
        name: &str,
        state: CameraState,
        reason: Option<&str>,
        consecutive_failures: u32,
        degrade_level: u8,
        substream_only: bool,
    ) -> bool {
        let fps_in = self.fps_in();
        let (last_frame_at, media, drift) = self
            .live
            .lock()
            .map(|l| {
                (
                    l.last_frame_at,
                    l.input_media.clone().map(|m| MediaStatus {
                        codec: m.codec,
                        width: m.width,
                        height: m.height,
                        fps: l.nominal_fps,
                    }),
                    l.pts_drift_ms,
                )
            })
            .unwrap_or((None, None, None));
        let (buffer_sub, bitrate) = self
            .sub_store
            .lock()
            .map(|s| (s.stats(), s.bitrate_kbps()))
            .unwrap_or_else(|_| {
                (
                    BufferStats {
                        oldest: None,
                        newest: None,
                        bytes: 0,
                        quota_bytes: 0,
                        segments: 0,
                    },
                    0,
                )
            });
        let buffer_main = self
            .main_store
            .lock()
            .ok()
            .map(|s| s.stats())
            .filter(|s| s.segments > 0);
        let main_recording = self.main_active();
        let [t, c] = self.labels();
        self.metrics
            .camera_fps_in
            .with_label_values(&[t, c])
            .set(fps_in);
        self.metrics
            .camera_bitrate_kbps
            .with_label_values(&[t, c])
            .set(f64::from(bitrate));
        self.metrics
            .camera_degrade_level
            .with_label_values(&[t, c])
            .set(i64::from(degrade_level));
        if let Some(at) = last_frame_at {
            let age = (Utc::now() - at).num_milliseconds().max(0) as f64 / 1000.0;
            self.metrics
                .camera_frame_age_seconds
                .with_label_values(&[t, c])
                .set(age);
        }
        for (q, b) in [
            (StreamQuality::Sub, Some(&buffer_sub)),
            (StreamQuality::Main, buffer_main.as_ref()),
        ] {
            if let Some(b) = b {
                self.metrics
                    .buffer_bytes
                    .with_label_values(&[t, c, q.as_str()])
                    .set(b.bytes as i64);
                self.metrics
                    .buffer_quota_ratio
                    .with_label_values(&[t, c, q.as_str()])
                    .set(b.bytes as f64 / b.quota_bytes.max(1) as f64);
            }
        }
        self.metrics
            .mjpeg_clients
            .with_label_values(&[t, c])
            .set(self.mjpeg_clients.load(Ordering::Relaxed) as i64);

        let Ok(mut s) = self.status.write() else {
            return false;
        };
        let changed = s.state != state || s.reason.as_deref() != reason;
        if s.state != state {
            s.state_since = Utc::now();
            self.metrics.set_camera_state(t, c, state);
        }
        s.name = name.to_owned();
        s.state = state;
        s.status = state.contract_status();
        s.reason = reason.map(str::to_owned);
        s.fps_in = fps_in;
        s.bitrate_kbps = bitrate;
        s.last_frame_at = last_frame_at.or(s.last_frame_at);
        s.consecutive_failures = consecutive_failures;
        s.degrade_level = degrade_level;
        s.substream_only = substream_only;
        s.main_recording = main_recording;
        if media.is_some() {
            s.media = media;
        }
        s.buffer_sub = buffer_sub;
        s.buffer_main = buffer_main;
        s.pts_drift_ms = drift.or(s.pts_drift_ms);
        changed
    }

    /// Global disk-pressure eviction of this camera's oldest data.
    pub fn evict_oldest_bytes(&self, bytes: u64) -> u64 {
        let mut freed = 0;
        for q in [StreamQuality::Main, StreamQuality::Sub] {
            if freed >= bytes {
                break;
            }
            let ev = self
                .store(q)
                .lock()
                .map(|mut s| s.index.evict_bytes(bytes - freed))
                .unwrap_or_default();
            freed += ev.iter().map(|s| s.bytes).sum::<u64>();
            self.record_evictions(q, ev);
        }
        freed
    }

    pub fn oldest_segment_start(&self) -> Option<DateTime<Utc>> {
        [StreamQuality::Main, StreamQuality::Sub]
            .into_iter()
            .filter_map(|q| {
                self.store(q)
                    .lock()
                    .ok()
                    .and_then(|s| s.index.oldest().map(|o| o.start))
            })
            .min()
    }

    fn handle_segment(&self, q: StreamQuality, file: PathBuf, dur: Duration, at: DateTime<Utc>) {
        let res = self.store(q).lock().map(|mut s| s.complete(&file, dur, at));
        match res {
            Ok(Ok((meta, evicted))) => {
                let [t, c] = self.labels();
                self.metrics
                    .camera_bytes
                    .with_label_values(&[t, c, q.as_str()])
                    .inc_by(meta.bytes);
                self.record_evictions(q, evicted);
                if q == StreamQuality::Sub
                    && let Ok(mut l) = self.live.lock()
                {
                    l.first_data.get_or_insert_with(Instant::now);
                    // V07: wall-clock vs PTS drift since first segment
                    match l.first_seg {
                        None => l.first_seg = Some((meta.end, dur)),
                        Some((first_end, _)) => {
                            l.pts_total += dur;
                            let wall = (meta.end - first_end).num_milliseconds();
                            l.pts_drift_ms = Some(wall - l.pts_total.as_millis() as i64);
                        }
                    }
                }
            }
            Ok(Err(e)) => {
                tracing::warn!(camera_id = %self.id, error = %e, "failed to finalise segment");
                let _ = std::fs::remove_file(&file);
            }
            Err(_) => tracing::error!(camera_id = %self.id, "segment store mutex poisoned"),
        }
    }
}

/// Delete evicted segment files off the async threads.
pub fn delete_files(segs: impl IntoIterator<Item = SegmentMeta>) {
    let paths: Vec<PathBuf> = segs.into_iter().map(|s| s.path).collect();
    if paths.is_empty() {
        return;
    }
    let work = move || {
        for p in paths {
            let _ = std::fs::remove_file(p);
        }
    };
    match tokio::runtime::Handle::try_current() {
        Ok(h) => {
            h.spawn_blocking(work);
        }
        Err(_) => work(),
    }
}

/// Adapter binding a pipeline (sub or main) to the runtime.
pub struct QualitySink {
    pub rt: Arc<CameraRuntime>,
    pub quality: StreamQuality,
}

impl PipelineSink for QualitySink {
    fn on_frame(&self, jpeg: Bytes, received_at: DateTime<Utc>) {
        if self.quality != StreamQuality::Sub {
            return;
        }
        let frame = self.rt.frames.publish(jpeg, received_at);
        let [t, c] = self.rt.labels();
        self.rt
            .metrics
            .camera_frames
            .with_label_values(&[t, c])
            .inc();
        if let Ok(mut l) = self.rt.live.lock() {
            let now = Instant::now();
            l.first_data.get_or_insert(now);
            l.last_frame = Some(now);
            l.last_frame_at = Some(received_at);
            if l.last_hash != Some(frame.hash) {
                l.last_hash = Some(frame.hash);
                l.hash_since = now;
            }
            let dims = (frame.width, frame.height);
            if let Some(prev) = l.last_dims
                && prev != dims
                && dims != (0, 0)
            {
                l.media_changed = Some(format!(
                    "resolution changed {}x{} -> {}x{}",
                    prev.0, prev.1, dims.0, dims.1
                ));
            }
            l.last_dims = Some(dims);
        }
    }

    fn on_segment(&self, file: PathBuf, pts_duration: Duration, received_at: DateTime<Utc>) {
        self.rt
            .handle_segment(self.quality, file, pts_duration, received_at);
    }

    fn on_media(&self, media: MediaInfo, fps: Option<f64>) {
        if let Ok(mut s) = self.rt.store(self.quality).lock() {
            s.media = media.clone();
        }
        if self.quality != StreamQuality::Sub {
            return;
        }
        let previous = self.rt.last_input_media.lock().ok().and_then(|m| m.clone());
        if let Some(prev) = previous
            && prev != media
        {
            let [t, c] = self.rt.labels();
            self.rt
                .metrics
                .camera_media_changes
                .with_label_values(&[t, c])
                .inc();
            tracing::info!(
                camera_id = %self.rt.id,
                from = %format!("{} {}x{}", prev.codec, prev.width, prev.height),
                to = %format!("{} {}x{}", media.codec, media.width, media.height),
                "stream codec/resolution changed; renegotiated (V08)"
            );
        }
        if let Ok(mut m) = self.rt.last_input_media.lock() {
            *m = Some(media.clone());
        }
        if let Ok(mut l) = self.rt.live.lock() {
            l.input_media = Some(media);
            l.nominal_fps = fps.filter(|f| *f > 0.0 && *f <= 120.0);
        }
    }

    fn on_progress(&self, out_time_us: Option<i64>, _speed: Option<f64>) {
        if self.quality != StreamQuality::Sub {
            return;
        }
        let Some(out) = out_time_us else { return };
        if let Ok(mut l) = self.rt.live.lock() {
            let now = Instant::now();
            if l.last_out_time != Some(out) {
                l.last_out_time = Some(out);
                l.out_time_since = now;
            }
            if let Some((t0, o0)) = l.last_progress {
                let dt = now.duration_since(t0).as_secs_f64();
                if dt > 0.2 {
                    let inst = ((out - o0) as f64 / 1e6 / dt).clamp(0.0, 4.0);
                    l.inst_speed = Some(match l.inst_speed {
                        Some(prev) => prev * 0.7 + inst * 0.3,
                        None => inst,
                    });
                }
            }
            l.last_progress = Some((now, out));
        }
    }
}

/// V09 adaptive degradation: 0 normal → 1 reduced (fps=1, no main
/// recording) → 2 keyframe-only. Hysteresis prevents flapping.
#[derive(Debug)]
pub struct DegradeController {
    level: u8,
    bad_since: Option<Instant>,
    good_since: Option<Instant>,
    last_change: Option<Instant>,
    pub bad_for: Duration,
    pub good_for: Duration,
    pub min_interval: Duration,
    pub bad_speed: f64,
    pub good_speed: f64,
}

impl Default for DegradeController {
    fn default() -> Self {
        Self {
            level: 0,
            bad_since: None,
            good_since: None,
            last_change: None,
            bad_for: Duration::from_secs(20),
            good_for: Duration::from_secs(180),
            min_interval: Duration::from_secs(60),
            bad_speed: 0.85,
            good_speed: 0.97,
        }
    }
}

impl DegradeController {
    pub fn level(&self) -> u8 {
        self.level
    }

    pub fn reset(&mut self) {
        self.level = 0;
        self.bad_since = None;
        self.good_since = None;
        self.last_change = None;
    }

    /// Feed the measured input speed (1.0 = real time). Returns the new
    /// level when it changes.
    pub fn tick(&mut self, now: Instant, speed: Option<f64>) -> Option<u8> {
        let speed = speed?;
        let can_change = self
            .last_change
            .is_none_or(|t| now.duration_since(t) >= self.min_interval);
        if speed < self.bad_speed {
            self.good_since = None;
            let since = *self.bad_since.get_or_insert(now);
            if self.level < 2 && can_change && now.duration_since(since) >= self.bad_for {
                self.level += 1;
                self.last_change = Some(now);
                self.bad_since = None;
                return Some(self.level);
            }
        } else if speed >= self.good_speed {
            self.bad_since = None;
            let since = *self.good_since.get_or_insert(now);
            if self.level > 0 && can_change && now.duration_since(since) >= self.good_for {
                self.level -= 1;
                self.last_change = Some(now);
                self.good_since = None;
                return Some(self.level);
            }
        } else {
            self.bad_since = None;
            self.good_since = None;
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_V09_degrade_steps_down_on_sustained_low_bandwidth_and_recovers() {
        let mut d = DegradeController::default();
        let t0 = Instant::now();
        assert_eq!(d.tick(t0, Some(0.5)), None);
        assert_eq!(d.tick(t0 + Duration::from_secs(10), Some(0.5)), None);
        assert_eq!(d.tick(t0 + Duration::from_secs(21), Some(0.5)), Some(1));
        // min interval between changes
        assert_eq!(d.tick(t0 + Duration::from_secs(45), Some(0.5)), None);
        assert_eq!(d.tick(t0 + Duration::from_secs(85), Some(0.5)), Some(2));
        assert_eq!(
            d.tick(t0 + Duration::from_secs(200), Some(0.5)),
            None,
            "max level"
        );
        // recovery requires sustained good input
        let t1 = t0 + Duration::from_secs(300);
        assert_eq!(d.tick(t1, Some(1.0)), None);
        assert_eq!(
            d.tick(t1 + Duration::from_secs(100), Some(0.9)),
            None,
            "neutral resets"
        );
        assert_eq!(d.tick(t1 + Duration::from_secs(101), Some(1.0)), None);
        assert_eq!(d.tick(t1 + Duration::from_secs(282), Some(1.0)), Some(1));
    }

    #[test]
    fn test_V09_brief_dips_do_not_degrade() {
        let mut d = DegradeController::default();
        let t0 = Instant::now();
        for i in 0..100 {
            let speed = if i % 10 == 0 { 0.3 } else { 1.0 };
            assert_eq!(d.tick(t0 + Duration::from_secs(i), Some(speed)), None);
        }
        assert_eq!(d.level(), 0);
    }

    fn rt(dir: &Path) -> Arc<CameraRuntime> {
        Arc::new(
            CameraRuntime::new(
                Uuid::new_v4(),
                Uuid::new_v4(),
                Uuid::new_v4(),
                "c".into(),
                dir,
                1 << 30,
                Arc::new(Metrics::new()),
            )
            .unwrap(),
        )
    }

    #[test]
    fn test_V04_watchdog_detects_frozen_frames_and_stall() {
        let dir = tempfile::tempdir().unwrap();
        let r = rt(dir.path());
        let wd = WatchdogConfig {
            connect_grace: Duration::from_secs(20),
            stall_timeout: Duration::from_secs(10),
            freeze_after: Duration::from_secs(30),
        };
        let now = Instant::now();
        assert!(r.check_watchdogs(now, &wd).is_none());
        assert_eq!(
            r.check_watchdogs(now + Duration::from_secs(21), &wd)
                .unwrap()
                .0,
            FailureKind::Stalled
        );
        let sink = QualitySink {
            rt: r.clone(),
            quality: StreamQuality::Sub,
        };
        sink.on_frame(Bytes::from_static(b"\xFF\xD8same\xFF\xD9"), Utc::now());
        let t = Instant::now();
        assert!(r.check_watchdogs(t + Duration::from_secs(5), &wd).is_none());
        // same frame keeps arriving -> frozen after 30 s
        if let Ok(mut l) = r.live.lock() {
            l.last_frame = Some(t + Duration::from_secs(31));
        }
        let (kind, detail) = r.check_watchdogs(t + Duration::from_secs(31), &wd).unwrap();
        assert_eq!(kind, FailureKind::Frozen);
        assert!(detail.contains("identical frames"));
        // no frames at all for > stall timeout
        assert_eq!(
            r.check_watchdogs(t + Duration::from_secs(60), &wd)
                .unwrap()
                .0,
            FailureKind::Stalled
        );
    }

    #[test]
    fn test_V04_pts_stall_detected() {
        let dir = tempfile::tempdir().unwrap();
        let r = rt(dir.path());
        let sink = QualitySink {
            rt: r.clone(),
            quality: StreamQuality::Sub,
        };
        let wd = WatchdogConfig {
            connect_grace: Duration::from_secs(20),
            stall_timeout: Duration::from_secs(10),
            freeze_after: Duration::from_secs(300),
        };
        sink.on_progress(Some(1_000_000), None);
        let t = Instant::now();
        if let Ok(mut l) = r.live.lock() {
            l.last_frame = Some(t + Duration::from_secs(12));
            l.last_hash = None;
        }
        let (kind, detail) = r.check_watchdogs(t + Duration::from_secs(12), &wd).unwrap();
        assert_eq!(kind, FailureKind::Frozen);
        assert!(detail.contains("timestamps"));
    }

    #[test]
    fn test_V08_resolution_change_is_flagged() {
        let dir = tempfile::tempdir().unwrap();
        let r = rt(dir.path());
        let sink = QualitySink {
            rt: r.clone(),
            quality: StreamQuality::Sub,
        };
        let jpeg = |w: u8| {
            let mut v = vec![
                0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x01, w, 0x03,
            ];
            v.extend_from_slice(&[0; 9]);
            v.extend_from_slice(&[0xFF, 0xD9]);
            Bytes::from(v)
        };
        sink.on_frame(jpeg(0x40), Utc::now());
        assert!(r.take_media_change().is_none());
        sink.on_frame(jpeg(0x80), Utc::now());
        assert!(
            r.take_media_change()
                .unwrap()
                .contains("resolution changed")
        );
    }

    #[test]
    fn segment_completion_renames_and_indexes() {
        let dir = tempfile::tempdir().unwrap();
        let r = rt(dir.path());
        let sink = QualitySink {
            rt: r.clone(),
            quality: StreamQuality::Sub,
        };
        let incoming = r.sub_store.lock().unwrap().incoming.clone();
        let f = incoming.join("seg_000000000.ts");
        std::fs::write(&f, vec![0u8; 2500]).unwrap();
        sink.on_segment(f.clone(), Duration::from_secs(2), Utc::now());
        assert!(!f.exists());
        let store = r.sub_store.lock().unwrap();
        assert_eq!(store.index.len(), 1);
        assert!(store.index.newest().unwrap().path.exists());
        assert_eq!(store.bitrate_kbps(), 10);
        drop(store);
        assert!(r.has_data());
    }
}
