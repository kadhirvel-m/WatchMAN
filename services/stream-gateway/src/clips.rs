//! Clip cutting (contracts `cmd.clip.request` → `cmd.clip.ready`).
//!
//! Segments covering `[from, to]` (max 120 s) are hard-linked out of the
//! ring buffer (so eviction cannot race the cut), concatenated and
//! remuxed to MP4 (faststart, no re-encode), hashed with SHA-256 (P08) and
//! uploaded to `clips/<tenant>/<camera>/<date>/<request_id>.mp4`.
//! Windows not in the buffer yield `partial` / `failed` with a reason and a
//! snapshot fallback when possible (V10).

use crate::bus::{OutboundMessage, Publisher};
use crate::camera::StreamQuality;
use crate::config::Config;
use crate::media::tools::{ffconcat_quote, grab_frame, probe_duration, remux_args, run_tool};
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::runtime::{CameraRuntime, rfc3339_ms};
use crate::segments::{SegmentMeta, Selection};
use crate::storage::{ObjectStore, StorageError};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::sync::Semaphore;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipReason {
    Event,
    Manual,
    Assistant,
    Panic,
    Evidence,
}

/// Unknown fields are ignored (schema: forward compatibility).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipRequest {
    #[serde(default)]
    pub schema_version: Option<u32>,
    pub request_id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub camera_id: Uuid,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    #[serde(default)]
    pub quality: StreamQuality,
    pub reason: ClipReason,
    #[serde(default)]
    pub event_id: Option<Uuid>,
    pub requested_by: String,
    #[serde(default)]
    pub trace_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipStatus {
    Ok,
    Partial,
    Failed,
}

impl ClipStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Partial => "partial",
            Self::Failed => "failed",
        }
    }
}

/// `cmd.clip.ready` payload (contract fields + additive extras).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ClipReady {
    pub schema_version: u32,
    pub request_id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub camera_id: Uuid,
    pub status: ClipStatus,
    pub storage_bucket: String,
    pub storage_key: Option<String>,
    pub duration_s: f64,
    pub size_bytes: u64,
    pub sha256: Option<String>,
    pub error: Option<String>,
    /// Gateway-time window actually covered (V07).
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    /// V10 fallback snapshot (same bucket) when the clip failed.
    pub snapshot_key: Option<String>,
    pub event_id: Option<Uuid>,
    pub trace_id: Option<String>,
    // --- additive extras (allowed by additionalProperties) ---
    pub quality_served: Option<StreamQuality>,
    pub coverage_ratio: f64,
    pub requested_from: String,
    pub requested_to: String,
    pub created_at: String,
}

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum ClipError {
    #[error("invalid request: {0}")]
    Invalid(String),
    #[error("camera not found")]
    CameraNotFound,
    #[error("duplicate request already in progress")]
    InProgress,
    #[error("transient failure: {0}")]
    Transient(String),
}

/// Validate a request against the contract limits (pure).
pub fn validate_request(
    req: &ClipRequest,
    max: Duration,
    now: DateTime<Utc>,
    max_wait: Duration,
) -> Result<(), ClipError> {
    if req.schema_version.is_some_and(|v| v != 1) {
        return Err(ClipError::Invalid("unsupported schema_version".into()));
    }
    if req.to <= req.from {
        return Err(ClipError::Invalid("`to` must be after `from`".into()));
    }
    let len = (req.to - req.from).to_std().unwrap_or_default();
    if len > max {
        return Err(ClipError::Invalid(format!(
            "clip length {}s exceeds maximum {}s",
            len.as_secs(),
            max.as_secs()
        )));
    }
    let max_wait = chrono::Duration::from_std(max_wait).unwrap_or_default();
    if req.to > now + max_wait {
        return Err(ClipError::Invalid("`to` is too far in the future".into()));
    }
    if req.requested_by.is_empty() || req.requested_by.len() > 128 {
        return Err(ClipError::Invalid(
            "requested_by must be 1..=128 chars".into(),
        ));
    }
    Ok(())
}

