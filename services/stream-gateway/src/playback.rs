//! Recorded playback: recording search (DVR + local ring buffer) and
//! time-range playback served as HLS VOD/EVENT (fMP4) or MP4 behind a signed
//! media URL.
//!
//! Sources:
//! * `buffer` – segments still in this gateway's ring buffer. They are
//!   hard-linked into `$WM_DATA_DIR/playback/<playback_id>/` so ring eviction
//!   cannot pull them from under a viewer, then packaged on demand.
//! * `dvr` – the recorder's own archive through the vendor RTSP playback URL
//!   (`recorder::playback_url`). ffmpeg copies it into 2 s TS segments in the
//!   playback directory; the playlist grows as an EVENT playlist. A DVR
//!   playback takes one recorder session permit (V03) and one of
//!   `WM_PLAYBACK_MAX_DVR_SESSIONS`. When either is unavailable the request
//!   falls back to the buffer (source `auto`) or fails with 503.
//!
//! All timestamps returned are UTC on the gateway timeline: DVR spans are
//! corrected with the recorder's stored/measured clock offset (V07).

use crate::camera::{CameraConfig, StreamQuality};
use crate::config::Config;
use crate::hls::{self, FragmentCache, PlaylistKind, PlaylistSeg, SegmentSource};
use crate::media::ffmpeg::InputSource;
use crate::media::tools::{ffconcat_quote, remux_args, run_tool};
use crate::media_token::{self, Claims, TokenKind};
use crate::metrics::Metrics;
use crate::recorder::health::RecorderHub;
use crate::recorder::{self, RecSpan, gaps_and_coverage, merge_spans};
use crate::registry::Registry;
use crate::runtime::{CameraRuntime, rfc3339_ms};
use crate::segments::MediaInfo;
use crate::supervisor::InputFactory;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

/// A playback session with no media request for this long is torn down.
pub const PLAYBACK_IDLE: Duration = Duration::from_secs(120);
/// Hard cap on a playback session's lifetime.
pub const PLAYBACK_MAX_LIFETIME: Duration = Duration::from_secs(3 * 3600);
/// Gaps shorter than this are not reported.
const MIN_GAP: Duration = Duration::from_secs(3);
const DVR_SEGMENT_SECS: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Buffer,
    Dvr,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Buffer => "buffer",
            Self::Dvr => "dvr",
        }
    }
}

fn parse_source(s: Option<&str>) -> Result<Option<SourceKind>, PlaybackError> {
    match s.unwrap_or("auto") {
        "auto" => Ok(None),
        "buffer" => Ok(Some(SourceKind::Buffer)),
        "dvr" => Ok(Some(SourceKind::Dvr)),
        o => Err(PlaybackError::Invalid(format!(
            "source must be auto|buffer|dvr, got {o}"
        ))),
    }
}

fn parse_quality(s: Option<&str>) -> Result<StreamQuality, PlaybackError> {
    match s.unwrap_or("auto") {
        "auto" | "high" | "main" => Ok(StreamQuality::Main),
        "low" | "sub" | "medium" => Ok(StreamQuality::Sub),
        o => Err(PlaybackError::Invalid(format!(
            "quality must be auto|high|low|main|sub, got {o}"
        ))),
    }
}

#[derive(Debug, thiserror::Error)]
pub enum PlaybackError {
    #[error("{0}")]
    Invalid(String),
    #[error("camera not found")]
    CameraNotFound,
    #[error("playback not found")]
    NotFound,
    #[error("no recording in the requested range")]
    NoRecording,
    #[error("{0}")]
    Unavailable(String),
}

#[derive(Debug, Clone, Serialize)]
pub struct SpanOut {
    pub start: String,
    pub end: String,
    pub quality: &'static str,
    pub source: SourceKind,
}

