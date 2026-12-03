//! Live video sessions for browsers and mobile (HLS fMP4, MJPEG fallback,
//! snapshot fallback) with signed short-lived URLs.
//!
//! A session never opens an upstream connection: HLS is packaged from the
//! segment ring buffer, MJPEG and snapshots come from the shared frame hub
//! (V03, one DVR session per stream). Sessions are per shard, in memory,
//! revocable (`DELETE`), idle-reaped and bounded per camera, per tenant and in
//! total.

use crate::camera::StreamQuality;
use crate::config::Config;
use crate::emergency::EmergencyState;
use crate::hls::{DiscTracker, FragmentCache};
use crate::media_token::{self, Claims, TokenKind};
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::runtime::{CameraRuntime, rfc3339_ms};
use crate::state::CameraState;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

/// A live frame older than this means the stream is down (snapshot fallback).
pub const LIVE_FRAME_FRESH: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Hash)]
#[serde(rename_all = "snake_case")]
pub enum LiveMode {
    Hls,
    Mjpeg,
    Snapshot,
}

impl LiveMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hls => "hls",
            Self::Mjpeg => "mjpeg",
            Self::Snapshot => "snapshot",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FallbackReason {
    BrowserUnsupported,
    Bandwidth,
    CameraOffline,
    MaxViewers,
}

/// `POST /v1/cameras/{id}/live-sessions` body.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateLiveRequest {
    /// `auto` (default) | `hls` | `mjpeg` | `snapshot` | `webrtc` (served as HLS).
    #[serde(default)]
    pub mode: Option<String>,
    /// `auto` (default) | `main` | `sub`.
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub max_seconds: Option<u64>,
    /// Measured/estimated client downlink; main is offered only if it fits.
    #[serde(default)]
    pub client_bandwidth_kbps: Option<u32>,
    /// Opaque viewer reference for audit (user id, share-link id).
    #[serde(default)]
    pub viewer_ref: Option<String>,
    /// `live_view` (default) | `share_link` | `operator` | `panic`.
    #[serde(default)]
    pub purpose: Option<String>,
}

/// What the camera can serve right now.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StreamFacts {
    /// State online/degraded and a fresh decoded frame.
    pub frames_fresh: bool,
    /// Recent sub-stream segments exist (HLS possible).
    pub sub_segments_fresh: bool,
    /// Main stream currently recorded with recent segments.
    pub main_available: bool,
    pub main_kbps: u32,
    pub budget_level: u8,
    /// Panic/lockdown active: budget floor is ignored for live view.
    pub emergency: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ModeDecision {
    pub mode: LiveMode,
    pub quality: StreamQuality,
    /// Offer the sub variant in the master playlist.
    pub include_sub: bool,
    /// Offer the main variant in the master playlist.
    pub include_main: bool,
    pub reason: Option<FallbackReason>,
}

/// Pure mode/quality selection (unit-tested).
pub fn decide(
    mode: &str,
    quality: &str,
    client_kbps: Option<u32>,
    f: StreamFacts,
    viewer_limit_hit: bool,
) -> ModeDecision {
    let snapshot = |reason| ModeDecision {
        mode: LiveMode::Snapshot,
        quality: StreamQuality::Sub,
        include_sub: false,
        include_main: false,
        reason,
    };
    if viewer_limit_hit {
        return snapshot(Some(FallbackReason::MaxViewers));
    }
    if !f.frames_fresh && !f.sub_segments_fresh {
        return snapshot(Some(FallbackReason::CameraOffline));
    }
    let budget_blocks = f.budget_level >= 3 && !f.emergency;
    if budget_blocks {
        return snapshot(Some(FallbackReason::Bandwidth));
    }
    if mode == "snapshot" {
        return snapshot(None);
    }
    let main_fits = client_kbps.is_none_or(|k| f64::from(k) >= f64::from(f.main_kbps) * 1.2);
    let main_allowed = f.main_available && (f.budget_level == 0 || f.emergency);
    let include_main = main_allowed && quality != "sub" && main_fits;
    let mut reason = None;
    if quality == "main" && !include_main {
        reason = Some(FallbackReason::Bandwidth);
    }
    let served = if include_main && quality == "main" {
        StreamQuality::Main
    } else {
        StreamQuality::Sub
    };
    let want_mjpeg = mode == "mjpeg" || !f.sub_segments_fresh;
    if want_mjpeg {
        return ModeDecision {
            mode: if f.frames_fresh {
                LiveMode::Mjpeg
            } else {
                LiveMode::Snapshot
            },
            quality: StreamQuality::Sub,
            include_sub: false,
            include_main: false,
            reason: if f.frames_fresh {
                reason
            } else {
                Some(FallbackReason::CameraOffline)
            },
        };
    }
    ModeDecision {
        mode: LiveMode::Hls,
        quality: served,
        include_sub: !(quality == "main" && include_main),
        include_main,
        reason,
    }
}