/// Decide clip status from the selection (pure, V10/V08).
pub fn classify(sel: &Selection, ok_coverage: f64) -> (ClipStatus, Option<String>) {
    if sel.segments.is_empty() {
        return (
            ClipStatus::Failed,
            Some("not_in_buffer: requested window is not in the segment buffer".into()),
        );
    }
    let ratio = sel.coverage_ratio();
    let mut reasons = Vec::new();
    if ratio < ok_coverage {
        let gaps: Vec<String> = sel
            .gaps
            .iter()
            .take(5)
            .map(|(a, b)| format!("{}..{}", rfc3339_ms(*a), rfc3339_ms(*b)))
            .collect();
        reasons.push(format!(
            "partial_coverage: {:.0}% of window recorded; gaps {}",
            ratio * 100.0,
            gaps.join(", ")
        ));
    }
    if sel.media_changed {
        reasons.push("codec_or_resolution_changed: largest consistent part returned".into());
    }
    if reasons.is_empty() {
        (ClipStatus::Ok, None)
    } else {
        (ClipStatus::Partial, Some(reasons.join("; ")))
    }
}

pub fn storage_key(req: &ClipRequest, ext: &str) -> String {
    format!(
        "{}/{}/{}/{}.{ext}",
        req.tenant_id,
        req.camera_id,
        req.from.format("%Y-%m-%d"),
        req.request_id
    )
}

pub struct ClipService {
    cfg: Arc<Config>,
    registry: Arc<Registry>,
    store: Arc<dyn ObjectStore>,
    publisher: Arc<Publisher>,
    metrics: Arc<Metrics>,
    sem: Arc<Semaphore>,
    inflight: Mutex<HashMap<Uuid, ()>>,
    done: Mutex<(HashMap<Uuid, ClipReady>, VecDeque<Uuid>)>,
}

struct InflightGuard<'a>(&'a ClipService, Uuid);
impl Drop for InflightGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut m) = self.0.inflight.lock() {
            m.remove(&self.1);
        }
    }
}

impl ClipService {
    pub fn new(
        cfg: Arc<Config>,
        registry: Arc<Registry>,
        store: Arc<dyn ObjectStore>,
        publisher: Arc<Publisher>,
        metrics: Arc<Metrics>,
    ) -> Self {
        Self {
            sem: Arc::new(Semaphore::new(cfg.clip_concurrency)),
            cfg,
            registry,
            store,
            publisher,
            metrics,
            inflight: Mutex::new(HashMap::new()),
            done: Mutex::new((HashMap::new(), VecDeque::new())),
        }
    }

    /// Synchronous checks done before accepting a request (HTTP 4xx / NATS term).
    pub fn precheck(&self, req: &ClipRequest) -> Result<Arc<CameraRuntime>, ClipError> {
        validate_request(
            req,
            self.cfg.max_clip,
            Utc::now(),
            self.cfg.clip_post_roll_wait,
        )?;
        let h = self
            .registry
            .get(req.camera_id)
            .ok_or(ClipError::CameraNotFound)?;
        // tenant isolation: camera must belong to the requesting tenant/site
        if h.runtime.tenant_id != req.tenant_id || h.runtime.site_id != req.site_id {
            return Err(ClipError::CameraNotFound);
        }
        Ok(h.runtime.clone())
    }

    pub fn cached(&self, id: Uuid) -> Option<ClipReady> {
        self.done.lock().ok()?.0.get(&id).cloned()
    }

    fn remember(&self, r: &ClipReady) {
        if let Ok(mut d) = self.done.lock() {
            if d.0.insert(r.request_id, r.clone()).is_none() {
                d.1.push_back(r.request_id);
            }
            while d.1.len() > 2048 {
                if let Some(old) = d.1.pop_front() {
                    d.0.remove(&old);
                }
            }
        }
    }

    /// Build a `failed` result for a request that could not be processed.
    pub fn failed(&self, req: &ClipRequest, error: String) -> ClipReady {
        ClipReady {
            schema_version: 1,
            request_id: req.request_id,
            tenant_id: req.tenant_id,
            site_id: req.site_id,
            camera_id: req.camera_id,
            status: ClipStatus::Failed,
            storage_bucket: self.cfg.storage_bucket.clone(),
            storage_key: None,
            duration_s: 0.0,
            size_bytes: 0,
            sha256: None,
            error: Some(error),
            started_at: None,
            ended_at: None,
            snapshot_key: None,
            event_id: req.event_id,
            trace_id: req.trace_id.clone(),
            quality_served: None,
            coverage_ratio: 0.0,
            requested_from: rfc3339_ms(req.from),
            requested_to: rfc3339_ms(req.to),
            created_at: rfc3339_ms(Utc::now()),
        }
    }