#[derive(Debug, Clone, Serialize)]
pub struct GapView {
    pub start: String,
    pub end: String,
    /// offline | no_recording | retention | unknown
    pub reason: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceStatus {
    /// ok | unavailable | not_configured | error | skipped
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub earliest_available_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecordingsView {
    pub camera_id: Uuid,
    pub tenant_id: Uuid,
    pub from: String,
    pub to: String,
    pub earliest_available_at: Option<String>,
    pub segments: Vec<SpanOut>,
    pub gaps: Vec<GapView>,
    pub coverage_ratio: f64,
    pub sources: HashMap<&'static str, SourceStatus>,
    /// DVR clock minus UTC applied to DVR timestamps (V07).
    pub clock_offset_ms: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreatePlaybackRequest {
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    #[serde(default)]
    pub quality: Option<String>,
    /// hls (default) | mp4
    #[serde(default)]
    pub format: Option<String>,
    /// auto (default) | buffer | dvr
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub viewer_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlaybackView {
    pub playback_id: Uuid,
    pub camera_id: Uuid,
    pub tenant_id: Uuid,
    pub from: String,
    pub to: String,
    pub format: &'static str,
    pub source: SourceKind,
    pub quality: &'static str,
    pub url: String,
    pub hls_url: String,
    pub mp4_url: String,
    pub token: String,
    pub expires_at: String,
    pub ttl_seconds: u64,
    pub coverage_ratio: f64,
    pub gaps: Vec<GapView>,
    /// `complete` (VOD) or `recording` (DVR copy still running).
    pub state: &'static str,
}

#[derive(Debug, Clone)]
pub struct PbSegment {
    pub index: u64,
    pub src: SegmentSource,
    pub end: DateTime<Utc>,
}

pub struct PlaybackSession {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub camera_id: Uuid,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub format: &'static str,
    pub source: SourceKind,
    pub quality: StreamQuality,
    pub dir: PathBuf,
    pub created: Instant,
    pub created_at: DateTime<Utc>,
    pub segments: Mutex<Vec<PbSegment>>,
    pub done: AtomicBool,
    pub failed: Mutex<Option<String>>,
    pub gaps: Vec<(DateTime<Utc>, DateTime<Utc>)>,
    pub coverage: f64,
    last_access: Mutex<Instant>,
    pub bytes_served: AtomicU64,
    cancel: CancellationToken,
    mp4_lock: tokio::sync::Mutex<()>,
}

impl PlaybackSession {
    pub fn touch(&self) {
        if let Ok(mut l) = self.last_access.lock() {
            *l = Instant::now();
        }
    }
    fn idle_for(&self) -> Duration {
        self.last_access
            .lock()
            .map(|l| l.elapsed())
            .unwrap_or_default()
    }
    pub fn segments(&self) -> Vec<PbSegment> {
        self.segments.lock().map(|s| s.clone()).unwrap_or_default()
    }
    pub fn is_done(&self) -> bool {
        self.done.load(Ordering::Acquire)
    }
}

/// Contiguous buffer runs (sub + main) as `(start, end, quality)`.
fn buffer_runs(
    rt: &CameraRuntime,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Vec<(DateTime<Utc>, DateTime<Utc>, StreamQuality)> {
    let mut out = Vec::new();
    for q in [StreamQuality::Main, StreamQuality::Sub] {
        let spans: Vec<_> = rt
            .store(q)
            .lock()
            .map(|s| {
                s.index
                    .iter()
                    .filter(|m| m.end > from && m.start < to)
                    .map(|m| (m.start.max(from), m.end.min(to)))
                    .collect()
            })
            .unwrap_or_default();
        for (a, b) in merge_spans(spans, from, to) {
            out.push((a, b, q));
        }
    }
    out
}

fn buffer_oldest(rt: &CameraRuntime) -> Option<DateTime<Utc>> {
    [StreamQuality::Sub, StreamQuality::Main]
        .iter()
        .filter_map(|q| rt.store(*q).lock().ok()?.index.oldest().map(|m| m.start))
        .min()
}

/// Gap reasons: before the earliest available data → retention; when the
/// DVR answered → no_recording; buffer-only → offline (the stream was down);
/// otherwise unknown.
fn classify_gaps(
    gaps: &[(DateTime<Utc>, DateTime<Utc>)],
    earliest: Option<DateTime<Utc>>,
    dvr_ok: bool,
    buffer_only: bool,
) -> Vec<GapView> {
    gaps.iter()
        .map(|(a, b)| GapView {
            start: rfc3339_ms(*a),
            end: rfc3339_ms(*b),
            reason: if earliest.is_some_and(|e| *b <= e) {
                "retention"
            } else if dvr_ok {
                "no_recording"
            } else if buffer_only {
                "offline"
            } else {
                "unknown"
            },
        })
        .collect()
}

pub struct PlaybackManager {
    cfg: Arc<Config>,
    registry: Arc<Registry>,
    recorders: Arc<RecorderHub>,
    metrics: Arc<Metrics>,
    pub cache: Arc<FragmentCache>,
    inputs: Arc<dyn InputFactory>,
    sessions: RwLock<HashMap<Uuid, Arc<PlaybackSession>>>,
    dvr_sem: Arc<Semaphore>,
    root: PathBuf,
    bandwidth: Option<Arc<crate::bandwidth::BandwidthManager>>,
}

impl PlaybackManager {
    pub fn new(
        cfg: Arc<Config>,
        registry: Arc<Registry>,
        recorders: Arc<RecorderHub>,
        metrics: Arc<Metrics>,
        cache: Arc<FragmentCache>,
        inputs: Arc<dyn InputFactory>,
        bandwidth: Option<Arc<crate::bandwidth::BandwidthManager>>,
    ) -> Self {
        let root = cfg.data_dir.join("playback");
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::create_dir_all(&root);
        Self {
            dvr_sem: Arc::new(Semaphore::new(cfg.playback.max_dvr_sessions)),
            cfg,
            registry,
            recorders,
            metrics,
            cache,
            inputs,
            sessions: RwLock::new(HashMap::new()),
            root,
            bandwidth,
        }
    }

    fn validate_range(
        &self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<(DateTime<Utc>, DateTime<Utc>), PlaybackError> {
        let now = Utc::now();
        let to = to.min(now);
        if from >= to {
            return Err(PlaybackError::Invalid(
                "from must be before to (and in the past)".into(),
            ));
        }
        if (to - from).to_std().unwrap_or_default() > self.cfg.playback.max_range {
            return Err(PlaybackError::Invalid(format!(
                "range exceeds {}s",
                self.cfg.playback.max_range.as_secs()
            )));
        }
        Ok((from, to))
    }

    async fn dvr_spans(
        &self,
        cam: &CameraConfig,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> (Result<Vec<RecSpan>, SourceStatus>, Option<i64>) {
        let Some(rid) = cam.recorder_id else {
            return (
                Err(SourceStatus {
                    status: "not_configured",
                    detail: Some("camera has no recorder".into()),
                    earliest_available_at: None,
                }),
                None,
            );
        };
        let Some(info) = self.registry.recorder(rid) else {
            return (
                Err(SourceStatus {
                    status: "not_configured",
                    detail: Some("recorder unknown".into()),
                    earliest_available_at: None,
                }),
                None,
            );
        };
        let clock = self.recorders.clock(&info);
        let res = self.recorders.search(&info, &[cam.channel], from, to).await;
        let off = Some(clock.clock_offset_ms);
        match res {
            Ok(spans) => (Ok(spans), off),
            Err(e) => (
                Err(SourceStatus {
                    status: if matches!(e, recorder::client::RecError::Unsupported) {
                        "not_configured"
                    } else {
                        "error"
                    },
                    detail: Some(e.to_string()),
                    earliest_available_at: None,
                }),
                off,
            ),
        }
    }

    /// `GET /v1/cameras/{id}/recordings`.
    pub async fn recordings(
        &self,
        rt: &Arc<CameraRuntime>,
        cam: &CameraConfig,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        source: Option<&str>,
    ) -> Result<RecordingsView, PlaybackError> {
        let (from, to) = self.validate_range(from, to).or_else(|e| {
            // searches may span up to 7 days even when playback is limited
            let now = Utc::now();
            let to2 = to.min(now);
            if from < to2 && (to2 - from) <= chrono::Duration::days(7) {
                Ok((from, to2))
            } else {
                Err(e)
            }
        })?;
        let want = parse_source(source)?;
        let mut sources = HashMap::new();
        let mut segments = Vec::new();
        let mut all: Vec<(DateTime<Utc>, DateTime<Utc>)> = Vec::new();
        let oldest = buffer_oldest(rt);
        let mut earliest = oldest;
        if want != Some(SourceKind::Dvr) {
            for (a, b, q) in buffer_runs(rt, from, to) {
                all.push((a, b));
                segments.push(SpanOut {
                    start: rfc3339_ms(a),
                    end: rfc3339_ms(b),
                    quality: q.as_str(),
                    source: SourceKind::Buffer,
                });
            }
            self.metrics
                .ext
                .recordings_queries
                .with_label_values(&["buffer", "ok"])
                .inc();
            sources.insert(
                "buffer",
                SourceStatus {
                    status: "ok",
                    detail: None,
                    earliest_available_at: oldest.map(rfc3339_ms),
                },
            );
        }
        let mut dvr_ok = false;
        let mut clock_offset = None;
        if want != Some(SourceKind::Buffer) {
            let (res, off) = self.dvr_spans(cam, from, to).await;
            clock_offset = off;
            match res {
                Ok(spans) => {
                    dvr_ok = true;
                    let merged = merge_spans(spans.iter().map(|s| (s.start, s.end)), from, to);
                    let dvr_earliest = spans.iter().map(|s| s.start).min();
                    for (a, b) in &merged {
                        all.push((*a, *b));
                        segments.push(SpanOut {
                            start: rfc3339_ms(*a),
                            end: rfc3339_ms(*b),
                            quality: "main",
                            source: SourceKind::Dvr,
                        });
                    }
                    earliest = match (earliest, dvr_earliest) {
                        (Some(a), Some(b)) => Some(a.min(b)),
                        (a, b) => a.or(b),
                    };
                    self.metrics
                        .ext
                        .recordings_queries
                        .with_label_values(&["dvr", "ok"])
                        .inc();
                    sources.insert(
                        "dvr",
                        SourceStatus {
                            status: "ok",
                            detail: None,
                            earliest_available_at: dvr_earliest.map(rfc3339_ms),
                        },
                    );
                }
                Err(st) => {
                    self.metrics
                        .ext
                        .recordings_queries
                        .with_label_values(&["dvr", st.status])
                        .inc();
                    sources.insert("dvr", st);
                }
            }
        }
        if want == Some(SourceKind::Dvr) && !dvr_ok {
            let detail = sources
                .get("dvr")
                .and_then(|s| s.detail.clone())
                .unwrap_or_default();
            return Err(PlaybackError::Unavailable(format!(
                "recorder search unavailable: {detail}"
            )));
        }
        let merged = merge_spans(all, from, to);
        let (gaps, ratio) = gaps_and_coverage(
            &merged,
            from,
            to,
            chrono::Duration::from_std(MIN_GAP).unwrap_or_default(),
        );
        segments.sort_by(|a, b| a.start.cmp(&b.start));
        Ok(RecordingsView {
            camera_id: rt.id,
            tenant_id: rt.tenant_id,
            from: rfc3339_ms(from),
            to: rfc3339_ms(to),
            earliest_available_at: earliest.map(rfc3339_ms),
            segments,
            gaps: classify_gaps(&gaps, earliest, dvr_ok, !dvr_ok),
            coverage_ratio: (ratio * 1000.0).round() / 1000.0,
            sources,
            clock_offset_ms: clock_offset,
        })
    }

    pub fn get(&self, id: Uuid) -> Option<Arc<PlaybackSession>> {
        self.sessions.read().ok()?.get(&id).cloned()
    }

    fn mint(&self, s: &PlaybackSession) -> (String, DateTime<Utc>) {
        let hard_end =
            s.created_at + chrono::Duration::from_std(PLAYBACK_MAX_LIFETIME).unwrap_or_default();
        let exp = (Utc::now()
            + chrono::Duration::from_std(self.cfg.playback.token_ttl).unwrap_or_default())
        .min(hard_end);
        let token = media_token::mint(
            self.cfg.media_token_key.expose(),
            &Claims {
                v: 1,
                k: TokenKind::Playback,
                sid: s.id,
                t: s.tenant_id,
                c: s.camera_id,
                exp: exp.timestamp(),
            },
        );
        (token, exp)
    }

    pub fn view(&self, s: &PlaybackSession) -> PlaybackView {
        let (token, exp) = self.mint(s);
        let base = crate::live::media_base(s.camera_id, &token);
        let hls_url = format!("{base}/vod.m3u8");
        let mp4_url = format!("{base}/playback.mp4");
        PlaybackView {
            playback_id: s.id,
            camera_id: s.camera_id,
            tenant_id: s.tenant_id,
            from: rfc3339_ms(s.from),
            to: rfc3339_ms(s.to),
            format: s.format,
            source: s.source,
            quality: s.quality.as_str(),
            url: if s.format == "mp4" {
                mp4_url.clone()
            } else {
                hls_url.clone()
            },
            hls_url,
            mp4_url,
            token,
            expires_at: rfc3339_ms(exp),
            ttl_seconds: (exp - Utc::now()).num_seconds().max(0) as u64,
            coverage_ratio: (s.coverage * 1000.0).round() / 1000.0,
            gaps: classify_gaps(
                &s.gaps,
                None,
                s.source == SourceKind::Dvr,
                s.source == SourceKind::Buffer,
            ),
            state: if s.is_done() { "complete" } else { "recording" },
        }
    }

    /// Verify a playback media token and resolve its session.
    pub fn authorize(
        &self,
        camera: Uuid,
        token: &str,
    ) -> Result<Arc<PlaybackSession>, media_token::TokenError> {
        let c = media_token::verify_for(
            self.cfg.media_token_key.expose(),
            token,
            camera,
            TokenKind::Playback,
            Utc::now().timestamp(),
        )?;
        let s = self
            .get(c.sid)
            .filter(|s| s.tenant_id == c.t && s.camera_id == c.c)
            .ok_or(media_token::TokenError::Revoked)?;
        s.touch();
        Ok(s)
    }

    /// `POST /v1/cameras/{id}/playback`.
    pub async fn create(
        &self,
        rt: &Arc<CameraRuntime>,
        cam: &CameraConfig,
        req: &CreatePlaybackRequest,
    ) -> Result<PlaybackView, PlaybackError> {
        let (from, to) = self.validate_range(req.from, req.to)?;
        let format: &'static str = match req.format.as_deref().unwrap_or("hls") {
            "hls" => "hls",
            "mp4" => "mp4",
            o => {
                return Err(PlaybackError::Invalid(format!(
                    "format must be hls|mp4, got {o}"
                )));
            }
        };
        let want = parse_source(req.source.as_deref())?;
        let quality = parse_quality(req.quality.as_deref())?;
        if self.sessions.read().map(|s| s.len()).unwrap_or(0) >= self.cfg.live.max_sessions_total {
            return Err(PlaybackError::Unavailable(
                "too many playback sessions".into(),
            ));
        }
        // Buffer selection (prefer requested quality, fall back to the other).
        let pick = |q: StreamQuality| {
            let segs: Vec<_> = rt
                .store(q)
                .lock()
                .map(|s| {
                    s.index
                        .iter()
                        .filter(|m| m.end > from && m.start < to)
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            let merged = merge_spans(
                segs.iter()
                    .map(|m: &crate::segments::SegmentMeta| (m.start, m.end)),
                from,
                to,
            );
            let (gaps, ratio) = gaps_and_coverage(
                &merged,
                from,
                to,
                chrono::Duration::from_std(MIN_GAP).unwrap_or_default(),
            );
            (q, segs, gaps, ratio)
        };
        let other = if quality == StreamQuality::Main {
            StreamQuality::Sub
        } else {
            StreamQuality::Main
        };
        let a = pick(quality);
        let b = pick(other);
        let best = if b.3 > a.3 + 0.05 { b } else { a };
        let dvr_possible = self.cfg.playback.dvr_enabled && cam.recorder_id.is_some();
        let source = match want {
            Some(s) => s,
            None if best.3 >= 0.9 || !dvr_possible => SourceKind::Buffer,
            None => SourceKind::Dvr,
        };
        let id = Uuid::now_v7();
        let dir = self.root.join(id.to_string());
        std::fs::create_dir_all(&dir)
            .map_err(|e| PlaybackError::Unavailable(format!("playback dir: {e}")))?;

        let mut job = None;
        let session = if source == SourceKind::Dvr {
            match self
                .start_dvr(rt, cam, id, &dir, from, to, quality, format)
                .await
            {
                Ok((s, j)) => {
                    job = Some(j);
                    s
                }
                Err(e) if want.is_none() && !best.1.is_empty() => {
                    tracing::info!(camera_id = %rt.id, error = %e, "DVR playback unavailable; using buffer");
                    self.buffer_session(rt, id, &dir, from, to, best, format)?
                }
                Err(e) => {
                    let _ = std::fs::remove_dir_all(&dir);
                    return Err(e);
                }
            }
        } else {
            if best.1.is_empty() {
                let _ = std::fs::remove_dir_all(&dir);
                return Err(PlaybackError::NoRecording);
            }
            self.buffer_session(rt, id, &dir, from, to, best, format)?
        };
        let session = Arc::new(session);
        if let Ok(mut m) = self.sessions.write() {
            m.insert(id, session.clone());
        }
        if let Some(j) = job {
            self.spawn_job(session.clone(), j);
        }
        self.metrics
            .ext
            .playback_created
            .with_label_values(&[session.source.as_str(), format])
            .inc();
        self.update_gauges();
        tracing::info!(playback_id = %id, camera_id = %rt.id, source = session.source.as_str(),
            format, viewer_ref = req.viewer_ref.as_deref().unwrap_or(""), "playback session created");
        Ok(self.view(&session))
    }

    #[allow(clippy::type_complexity, clippy::too_many_arguments)]
    fn buffer_session(
        &self,
        rt: &CameraRuntime,
        id: Uuid,
        dir: &Path,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        best: (
            StreamQuality,
            Vec<crate::segments::SegmentMeta>,
            Vec<(DateTime<Utc>, DateTime<Utc>)>,
            f64,
        ),
        format: &'static str,
    ) -> Result<PlaybackSession, PlaybackError> {
        let (q, metas, gaps, ratio) = best;
        let mut segs = Vec::with_capacity(metas.len());
        for (i, m) in metas.iter().enumerate() {
            let dst = dir.join(format!("{i:05}.ts"));
            if std::fs::hard_link(&m.path, &dst).is_err() && std::fs::copy(&m.path, &dst).is_err() {
                continue; // evicted in the meantime
            }
            let mut src = SegmentSource::from_meta(m);
            src.path = dst;
            segs.push(PbSegment {
                index: i as u64,
                src,
                end: m.end,
            });
        }
        if segs.is_empty() {
            return Err(PlaybackError::NoRecording);
        }
        Ok(self.session(
            rt,
            id,
            dir,
            from,
            to,
            format,
            SourceKind::Buffer,
            q,
            segs,
            true,
            gaps,
            ratio,
        ))
    }

    #[allow(clippy::too_many_arguments)]
    fn session(
        &self,
        rt: &CameraRuntime,
        id: Uuid,
        dir: &Path,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        format: &'static str,
        source: SourceKind,
        quality: StreamQuality,
        segs: Vec<PbSegment>,
        done: bool,
        gaps: Vec<(DateTime<Utc>, DateTime<Utc>)>,
        coverage: f64,
    ) -> PlaybackSession {
        PlaybackSession {
            id,
            tenant_id: rt.tenant_id,
            site_id: rt.site_id,
            camera_id: rt.id,
            from,
            to,
            format,
            source,
            quality,
            dir: dir.to_path_buf(),
            created: Instant::now(),
            created_at: Utc::now(),
            segments: Mutex::new(segs),
            done: AtomicBool::new(done),
            failed: Mutex::new(None),
            gaps,
            coverage,
            last_access: Mutex::new(Instant::now()),
            bytes_served: AtomicU64::new(0),
            cancel: CancellationToken::new(),
            mp4_lock: tokio::sync::Mutex::new(()),
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn start_dvr(
        &self,
        rt: &Arc<CameraRuntime>,
        cam: &CameraConfig,
        id: Uuid,
        dir: &Path,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        quality: StreamQuality,
        format: &'static str,
    ) -> Result<(PlaybackSession, DvrJob), PlaybackError> {
        if !self.cfg.playback.dvr_enabled {
            return Err(PlaybackError::Unavailable("DVR playback disabled".into()));
        }
        let rid = cam
            .recorder_id
            .ok_or_else(|| PlaybackError::Unavailable("camera has no recorder".into()))?;
        let info = self.registry.recorder(rid);
        let clock = info
            .as_ref()
            .map(|i| self.recorders.clock(i))
            .unwrap_or(recorder::DvrClock {
                utc_offset_minutes: self.cfg.recorder.default_utc_offset_minutes,
                clock_offset_ms: 0,
            });
        let input = self
            .inputs
            .playback_input(cam, quality, from, to, &clock, &self.cfg)
            .map_err(PlaybackError::Unavailable)?
            .ok_or_else(|| {
                PlaybackError::Unavailable("no playback URL for this recorder vendor".into())
            })?;
        let input = if self.inputs.dials_network() {
            self.cfg
                .dest_policy
                .guard_input(input)
                .await
                .map_err(PlaybackError::Unavailable)?
        } else {
            input
        };
        let global = self
            .dvr_sem
            .clone()
            .try_acquire_owned()
            .map_err(|_| PlaybackError::Unavailable("DVR playback slots exhausted".into()))?;
        let recorder_permit = self.registry.ctx().sessions.try_acquire(cam).map_err(|_| {
            PlaybackError::Unavailable("recorder session budget exhausted (V03)".into())
        })?;
        let s = self.session(
            rt,
            id,
            dir,
            from,
            to,
            format,
            SourceKind::Dvr,
            quality,
            Vec::new(),
            false,
            Vec::new(),
            0.0,
        );
        let job = DvrJob {
            input,
            dir: dir.to_path_buf(),
            from,
            duration: (to - from).to_std().unwrap_or_default(),
            ffmpeg: self.cfg.ffmpeg_path.clone(),
            ffprobe: self.cfg.ffprobe_path.clone(),
            permits: (global, recorder_permit),
            bandwidth: self
                .bandwidth
                .clone()
                .map(|b| (b, rt.tenant_id, rt.site_id)),
        };
        Ok((s, job))
    }

    /// Run the DVR copy for an inserted session in the background.
    fn spawn_job(&self, s: Arc<PlaybackSession>, job: DvrJob) {
        let metrics = self.metrics.clone();
        tokio::spawn(async move {
            let res = job.run(&s).await;
            if let Err(e) = &res {
                tracing::warn!(playback_id = %s.id, error = %e, "DVR playback copy failed");
                if let Ok(mut f) = s.failed.lock() {
                    *f = Some(e.clone());
                }
            }
            metrics
                .ext
                .media_package_seconds
                .with_label_values(&["dvr_copy"])
                .observe(s.created.elapsed().as_secs_f64());
            s.done.store(true, Ordering::Release);
        });
    }

    pub fn close(&self, camera: Uuid, id: Uuid, reason: &str) -> Result<(), PlaybackError> {
        let s = self
            .sessions
            .write()
            .ok()
            .and_then(|mut m| {
                if m.get(&id).is_some_and(|s| s.camera_id == camera) {
                    m.remove(&id)
                } else {
                    None
                }
            })
            .ok_or(PlaybackError::NotFound)?;
        self.teardown(&s, reason);
        self.update_gauges();
        Ok(())
    }

    fn teardown(&self, s: &PlaybackSession, reason: &str) {
        s.cancel.cancel();
        self.cache.purge_owner(s.id);
        let _ = std::fs::remove_dir_all(&s.dir);
        self.metrics
            .ext
            .live_sessions_closed
            .with_label_values(&["playback", reason])
            .inc();
        tracing::info!(playback_id = %s.id, camera_id = %s.camera_id, reason,
            bytes = s.bytes_served.load(Ordering::Relaxed), "playback session closed");
    }

    fn update_gauges(&self) {
        let mut by: HashMap<SourceKind, i64> = HashMap::new();
        if let Ok(m) = self.sessions.read() {
            for s in m.values() {
                *by.entry(s.source).or_default() += 1;
            }
        }
        for k in [SourceKind::Buffer, SourceKind::Dvr] {
            self.metrics
                .ext
                .playback_sessions
                .with_label_values(&[k.as_str()])
                .set(by.get(&k).copied().unwrap_or(0));
        }
    }

    pub fn reap(&self) -> usize {
        let mut gone = Vec::new();
        if let Ok(mut m) = self.sessions.write() {
            m.retain(|_, s| {
                let reason = if s.created.elapsed() > PLAYBACK_MAX_LIFETIME {
                    Some("expired")
                } else if s.idle_for() > PLAYBACK_IDLE {
                    Some("idle")
                } else {
                    None
                };
                match reason {
                    Some(r) => {
                        gone.push((s.clone(), r));
                        false
                    }
                    None => true,
                }
            });
        }
        for (s, r) in &gone {
            self.teardown(s, r);
        }
        if !gone.is_empty() {
            self.update_gauges();
        }
        gone.len()
    }

    pub async fn run_reaper(self: Arc<Self>, cancel: CancellationToken) {
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        loop {
            tokio::select! {
                () = cancel.cancelled() => {
                    let all: Vec<_> = self.sessions.write().map(|mut m| m.drain().map(|(_, s)| s).collect()).unwrap_or_default();
                    for s in all { self.teardown(&s, "shutdown"); }
                    return;
                }
                _ = tick.tick() => { self.reap(); }
            }
        }
    }

    /// VOD/EVENT media playlist for a session.
    pub fn playlist(&self, s: &PlaybackSession) -> String {
        let segs = s.segments();
        let pl: Vec<PlaylistSeg> = segs
            .iter()
            .map(|p| PlaylistSeg {
                seq: p.index,
                start: p.src.start,
                end: p.end,
                sig: p.src.sig.clone(),
            })
            .collect();
        let kind = if s.source == SourceKind::Dvr {
            PlaylistKind::Event { done: s.is_done() }
        } else {
            PlaylistKind::Vod
        };
        hls::media_playlist(
            &pl,
            &kind,
            0,
            |i, seg| hls::is_discontinuity(&pl[i - 1], seg),
            |seg| format!("pb/{}.m4s", seg.seq),
            |sig| format!("pb/init-{sig}.mp4"),
        )
    }

    /// Packaged fMP4 fragment `index` of a session.
    pub async fn fragment(
        &self,
        s: &PlaybackSession,
        index: u64,
    ) -> Result<(hls::Fragment, bool), PlaybackError> {
        let seg = s
            .segments()
            .into_iter()
            .find(|p| p.index == index)
            .ok_or(PlaybackError::NotFound)?;
        self.cache
            .get_or_package(&self.cfg.ffmpeg_path, (s.id, "pb", index), &seg.src)
            .await
            .map_err(|e| PlaybackError::Unavailable(e.to_string()))
    }

    /// Init section for `sig` (packages the first matching segment if needed).
    pub async fn init(
        &self,
        s: &PlaybackSession,
        sig: &str,
    ) -> Result<bytes::Bytes, PlaybackError> {
        if let Some(b) = self.cache.init(s.id, "pb", sig) {
            return Ok(b);
        }
        let first = s
            .segments()
            .into_iter()
            .find(|p| p.src.sig == sig)
            .ok_or(PlaybackError::NotFound)?;
        Ok(self.fragment(s, first.index).await?.0.init)
    }

    /// Whole range as one MP4 (built once, then served from disk).
    pub async fn mp4(&self, s: &PlaybackSession) -> Result<PathBuf, PlaybackError> {
        if !s.is_done() {
            return Err(PlaybackError::Unavailable(
                "recording still being copied from the DVR".into(),
            ));
        }
        let out = s.dir.join("playback.mp4");
        let _g = s.mp4_lock.lock().await;
        if tokio::fs::metadata(&out).await.is_ok() {
            return Ok(out);
        }
        let segs = s.segments();
        if segs.is_empty() {
            return Err(PlaybackError::NoRecording);
        }
        let list = s.dir.join("list.ffconcat");
        let mut body = String::from("ffconcat version 1.0\n");
        for p in &segs {
            let name = p.src.path.to_string_lossy();
            body.push_str(&format!("file '{}'\n", ffconcat_quote(&name)));
        }
        tokio::fs::write(&list, body)
            .await
            .map_err(|e| PlaybackError::Unavailable(e.to_string()))?;
        let total = segs
            .last()
            .map(|l| (l.end - segs[0].src.start).to_std().unwrap_or_default())
            .unwrap_or_default();
        let started = Instant::now();
        run_tool(
            &self.cfg.ffmpeg_path,
            &remux_args(
                &list,
                &out,
                Duration::ZERO,
                total + Duration::from_secs(2),
                segs[0].src.hevc,
            ),
            Duration::from_secs(120),
            64 * 1024,
        )
        .await
        .map_err(|e| PlaybackError::Unavailable(e.to_string()))?;
        self.metrics
            .ext
            .media_package_seconds
            .with_label_values(&["mp4"])
            .observe(started.elapsed().as_secs_f64());
        Ok(out)
    }
}

/// DVR copy job parked between session creation and insertion.
struct DvrJob {
    input: InputSource,
    dir: PathBuf,
    from: DateTime<Utc>,
    duration: Duration,
    ffmpeg: PathBuf,
    ffprobe: PathBuf,
    #[allow(dead_code)]
    permits: (OwnedSemaphorePermit, Option<OwnedSemaphorePermit>),
    bandwidth: Option<(Arc<crate::bandwidth::BandwidthManager>, Uuid, Uuid)>,
}

/// ffmpeg arguments for copying a DVR playback stream into TS segments.
pub fn dvr_copy_args(input: &InputSource, dir: &Path, duration: Duration) -> Vec<OsString> {
    let mut a: Vec<OsString> = Vec::new();
    let mut p = |s: &str| a.push(OsString::from(s));
    for s in ["-hide_banner", "-nostdin", "-loglevel", "error", "-y"] {
        p(s);
    }
    match input {
        InputSource::Rtsp {
            transport, timeout, ..
        } => {
            p("-rtsp_transport");
            p(match transport {
                crate::camera::RtspTransport::Tcp => "tcp",
                crate::camera::RtspTransport::Udp => "udp",
            });
            p("-timeout");
            p(&timeout.as_micros().to_string());
            p("-fflags");
            p("+genpts+discardcorrupt");
        }
        InputSource::File { realtime, .. } => {
            if *realtime {
                p("-re");
            }
        }
    }
    p("-i");
    a.push(OsString::from(input.url().expose()));
    let mut p = |s: &str| a.push(OsString::from(s));
    p("-t");
    p(&format!("{:.3}", duration.as_secs_f64().max(1.0)));
    for s in [
        "-map",
        "0:v:0",
        "-c",
        "copy",
        "-an",
        "-f",
        "segment",
        "-segment_time",
    ] {
        p(s);
    }
    p(&DVR_SEGMENT_SECS.to_string());
    for s in [
        "-segment_format",
        "mpegts",
        "-segment_list_type",
        "csv",
        "-segment_list",
    ] {
        p(s);
    }
    a.push(dir.join("list.csv").into_os_string());
    a.push(OsString::from("-reset_timestamps"));
    a.push(OsString::from("1"));
    a.push(dir.join("dvr_%05d.ts").into_os_string());
    a
}

/// Parse ffmpeg's segment CSV (`name,start,end`).
pub fn parse_segment_csv(body: &str) -> Vec<(String, f64, f64)> {
    body.lines()
        .filter_map(|l| {
            let mut it = l.rsplitn(3, ',');
            let end: f64 = it.next()?.trim().parse().ok()?;
            let start: f64 = it.next()?.trim().parse().ok()?;
            let name = it.next()?.trim().trim_matches('"').to_owned();
            (end > start && !name.contains('/')).then_some((name, start, end))
        })
        .collect()
}

async fn probe_media(ffprobe: &Path, file: &Path) -> MediaInfo {
    let args: Vec<OsString> = [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height",
        "-of",
        "csv=p=0",
    ]
    .iter()
    .map(OsString::from)
    .chain(std::iter::once(file.as_os_str().to_owned()))
    .collect();
    match run_tool(ffprobe, &args, Duration::from_secs(10), 4096).await {
        Ok(out) => {
            let s = String::from_utf8_lossy(&out);
            let mut it = s.trim().split(',');
            let codec = it.next().unwrap_or("").to_owned();
            let width = it.next().and_then(|v| v.parse().ok()).unwrap_or(0);
            let height = it.next().and_then(|v| v.parse().ok()).unwrap_or(0);
            MediaInfo {
                codec,
                width,
                height,
            }
        }
        Err(_) => MediaInfo::unknown(),
    }
}

impl DvrJob {
    async fn run(self, s: &PlaybackSession) -> Result<(), String> {
        let args = dvr_copy_args(&self.input, &self.dir, self.duration);
        let mut child = tokio::process::Command::new(&self.ffmpeg)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("spawn ffmpeg: {e}"))?;
        let deadline = tokio::time::Instant::now() + self.duration * 2 + Duration::from_secs(60);
        let mut info: Option<MediaInfo> = None;
        let mut base: Option<f64> = None;
        let mut seen = 0usize;
        let csv = self.dir.join("list.csv");
        let mut tick = tokio::time::interval(Duration::from_millis(500));
        let status = loop {
            tokio::select! {
                () = s.cancel.cancelled() => {
                    let _ = child.start_kill();
                    return Ok(());
                }
                () = tokio::time::sleep_until(deadline) => {
                    let _ = child.start_kill();
                    break None;
                }
                st = child.wait() => break st.ok(),
                _ = tick.tick() => {
                    self.collect(s, &csv, &mut seen, &mut base, &mut info).await;
                }
            }
        };
        self.collect(s, &csv, &mut seen, &mut base, &mut info).await;
        let ok = status.is_some_and(|s| s.success());
        if !ok && seen == 0 {
            let mut tail = String::new();
            if let Some(mut e) = child.stderr.take() {
                use tokio::io::AsyncReadExt;
                let mut buf = Vec::new();
                let _ = (&mut e).take(8192).read_to_end(&mut buf).await;
                tail = self.input.url().scrub(String::from_utf8_lossy(&buf).trim());
            }
            return Err(format!("DVR playback produced no video: {tail}"));
        }
        Ok(())
    }

    async fn collect(
        &self,
        s: &PlaybackSession,
        csv: &Path,
        seen: &mut usize,
        base: &mut Option<f64>,
        info: &mut Option<MediaInfo>,
    ) {
        let Ok(body) = tokio::fs::read_to_string(csv).await else {
            return;
        };
        let rows = parse_segment_csv(&body);
        for (name, start, end) in rows.into_iter().skip(*seen) {
            *seen += 1;
            let path = self.dir.join(&name);
            let size = tokio::fs::metadata(&path)
                .await
                .map(|m| m.len())
                .unwrap_or(0);
            if size == 0 {
                continue;
            }
            if let Some((b, t, site)) = &self.bandwidth {
                b.add_bytes(*t, *site, size);
            }
            if info.is_none() {
                *info = Some(probe_media(&self.ffprobe, &path).await);
            }
            let b0 = *base.get_or_insert(start);
            let to_ms = |x: f64| chrono::Duration::milliseconds(((x - b0) * 1000.0) as i64);
            let m = info.clone().unwrap_or_else(MediaInfo::unknown);
            let sig = {
                let s = hls::media_sig(&m);
                if hls::valid_sig(&s) {
                    s
                } else {
                    "dvr".to_owned()
                }
            };
            let seg = PbSegment {
                index: (*seen - 1) as u64,
                src: SegmentSource {
                    path,
                    start: self.from + to_ms(start),
                    sig,
                    hevc: hls::is_hevc(&m.codec),
                },
                end: self.from + to_ms(end),
            };
            if let Ok(mut v) = s.segments.lock() {
                v.push(seg);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segment_csv_parsing() {
        let rows = parse_segment_csv(
            "dvr_00000.ts,0.000000,2.000000\ndvr_00001.ts,2.000000,4.080000\nbad\n../x.ts,0,1\n",
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].0, "dvr_00001.ts");
        assert!((rows[1].2 - 4.08).abs() < 1e-9);
    }

    #[test]
    fn dvr_args_copy_without_reencode() {
        let input = InputSource::File {
            url: crate::secret::SecretUrl::public("/x/in.ts"),
            realtime: false,
            looped: false,
        };
        let a: Vec<String> = dvr_copy_args(&input, Path::new("/pb"), Duration::from_secs(60))
            .iter()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        let j = a.join(" ");
        assert!(j.contains("-c copy"));
        assert!(j.contains("-t 60.000"));
        assert!(j.contains("-f segment -segment_time 2"));
        assert!(j.ends_with("/pb/dvr_%05d.ts"));
    }

    #[test]
    fn source_and_quality_parsing() {
        assert_eq!(parse_source(None).ok(), Some(None));
        assert_eq!(parse_source(Some("dvr")).ok(), Some(Some(SourceKind::Dvr)));
        assert!(parse_source(Some("nas")).is_err());
        assert_eq!(parse_quality(Some("low")).ok(), Some(StreamQuality::Sub));
        assert!(parse_quality(Some("8k")).is_err());
    }

    #[test]
    fn gap_reasons() {
        let t = |s: i64| hls::ts(s * 1000);
        let g = vec![(t(0), t(10)), (t(20), t(30))];
        let v = classify_gaps(&g, Some(t(15)), true, false);
        assert_eq!(v[0].reason, "retention");
        assert_eq!(v[1].reason, "no_recording");
        let v = classify_gaps(&g, None, false, true);
        assert_eq!(v[0].reason, "offline");
    }
}