pub struct LiveSession {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub camera_id: Uuid,
    pub mode: LiveMode,
    pub quality: StreamQuality,
    pub include_sub: bool,
    pub include_main: bool,
    pub started_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub viewer_ref: Option<String>,
    pub purpose: String,
    pub reason: Option<FallbackReason>,
    last_access: Mutex<Instant>,
    pub bytes_served: AtomicU64,
    pub requests: AtomicU64,
}

impl LiveSession {
    pub fn touch(&self) {
        if let Ok(mut t) = self.last_access.lock() {
            *t = Instant::now();
        }
    }
    pub fn idle_for(&self) -> Duration {
        self.last_access
            .lock()
            .map(|t| t.elapsed())
            .unwrap_or_default()
    }
    pub fn counts_as_viewer(&self) -> bool {
        self.mode != LiveMode::Snapshot
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Fallback {
    pub snapshot_url: Option<String>,
    pub refresh_seconds: u32,
    pub reason: Option<FallbackReason>,
}

/// Response of create / renew.
#[derive(Debug, Clone, Serialize)]
pub struct LiveSessionView {
    pub session_id: Uuid,
    pub camera_id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub mode: LiveMode,
    pub quality: StreamQuality,
    /// Primary URL for `mode` (relative to this shard; the gateway proxies it).
    pub url: String,
    pub hls_url: Option<String>,
    pub mjpeg_url: Option<String>,
    pub snapshot_url: String,
    pub token: String,
    /// Token expiry (renew before it).
    pub expires_at: String,
    pub ttl_seconds: u64,
    /// Hard end of the session.
    pub session_expires_at: String,
    pub max_seconds: u64,
    pub started_at: String,
    /// Live viewers of this camera on this shard, including this one.
    pub viewers: usize,
    pub stream_state: CameraState,
    pub latency_hint_seconds: u32,
    pub fallback: Fallback,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LiveError {
    #[error("camera not found")]
    CameraNotFound,
    #[error("session not found")]
    SessionNotFound,
    #[error("too many live sessions on this shard")]
    TooManySessions,
    #[error("{0}")]
    Invalid(String),
}

pub struct LiveManager {
    cfg: Arc<Config>,
    registry: Arc<Registry>,
    metrics: Arc<Metrics>,
    emergency: Arc<EmergencyState>,
    sessions: RwLock<HashMap<Uuid, Arc<LiveSession>>>,
    timelines: Mutex<HashMap<(Uuid, StreamQuality), DiscTracker>>,
    pub cache: Arc<FragmentCache>,
}

pub fn media_base(camera: Uuid, token: &str) -> String {
    format!("/v1/media/{camera}/{token}")
}

impl LiveManager {
    pub fn new(
        cfg: Arc<Config>,
        registry: Arc<Registry>,
        metrics: Arc<Metrics>,
        emergency: Arc<EmergencyState>,
        cache: Arc<FragmentCache>,
    ) -> Self {
        Self {
            cfg,
            registry,
            metrics,
            emergency,
            sessions: RwLock::new(HashMap::new()),
            timelines: Mutex::new(HashMap::new()),
            cache,
        }
    }

    pub fn facts(&self, rt: &CameraRuntime) -> StreamFacts {
        let status = rt.status();
        let now = Utc::now();
        let up = matches!(status.state, CameraState::Online | CameraState::Degraded);
        let frames_fresh = up
            && rt.frames.latest().is_some_and(|f| {
                (now - f.received_at).to_std().unwrap_or_default() <= LIVE_FRAME_FRESH
            });
        let seg_window = Duration::from_secs(u64::from(self.cfg.segment_seconds) * 3 + 6);
        let fresh = |q: StreamQuality| {
            rt.store(q).lock().ok().and_then(|s| {
                s.index
                    .newest()
                    .map(|n| (now - n.end).to_std().unwrap_or_default() <= seg_window)
            })
        };
        let main_kbps = rt
            .store(StreamQuality::Main)
            .lock()
            .map(|s| s.bitrate_kbps())
            .unwrap_or(0);
        StreamFacts {
            frames_fresh,
            sub_segments_fresh: up && fresh(StreamQuality::Sub).unwrap_or(false),
            main_available: up && rt.main_active() && fresh(StreamQuality::Main).unwrap_or(false),
            main_kbps,
            budget_level: rt.budget_level(),
            emergency: self
                .emergency
                .is_critical(rt.tenant_id, rt.site_id, rt.id, now),
        }
    }

    fn counts(&self, camera: Uuid, tenant: Uuid) -> (usize, usize, usize) {
        let s = self.sessions.read().map(|s| {
            let mut cam = 0;
            let mut ten = 0;
            for x in s.values().filter(|x| x.counts_as_viewer()) {
                if x.camera_id == camera {
                    cam += 1;
                }
                if x.tenant_id == tenant {
                    ten += 1;
                }
            }
            (cam, ten, s.len())
        });
        s.unwrap_or((0, 0, 0))
    }

    pub fn viewers(&self, camera: Uuid) -> usize {
        self.sessions
            .read()
            .map(|s| {
                s.values()
                    .filter(|x| x.camera_id == camera && x.counts_as_viewer())
                    .count()
            })
            .unwrap_or(0)
    }

    pub fn get(&self, id: Uuid) -> Option<Arc<LiveSession>> {
        self.sessions.read().ok()?.get(&id).cloned()
    }

    pub fn list(&self, camera: Option<Uuid>) -> Vec<Arc<LiveSession>> {
        self.sessions
            .read()
            .map(|s| {
                s.values()
                    .filter(|x| camera.is_none_or(|c| x.camera_id == c))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    fn update_gauges(&self) {
        let mut by: HashMap<LiveMode, i64> = HashMap::new();
        let mut per_cam: HashMap<Uuid, usize> = HashMap::new();
        if let Ok(s) = self.sessions.read() {
            for x in s.values() {
                *by.entry(x.mode).or_default() += 1;
                if x.counts_as_viewer() {
                    *per_cam.entry(x.camera_id).or_default() += 1;
                }
            }
        }
        for m in [LiveMode::Hls, LiveMode::Mjpeg, LiveMode::Snapshot] {
            self.metrics
                .ext
                .live_sessions
                .with_label_values(&[m.as_str()])
                .set(by.get(&m).copied().unwrap_or(0));
        }
        for h in self.registry.all() {
            h.runtime.live_viewers.store(
                per_cam.get(&h.runtime.id).copied().unwrap_or(0),
                Ordering::Relaxed,
            );
        }
    }

    fn mint(&self, s: &LiveSession) -> (String, DateTime<Utc>) {
        let exp = (Utc::now()
            + chrono::Duration::from_std(self.cfg.live.token_ttl).unwrap_or_default())
        .min(s.expires_at);
        let token = media_token::mint(
            self.cfg.media_token_key.expose(),
            &Claims {
                v: 1,
                k: TokenKind::Live,
                sid: s.id,
                t: s.tenant_id,
                c: s.camera_id,
                exp: exp.timestamp(),
            },
        );
        (token, exp)
    }

    pub fn view(&self, s: &LiveSession, rt: &CameraRuntime) -> LiveSessionView {
        let (token, exp) = self.mint(s);
        let base = media_base(s.camera_id, &token);
        let hls = (s.mode == LiveMode::Hls).then(|| format!("{base}/index.m3u8"));
        let mjpeg = (s.mode != LiveMode::Snapshot).then(|| format!("{base}/mjpeg?fps=5"));
        let snapshot = format!("{base}/snapshot.jpg");
        let url = match s.mode {
            LiveMode::Hls => hls.clone().unwrap_or_default(),
            LiveMode::Mjpeg => mjpeg.clone().unwrap_or_default(),
            LiveMode::Snapshot => snapshot.clone(),
        };
        let facts = self.facts(rt);
        let reason = if s.mode == LiveMode::Snapshot && !facts.frames_fresh {
            Some(FallbackReason::CameraOffline)
        } else {
            s.reason
        };
        let ttl = (exp - Utc::now()).num_seconds().max(0) as u64;
        LiveSessionView {
            session_id: s.id,
            camera_id: s.camera_id,
            tenant_id: s.tenant_id,
            site_id: s.site_id,
            mode: s.mode,
            quality: s.quality,
            url,
            hls_url: hls,
            mjpeg_url: mjpeg,
            snapshot_url: snapshot.clone(),
            token,
            expires_at: rfc3339_ms(exp),
            ttl_seconds: ttl,
            session_expires_at: rfc3339_ms(s.expires_at),
            max_seconds: (s.expires_at - s.started_at).num_seconds().max(0) as u64,
            started_at: rfc3339_ms(s.started_at),
            viewers: self.viewers(s.camera_id),
            stream_state: rt.status().state,
            latency_hint_seconds: self.cfg.segment_seconds * 3,
            fallback: Fallback {
                snapshot_url: Some(snapshot),
                refresh_seconds: if s.mode == LiveMode::Snapshot { 5 } else { 2 },
                reason,
            },
        }
    }

    /// Create a session (tenant scope already enforced by the caller).
    pub fn create(
        &self,
        rt: &Arc<CameraRuntime>,
        req: &CreateLiveRequest,
    ) -> Result<LiveSessionView, LiveError> {
        let mode = req.mode.as_deref().unwrap_or("auto");
        let mode = match mode {
            "auto" | "hls" | "mjpeg" | "snapshot" => mode,
            // WebRTC is not offered by this shard; LL-HLS is the low-latency path.
            "webrtc" => "hls",
            other => return Err(LiveError::Invalid(format!("unsupported mode '{other}'"))),
        };
        let quality = req.quality.as_deref().unwrap_or("auto");
        if !matches!(quality, "auto" | "main" | "sub") {
            return Err(LiveError::Invalid(format!("invalid quality '{quality}'")));
        }
        let max_seconds = req
            .max_seconds
            .unwrap_or(self.cfg.live.default_seconds)
            .clamp(30, self.cfg.live.max_seconds);
        if let Some(v) = &req.viewer_ref
            && (v.len() > 200 || v.chars().any(char::is_control))
        {
            return Err(LiveError::Invalid("viewer_ref too long".into()));
        }
        let purpose = req.purpose.clone().unwrap_or_else(|| "live_view".into());
        if !matches!(
            purpose.as_str(),
            "live_view" | "share_link" | "operator" | "panic"
        ) {
            return Err(LiveError::Invalid(format!("invalid purpose '{purpose}'")));
        }
        let (cam_n, ten_n, total) = self.counts(rt.id, rt.tenant_id);
        if total >= self.cfg.live.max_sessions_total {
            self.metrics
                .ext
                .live_sessions_rejected
                .with_label_values(&["max_sessions_total"])
                .inc();
            return Err(LiveError::TooManySessions);
        }
        let limit_hit = cam_n >= self.cfg.live.max_viewers_per_camera
            || ten_n >= self.cfg.live.max_viewers_per_tenant;
        let d = decide(
            mode,
            quality,
            req.client_bandwidth_kbps,
            self.facts(rt),
            limit_hit,
        );
        if let Some(r) = d.reason {
            let label = match r {
                FallbackReason::MaxViewers => "max_viewers",
                FallbackReason::CameraOffline => "camera_offline",
                FallbackReason::Bandwidth => "bandwidth",
                FallbackReason::BrowserUnsupported => "browser_unsupported",
            };
            self.metrics
                .ext
                .live_sessions_rejected
                .with_label_values(&[label])
                .inc();
        }
        let now = Utc::now();
        let s = Arc::new(LiveSession {
            id: Uuid::new_v4(),
            tenant_id: rt.tenant_id,
            site_id: rt.site_id,
            camera_id: rt.id,
            mode: d.mode,
            quality: d.quality,
            include_sub: d.include_sub,
            include_main: d.include_main,
            started_at: now,
            expires_at: now + chrono::Duration::seconds(max_seconds as i64),
            viewer_ref: req.viewer_ref.clone(),
            purpose,
            reason: d.reason,
            last_access: Mutex::new(Instant::now()),
            bytes_served: AtomicU64::new(0),
            requests: AtomicU64::new(0),
        });
        if let Ok(mut m) = self.sessions.write() {
            m.insert(s.id, s.clone());
        }
        self.metrics
            .ext
            .live_sessions_created
            .with_label_values(&[d.mode.as_str(), d.quality.as_str()])
            .inc();
        self.update_gauges();
        tracing::info!(
            session_id = %s.id, camera_id = %rt.id, tenant_id = %rt.tenant_id,
            mode = d.mode.as_str(), quality = d.quality.as_str(), purpose = %s.purpose,
            "live session opened"
        );
        Ok(self.view(&s, rt))
    }

    /// New token for an open session (also counts as activity).
    pub fn renew(&self, camera: Uuid, id: Uuid) -> Result<LiveSessionView, LiveError> {
        let s = self
            .get(id)
            .filter(|s| s.camera_id == camera)
            .ok_or(LiveError::SessionNotFound)?;
        let h = self.registry.get(camera).ok_or(LiveError::CameraNotFound)?;
        s.touch();
        Ok(self.view(&s, &h.runtime))
    }

    pub fn close(
        &self,
        camera: Uuid,
        id: Uuid,
        reason: &str,
    ) -> Result<Arc<LiveSession>, LiveError> {
        let removed = self.sessions.write().ok().and_then(|mut m| {
            if m.get(&id).is_some_and(|s| s.camera_id == camera) {
                m.remove(&id)
            } else {
                None
            }
        });
        let s = removed.ok_or(LiveError::SessionNotFound)?;
        self.metrics
            .ext
            .live_sessions_closed
            .with_label_values(&["live", reason])
            .inc();
        tracing::info!(
            session_id = %s.id, camera_id = %s.camera_id, tenant_id = %s.tenant_id, reason,
            bytes = s.bytes_served.load(Ordering::Relaxed), "live session closed"
        );
        self.update_gauges();
        Ok(s)
    }

    /// Resolve a media request: verified token + live session.
    pub fn authorize(
        &self,
        camera: Uuid,
        token: &str,
    ) -> Result<Arc<LiveSession>, crate::media_token::TokenError> {
        let c = media_token::verify_for(
            self.cfg.media_token_key.expose(),
            token,
            camera,
            TokenKind::Live,
            Utc::now().timestamp(),
        )?;
        let s = self
            .get(c.sid)
            .filter(|s| s.tenant_id == c.t && s.camera_id == c.c && s.expires_at > Utc::now())
            .ok_or(crate::media_token::TokenError::Revoked)?;
        s.touch();
        s.requests.fetch_add(1, Ordering::Relaxed);
        Ok(s)
    }

    pub fn timeline_mut<R>(
        &self,
        camera: Uuid,
        q: StreamQuality,
        f: impl FnOnce(&mut DiscTracker) -> R,
    ) -> Option<R> {
        let mut m = self.timelines.lock().ok()?;
        Some(f(m.entry((camera, q)).or_default()))
    }

    /// Remove idle / expired sessions and sessions of removed cameras.
    pub fn reap(&self) -> usize {
        let now = Utc::now();
        let idle = self.cfg.live.idle_timeout;
        let mut gone: Vec<(Arc<LiveSession>, &'static str)> = Vec::new();
        if let Ok(mut m) = self.sessions.write() {
            m.retain(|_, s| {
                let reason = if s.expires_at <= now {
                    Some("expired")
                } else if s.idle_for() > idle {
                    Some("idle")
                } else if self.registry.get(s.camera_id).is_none() {
                    Some("camera_removed")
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
            self.metrics
                .ext
                .live_sessions_closed
                .with_label_values(&["live", r])
                .inc();
            tracing::info!(session_id = %s.id, camera_id = %s.camera_id, reason = r, "live session closed");
        }
        // drop packaging state of cameras nobody watches any more
        let watched: std::collections::HashSet<Uuid> = self
            .sessions
            .read()
            .map(|m| m.values().map(|s| s.camera_id).collect())
            .unwrap_or_default();
        for (s, _) in &gone {
            if !watched.contains(&s.camera_id) {
                self.cache.purge_owner(s.camera_id);
                if let Ok(mut t) = self.timelines.lock() {
                    t.retain(|k, _| k.0 != s.camera_id);
                }
            }
        }
        self.metrics
            .ext
            .media_cache_bytes
            .set(self.cache.bytes() as i64);
        self.update_gauges();
        gone.len()
    }

    pub async fn run_reaper(self: Arc<Self>, cancel: CancellationToken) {
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tokio::select! {
                () = cancel.cancelled() => return,
                _ = tick.tick() => { self.reap(); }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> StreamFacts {
        StreamFacts {
            frames_fresh: true,
            sub_segments_fresh: true,
            main_available: true,
            main_kbps: 2000,
            budget_level: 0,
            emergency: false,
        }
    }

    #[test]
    fn hls_auto_offers_both_variants_when_bandwidth_allows() {
        let d = decide("auto", "auto", None, facts(), false);
        assert_eq!(d.mode, LiveMode::Hls);
        assert!(d.include_sub && d.include_main);
        assert_eq!(d.quality, StreamQuality::Sub);
        assert_eq!(d.reason, None);
        let d = decide("auto", "main", Some(5000), facts(), false);
        assert_eq!(d.quality, StreamQuality::Main);
        assert!(d.include_main && !d.include_sub);
    }

    #[test]
    fn bandwidth_aware_quality() {
        // client too slow for main: sub only, with a bandwidth reason when main was asked
        let d = decide("hls", "main", Some(1000), facts(), false);
        assert_eq!((d.mode, d.quality), (LiveMode::Hls, StreamQuality::Sub));
        assert!(!d.include_main);
        assert_eq!(d.reason, Some(FallbackReason::Bandwidth));
        // budget saver mode (level 1) drops main unless emergency
        let mut f = facts();
        f.budget_level = 1;
        assert!(!decide("auto", "auto", None, f, false).include_main);
        f.emergency = true;
        assert!(decide("auto", "auto", None, f, false).include_main);
    }

    #[test]
    fn fallbacks() {
        assert_eq!(
            decide("hls", "auto", None, facts(), true).reason,
            Some(FallbackReason::MaxViewers)
        );
        let mut f = facts();
        f.frames_fresh = false;
        f.sub_segments_fresh = false;
        let d = decide("auto", "auto", None, f, false);
        assert_eq!(
            (d.mode, d.reason),
            (LiveMode::Snapshot, Some(FallbackReason::CameraOffline))
        );
        let mut f = facts();
        f.budget_level = 3;
        assert_eq!(
            decide("auto", "auto", None, f, false).reason,
            Some(FallbackReason::Bandwidth)
        );
        f.emergency = true;
        assert_eq!(decide("auto", "auto", None, f, false).mode, LiveMode::Hls);
        // segments not yet written: MJPEG
        let mut f = facts();
        f.sub_segments_fresh = false;
        assert_eq!(decide("auto", "auto", None, f, false).mode, LiveMode::Mjpeg);
        assert_eq!(
            decide("mjpeg", "auto", None, facts(), false).mode,
            LiveMode::Mjpeg
        );
    }
}