    pub async fn publish_ready(&self, r: &ClipReady) {
        let (_, headers) = crate::telemetry::trace_headers();
        match serde_json::to_vec(r) {
            Ok(payload) => {
                self.publisher
                    .publish(OutboundMessage {
                        subject: format!("wm.cmd.clip.ready.{}", r.tenant_id),
                        payload: Bytes::from(payload),
                        // idempotent: replays are de-duplicated by JetStream
                        msg_id: Some(format!("clip-ready-{}", r.request_id)),
                        headers,
                    })
                    .await;
            }
            Err(e) => tracing::error!(error = %e, "encode clip.ready"),
        }
    }

    /// Process a request end-to-end and publish `cmd.clip.ready`.
    /// `last_attempt`: on transient errors publish `failed` instead of
    /// returning `Transient` (so the requester always gets an answer).
    pub async fn process(
        &self,
        req: ClipRequest,
        last_attempt: bool,
    ) -> Result<ClipReady, ClipError> {
        if let Some(r) = self.cached(req.request_id) {
            self.publish_ready(&r).await;
            return Ok(r);
        }
        {
            let mut m = self
                .inflight
                .lock()
                .map_err(|_| ClipError::Transient("lock".into()))?;
            if m.insert(req.request_id, ()).is_some() {
                return Err(ClipError::InProgress);
            }
        }
        let _guard = InflightGuard(self, req.request_id);
        let started = Instant::now();
        let rt = match self.precheck(&req) {
            Ok(rt) => rt,
            Err(e @ (ClipError::Invalid(_) | ClipError::CameraNotFound)) => {
                let r = self.failed(&req, e.to_string());
                self.finish(&r, started).await;
                return Ok(r);
            }
            Err(e) => return Err(e),
        };
        let _permit = self
            .sem
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| ClipError::Transient("shutting down".into()))?;

        // Post-roll: wait until the window end has been recorded.
        let ready_at =
            req.to + chrono::Duration::seconds(i64::from(self.cfg.segment_seconds) * 2 + 1);
        let now = Utc::now();
        if ready_at > now {
            let wait = (ready_at - now)
                .to_std()
                .unwrap_or_default()
                .min(self.cfg.clip_post_roll_wait);
            tokio::time::sleep(wait).await;
        }

        let result = self.cut_and_upload(&req, &rt).await;
        let ready = match result {
            Ok(r) => r,
            Err(ClipError::Transient(e)) if !last_attempt => {
                tracing::warn!(request_id = %req.request_id, error = %e, "clip transient failure; will retry");
                return Err(ClipError::Transient(e));
            }
            Err(e) => self.failed(&req, e.to_string()),
        };
        self.finish(&ready, started).await;
        Ok(ready)
    }

    async fn finish(&self, r: &ClipReady, started: Instant) {
        self.metrics
            .clip_requests
            .with_label_values(&[r.status.as_str()])
            .inc();
        self.metrics
            .clip_duration_seconds
            .with_label_values(&[r.status.as_str()])
            .observe(started.elapsed().as_secs_f64());
        if r.status != ClipStatus::Failed {
            self.metrics.clip_bytes.inc_by(r.size_bytes);
        }
        tracing::info!(
            request_id = %r.request_id,
            tenant_id = %r.tenant_id,
            camera_id = %r.camera_id,
            status = r.status.as_str(),
            duration_s = r.duration_s,
            size_bytes = r.size_bytes,
            error = r.error.as_deref().unwrap_or(""),
            "clip processed"
        );
        self.remember(r);
        self.publish_ready(r).await;
    }

    fn select(&self, rt: &CameraRuntime, req: &ClipRequest) -> (StreamQuality, Selection, PathBuf) {
        let pick = |q: StreamQuality| -> Option<(Selection, PathBuf)> {
            let s = rt.store(q).lock().ok()?;
            Some((s.index.select(req.from, req.to), s.dir.clone()))
        };
        if req.quality == StreamQuality::Main
            && let Some((sel, dir)) = pick(StreamQuality::Main)
            && !sel.segments.is_empty()
        {
            return (StreamQuality::Main, sel, dir);
        }
        let (sel, dir) = pick(StreamQuality::Sub).unwrap_or_else(|| {
            (
                Selection {
                    segments: vec![],
                    covered: Duration::ZERO,
                    requested: Duration::ZERO,
                    trim_start: Duration::ZERO,
                    output_duration: Duration::ZERO,
                    gaps: vec![],
                    media_changed: false,
                },
                PathBuf::new(),
            )
        });
        (StreamQuality::Sub, sel, dir)
    }

    async fn cut_and_upload(
        &self,
        req: &ClipRequest,
        rt: &CameraRuntime,
    ) -> Result<ClipReady, ClipError> {
        let (quality, sel, _) = self.select(rt, req);
        let (status, reason) = classify(&sel, self.cfg.clip_ok_coverage);
        let job_dir = self
            .cfg
            .data_dir
            .join("tmp")
            .join(format!("clip-{}", req.request_id));
        let _cleanup = DirCleanup(job_dir.clone());
        tokio::fs::create_dir_all(&job_dir)
            .await
            .map_err(|e| ClipError::Transient(format!("tmp dir: {e}")))?;

        if status == ClipStatus::Failed {
            let mut r = self.failed(req, reason.unwrap_or_default());
            r.snapshot_key = self.snapshot_fallback(req, rt, &job_dir).await;
            return Ok(r);
        }

        let linked = link_segments(&sel.segments, &job_dir)
            .await
            .map_err(|e| ClipError::Transient(format!("link segments: {e}")))?;
        let list = job_dir.join("list.ffconcat");
        let mut body = String::from("ffconcat version 1.0\n");
        for name in &linked {
            body.push_str(&format!("file '{}'\n", ffconcat_quote(name)));
        }
        tokio::fs::write(&list, body)
            .await
            .map_err(|e| ClipError::Transient(format!("write list: {e}")))?;
        let out = job_dir.join("clip.mp4");
        let hevc = sel
            .segments
            .first()
            .is_some_and(|s| matches!(s.media.codec.as_str(), "hevc" | "h265"));
        run_tool(
            &self.cfg.ffmpeg_path,
            &remux_args(&list, &out, sel.trim_start, sel.output_duration, hevc),
            Duration::from_secs(90),
            0,
        )
        .await
        .map_err(|e| ClipError::Transient(format!("remux: {e}")))?;

        let size = tokio::fs::metadata(&out)
            .await
            .map_err(|e| ClipError::Transient(format!("output missing: {e}")))?
            .len();
        if size == 0 {
            return Err(ClipError::Transient("remux produced empty file".into()));
        }
        let duration = probe_duration(&self.cfg.ffprobe_path, &out)
            .await
            .unwrap_or(sel.output_duration.as_secs_f64());
        let sha = sha256_file(&out)
            .await
            .map_err(|e| ClipError::Transient(format!("hash: {e}")))?;
        let key = storage_key(req, "mp4");
        self.store
            .put_file(&self.cfg.storage_bucket, &key, &out, "video/mp4")
            .await
            .map_err(|e| match e {
                StorageError::Permanent(m) => {
                    ClipError::Invalid(format!("storage rejected clip: {m}"))
                }
                other => ClipError::Transient(other.to_string()),
            })?;

        let mut error = reason;
        if quality != req.quality {
            let note = "main_stream_unavailable: served substream".to_string();
            error = Some(match error {
                Some(e) => format!("{e}; {note}"),
                None => note,
            });
        }
        Ok(ClipReady {
            schema_version: 1,
            request_id: req.request_id,
            tenant_id: req.tenant_id,
            site_id: req.site_id,
            camera_id: req.camera_id,
            status,
            storage_bucket: self.cfg.storage_bucket.clone(),
            storage_key: Some(key),
            duration_s: (duration * 1000.0).round() / 1000.0,
            size_bytes: size,
            sha256: Some(sha),
            error,
            started_at: sel
                .segments
                .first()
                .map(|s| rfc3339_ms(s.start.max(req.from))),
            ended_at: sel.segments.last().map(|s| rfc3339_ms(s.end.min(req.to))),
            snapshot_key: None,
            event_id: req.event_id,
            trace_id: req.trace_id.clone(),
            quality_served: Some(quality),
            coverage_ratio: (sel.coverage_ratio() * 1000.0).round() / 1000.0,
            requested_from: rfc3339_ms(req.from),
            requested_to: rfc3339_ms(req.to),
            created_at: rfc3339_ms(Utc::now()),
        })
    }

    /// V10 fallback: nearest recorded frame (±5 min) or the live frame if
    /// the window is recent.
    async fn snapshot_fallback(
        &self,
        req: &ClipRequest,
        rt: &CameraRuntime,
        job: &Path,
    ) -> Option<String> {
        let mid = req.from + (req.to - req.from) / 2;
        let nearest: Option<SegmentMeta> = rt.sub_store.lock().ok().and_then(|s| {
            s.index
                .iter()
                .min_by_key(|seg| (seg.start - mid).num_milliseconds().abs())
                .cloned()
        });
        let mut jpeg: Option<Vec<u8>> = None;
        if let Some(seg) = nearest
            && (seg.start - mid).num_seconds().abs() <= 300
        {
            let local = job.join("nearest.ts");
            if link_or_copy(&seg.path, &local).await.is_ok() {
                jpeg = grab_frame(&self.cfg.ffmpeg_path, &local, 3).await.ok();
            }
        }
        if jpeg.is_none()
            && (Utc::now() - req.to).num_seconds() <= 120
            && let Some(f) = rt.frames.latest()
        {
            jpeg = Some(f.jpeg.to_vec());
        }
        let jpeg = jpeg.filter(|j| !j.is_empty())?;
        let path = job.join("fallback.jpg");
        tokio::fs::write(&path, &jpeg).await.ok()?;
        let key = storage_key(req, "jpg");
        match self
            .store
            .put_file(&self.cfg.storage_bucket, &key, &path, "image/jpeg")
            .await
        {
            Ok(()) => Some(key),
            Err(e) => {
                tracing::warn!(error = %e, "fallback snapshot upload failed");
                None
            }
        }
    }
}

struct DirCleanup(PathBuf);
impl Drop for DirCleanup {
    fn drop(&mut self) {
        let p = std::mem::take(&mut self.0);
        let work = move || {
            let _ = std::fs::remove_dir_all(p);
        };
        match tokio::runtime::Handle::try_current() {
            Ok(h) => {
                h.spawn_blocking(work);
            }
            Err(_) => work(),
        }
    }
}

async fn link_or_copy(src: &Path, dst: &Path) -> std::io::Result<()> {
    match tokio::fs::hard_link(src, dst).await {
        Ok(()) => Ok(()),
        Err(_) => tokio::fs::copy(src, dst).await.map(|_| ()),
    }
}

/// Hard-link segments into the job dir so quota eviction cannot delete
/// them mid-cut. Segments already evicted are skipped.
async fn link_segments(segs: &[SegmentMeta], job: &Path) -> std::io::Result<Vec<String>> {
    let mut names = Vec::new();
    for (i, s) in segs.iter().enumerate() {
        let name = format!("{i:05}.ts");
        if link_or_copy(&s.path, &job.join(&name)).await.is_ok() {
            names.push(name);
        }
    }
    if names.is_empty() {
        return Err(std::io::Error::other("all selected segments were evicted"));
    }
    Ok(names)
}

pub async fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut f = tokio::fs::File::open(path).await?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn t(s: i64) -> DateTime<Utc> {
        Utc.timestamp_opt(1_800_000_000 + s, 0).unwrap()
    }

    fn req(from: i64, to: i64) -> ClipRequest {
        ClipRequest {
            schema_version: None,
            request_id: Uuid::nil(),
            tenant_id: Uuid::nil(),
            site_id: Uuid::nil(),
            camera_id: Uuid::nil(),
            from: t(from),
            to: t(to),
            quality: StreamQuality::Sub,
            reason: ClipReason::Event,
            event_id: None,
            requested_by: "vision-worker".into(),
            trace_id: None,
        }
    }

    #[test]
    fn test_V10_validation_limits() {
        let max = Duration::from_secs(120);
        let wait = Duration::from_secs(150);
        assert!(validate_request(&req(0, 120), max, t(500), wait).is_ok());
        assert!(matches!(
            validate_request(&req(0, 121), max, t(500), wait),
            Err(ClipError::Invalid(_))
        ));
        assert!(validate_request(&req(10, 10), max, t(500), wait).is_err());
        assert!(validate_request(&req(10, 5), max, t(500), wait).is_err());
        // post-roll in the near future is fine, far future is not
        assert!(validate_request(&req(0, 100), max, t(0), wait).is_ok());
        assert!(validate_request(&req(400, 500), max, t(0), wait).is_err());
    }

    #[test]
    fn request_ignores_unknown_fields_and_parses_contract() {
        let ok = r#"{"request_id":"00000000-0000-0000-0000-000000000001","tenant_id":"00000000-0000-0000-0000-000000000002","site_id":"00000000-0000-0000-0000-000000000003","camera_id":"00000000-0000-0000-0000-000000000004","from":"2026-12-01T18:30:00.000Z","to":"2026-12-01T18:30:20.000Z","quality":"main","reason":"event","event_id":null,"requested_by":"vision-worker"}"#;
        let r: ClipRequest = serde_json::from_str(ok).unwrap();
        assert_eq!(r.quality, StreamQuality::Main);
        let extra = ok.replace("\"reason\"", "\"future_field\":1,\"reason\"");
        assert!(serde_json::from_str::<ClipRequest>(&extra).is_ok());
        let bad_reason = ok.replace("\"event\"", "\"bogus\"");
        assert!(serde_json::from_str::<ClipRequest>(&bad_reason).is_err());
    }

    #[test]
    fn storage_key_layout() {
        let mut r = req(0, 10);
        r.tenant_id = Uuid::from_u128(1);
        r.camera_id = Uuid::from_u128(2);
        r.request_id = Uuid::from_u128(3);
        let k = storage_key(&r, "mp4");
        assert_eq!(
            k,
            format!(
                "{}/{}/{}/{}.mp4",
                Uuid::from_u128(1),
                Uuid::from_u128(2),
                t(0).format("%Y-%m-%d"),
                Uuid::from_u128(3)
            )
        );
        assert!(crate::storage::validate_key(&k));
    }

    fn sel(
        segs: usize,
        covered: u64,
        requested: u64,
        gaps: usize,
        media_changed: bool,
    ) -> Selection {
        let seg = SegmentMeta {
            seq: 0,
            path: PathBuf::new(),
            start: t(0),
            end: t(2),
            bytes: 1,
            media: crate::segments::MediaInfo::unknown(),
        };
        Selection {
            segments: vec![seg; segs],
            covered: Duration::from_secs(covered),
            requested: Duration::from_secs(requested),
            trim_start: Duration::ZERO,
            output_duration: Duration::from_secs(covered),
            gaps: (0..gaps).map(|i| (t(i as i64), t(i as i64 + 1))).collect(),
            media_changed,
        }
    }

    #[test]
    fn test_V10_classify_ok_partial_failed() {
        assert_eq!(classify(&sel(5, 10, 10, 0, false), 0.95).0, ClipStatus::Ok);
        let (s, why) = classify(&sel(2, 4, 10, 1, false), 0.95);
        assert_eq!(s, ClipStatus::Partial);
        assert!(why.unwrap().starts_with("partial_coverage: 40%"));
        let (s, why) = classify(&sel(0, 0, 10, 1, false), 0.95);
        assert_eq!(s, ClipStatus::Failed);
        assert!(why.unwrap().starts_with("not_in_buffer"));
    }

    #[test]
    fn test_V08_classify_media_change_is_partial() {
        let (s, why) = classify(&sel(3, 10, 10, 0, true), 0.95);
        assert_eq!(s, ClipStatus::Partial);
        assert!(why.unwrap().contains("codec_or_resolution_changed"));
    }

    #[tokio::test]
    async fn test_P08_sha256_of_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x");
        std::fs::write(&p, b"abc").unwrap();
        assert_eq!(
            sha256_file(&p).await.unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
