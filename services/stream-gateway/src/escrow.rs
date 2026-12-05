//! Evidence escrow (BL-01).
//!
//! The DVR is the first thing a burglar takes. While a site is *armed*
//! (after-hours schedule, explicit arm override, or an active panic/lockdown)
//! the gateway keeps an off-site keyframe trail: every
//! `WM_ESCROW_KEYFRAME_INTERVAL_SECS` the newest decoded frame of every armed
//! camera is written write-once to the `evidence` bucket with its sha256.
//! Vision-worker hints (`POST /v1/cameras/{id}/escrow/hints`) start the trail
//! outside armed hours and can request a key clip (−pre/+post seconds).
//!
//! When an armed camera's video stops for `WM_ESCROW_OFFLINE_ALARM_SECS` a
//! critical `platform.health.recorder_offline_armed` event is published on
//! `wm.event.detected.<tenant_id>` (one per recorder outage) with the last
//! good frame and the latest escrowed keys.
//!
//! Uploads go through a bounded on-disk spool (`$WM_DATA_DIR/escrow-spool`,
//! P04): failures are retried with backoff; when the spool is full or items
//! are older than `WM_ESCROW_RETENTION_HOURS` the oldest are dropped.
//! Uploaded objects are announced in batches on `wm.event.escrow.<tenant_id>`.

use crate::bus::{OutboundMessage, Publisher};
use crate::camera::{StreamQuality, tz_offset_minutes};
use crate::clips::{ClipReason, ClipRequest, ClipService};
use crate::config::Config;
use crate::emergency::EmergencyState;
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::runtime::{CameraRuntime, rfc3339_ms};
use crate::state::CameraState;
use crate::storage::ObjectStore;
use bytes::Bytes;
use chrono::{DateTime, Datelike, Timelike, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const ALARM_RULE: &str = "platform.health.recorder_offline_armed";
const RECENT_KEYS: usize = 12;
const MANIFEST_MAX_OBJECTS: usize = 500;
const HINT_DEFAULT_SECS: u64 = 120;
const HINT_MAX_SECS: u64 = 900;

/// `PUT /v1/sites/{site_id}/arm-state`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ArmRequest {
    pub tenant_id: Uuid,
    /// `true` arm, `false` disarm; `null` clears the override (schedule applies).
    pub armed: Option<bool>,
    #[serde(default)]
    pub until: Option<DateTime<Utc>>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub actor: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArmOverride {
    pub tenant_id: Uuid,
    pub armed: bool,
    pub until: Option<DateTime<Utc>>,
    pub reason: Option<String>,
    pub actor: Option<String>,
    pub set_at: DateTime<Utc>,
}

/// `POST /v1/cameras/{id}/escrow/hints` (from vision-worker / gateway).
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HintRequest {
    /// Free-form short label, e.g. `person_after_hours`, `tamper`, `loitering`.
    pub kind: String,
    #[serde(default)]
    pub ttl_secs: Option<u64>,
    /// Also upload a key clip (−pre/+post around now).
    #[serde(default)]
    pub clip: bool,
    #[serde(default)]
    pub event_id: Option<Uuid>,
    #[serde(default)]
    pub trace_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HintAccepted {
    pub camera_id: Uuid,
    pub trail_until: String,
    pub clip_request_id: Option<Uuid>,
    pub interval_seconds: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ArmSource {
    Emergency,
    Override,
    Schedule,
    Hint,
    Disarmed,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArmStatus {
    pub site_id: Uuid,
    pub tenant_id: Uuid,
    pub armed: bool,
    pub source: ArmSource,
    pub override_: Option<ArmOverride>,
    pub schedule: Option<String>,
    pub cameras: usize,
    pub cameras_armed: usize,
}

/// One escrowed object (also the spool sidecar format).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EscrowObject {
    pub object_id: Uuid,
    /// keyframe | alarm_snapshot
    pub kind: String,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub camera_id: Uuid,
    pub bucket: String,
    pub key: String,
    pub sha256: String,
    pub bytes: u64,
    pub captured_at: DateTime<Utc>,
    /// emergency | override | schedule | hint
    pub trigger: String,
    pub hint_kind: Option<String>,
    #[serde(default)]
    pub attempts: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct EscrowManifest {
    pub schema_version: u32,
    pub tenant_id: Uuid,
    pub shard: u32,
    pub objects: Vec<ManifestObject>,
    pub dropped: u64,
    pub spool_items: usize,
    pub spool_bytes: u64,
    pub at: String,
    pub trace_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ManifestObject {
    pub object_id: Uuid,
    pub kind: String,
    pub site_id: Uuid,
    pub camera_id: Uuid,
    pub bucket: String,
    pub key: String,
    pub sha256: String,
    pub bytes: u64,
    pub captured_at: String,
    pub uploaded_at: String,
    pub trigger: String,
    pub hint_kind: Option<String>,
}

/// Is local minute-of-day `m` inside the `[start, end)` window (wraps midnight)?
pub fn in_window(window: (u32, u32), m: u32) -> bool {
    let (s, e) = window;
    if s == e {
        return true;
    }
    if s < e {
        m >= s && m < e
    } else {
        m >= s || m < e
    }
}

/// Pure arm-state resolution.
pub fn resolve_arm(
    emergency: bool,
    ov: Option<&ArmOverride>,
    schedule: Option<(u32, u32)>,
    local_minute: u32,
    now: DateTime<Utc>,
) -> (bool, ArmSource) {
    if emergency {
        return (true, ArmSource::Emergency);
    }
    if let Some(o) = ov
        && o.until.is_none_or(|u| u > now)
    {
        return (
            o.armed,
            if o.armed {
                ArmSource::Override
            } else {
                ArmSource::Disarmed
            },
        );
    }
    match schedule {
        Some(w) if in_window(w, local_minute) => (true, ArmSource::Schedule),
        _ => (false, ArmSource::Disarmed),
    }
}

pub fn keyframe_key(o: &EscrowObject) -> String {
    let t = o.captured_at;
    format!(
        "{}/{}/{}/escrow/{:04}/{:02}/{:02}/{:02}/{}.jpg",
        o.tenant_id,
        o.site_id,
        o.camera_id,
        t.year(),
        t.month(),
        t.day(),
        t.hour(),
        t.timestamp_millis()
    )
}

pub fn snapshot_key(
    tenant: Uuid,
    site: Uuid,
    camera: Uuid,
    t: DateTime<Utc>,
    event: Uuid,
) -> String {
    format!(
        "{tenant}/{site}/{camera}/{:04}/{:02}/{:02}/{event}.jpg",
        t.year(),
        t.month(),
        t.day()
    )
}

/// (camera, arm source, outage start) of an armed camera that went dark.
type DownCam = (Arc<CameraRuntime>, ArmSource, DateTime<Utc>);

struct SpoolItem {
    obj: EscrowObject,
    jpg: PathBuf,
    meta: PathBuf,
    next_try: Instant,
}

#[derive(Default)]
struct Outage {
    since: Option<Instant>,
    since_at: Option<DateTime<Utc>>,
}

pub struct EscrowManager {
    cfg: Arc<Config>,
    registry: Arc<Registry>,
    store: Arc<dyn ObjectStore>,
    publisher: Arc<Publisher>,
    metrics: Arc<Metrics>,
    emergency: Arc<EmergencyState>,
    clips: Arc<ClipService>,
    overrides: RwLock<HashMap<Uuid, ArmOverride>>,
    hints: Mutex<HashMap<Uuid, (Instant, String)>>,
    last_kf: Mutex<HashMap<Uuid, (Instant, u64)>>,
    recent: Mutex<HashMap<Uuid, VecDeque<String>>>,
    outages: Mutex<HashMap<Uuid, Outage>>,
    /// Recorder (or camera) groups alarmed in the current outage.
    alarmed: Mutex<HashSet<Uuid>>,
    queue: Mutex<VecDeque<SpoolItem>>,
    uploading: Mutex<HashSet<Uuid>>,
    manifest: Mutex<HashMap<Uuid, Vec<ManifestObject>>>,
    dropped: Mutex<HashMap<Uuid, u64>>,
    sem: Arc<Semaphore>,
    spool_dir: PathBuf,
    started: Instant,
}

impl EscrowManager {
    pub fn new(
        cfg: Arc<Config>,
        registry: Arc<Registry>,
        store: Arc<dyn ObjectStore>,
        publisher: Arc<Publisher>,
        metrics: Arc<Metrics>,
        emergency: Arc<EmergencyState>,
        clips: Arc<ClipService>,
    ) -> Self {
        let spool_dir = cfg.data_dir.join("escrow-spool");
        let _ = std::fs::create_dir_all(&spool_dir);
        let me = Self {
            sem: Arc::new(Semaphore::new(cfg.escrow.upload_concurrency.max(1))),
            cfg,
            registry,
            store,
            publisher,
            metrics,
            emergency,
            clips,
            overrides: RwLock::new(HashMap::new()),
            hints: Mutex::new(HashMap::new()),
            last_kf: Mutex::new(HashMap::new()),
            recent: Mutex::new(HashMap::new()),
            outages: Mutex::new(HashMap::new()),
            alarmed: Mutex::new(HashSet::new()),
            queue: Mutex::new(VecDeque::new()),
            uploading: Mutex::new(HashSet::new()),
            manifest: Mutex::new(HashMap::new()),
            dropped: Mutex::new(HashMap::new()),
            spool_dir,
            started: Instant::now(),
        };
        me.load_spool();
        me
    }

    fn load_spool(&self) {
        let Ok(rd) = std::fs::read_dir(&self.spool_dir) else {
            return;
        };
        let mut items: Vec<SpoolItem> = rd
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| {
                let meta = e.path();
                let obj: EscrowObject = serde_json::from_slice(&std::fs::read(&meta).ok()?).ok()?;
                let jpg = meta.with_extension("jpg");
                if !jpg.exists() {
                    let _ = std::fs::remove_file(&meta);
                    return None;
                }
                Some(SpoolItem {
                    obj,
                    jpg,
                    meta,
                    next_try: Instant::now(),
                })
            })
            .collect();
        items.sort_by_key(|i| i.obj.captured_at);
        if !items.is_empty() {
            tracing::info!(items = items.len(), "escrow spool restored");
        }
        if let Ok(mut q) = self.queue.lock() {
            q.extend(items);
        }
        self.update_spool_gauges();
    }

    // ---------------------------------------------------------------- arm

    pub fn set_arm(&self, site: Uuid, req: ArmRequest) -> Result<Option<ArmOverride>, String> {
        if let Some(r) = &req.reason
            && r.len() > 200
        {
            return Err("reason too long".into());
        }
        if req.until.is_some_and(|u| u <= Utc::now()) {
            return Err("until must be in the future".into());
        }
        let Ok(mut m) = self.overrides.write() else {
            return Err("state unavailable".into());
        };
        match req.armed {
            None => {
                m.remove(&site);
                Ok(None)
            }
            Some(armed) => {
                let o = ArmOverride {
                    tenant_id: req.tenant_id,
                    armed,
                    until: req.until,
                    reason: req.reason,
                    actor: req.actor,
                    set_at: Utc::now(),
                };
                m.insert(site, o.clone());
                tracing::info!(site_id = %site, armed, "site arm override set (BL-01)");
                Ok(Some(o))
            }
        }
    }

    fn local_minute(&self, rt: &CameraRuntime, now: DateTime<Utc>) -> u32 {
        let tz = self
            .registry
            .get(rt.id)
            .map(|h| {
                tz_offset_minutes(
                    h.config().ext.site_timezone.as_deref(),
                    self.cfg.recorder.default_utc_offset_minutes,
                )
            })
            .unwrap_or(self.cfg.recorder.default_utc_offset_minutes);
        let l = now + chrono::Duration::minutes(i64::from(tz));
        l.hour() * 60 + l.minute()
    }

    pub fn arm_of(&self, rt: &CameraRuntime, now: DateTime<Utc>) -> (bool, ArmSource) {
        let em = self
            .emergency
            .is_critical(rt.tenant_id, rt.site_id, rt.id, now);
        let ov = self
            .overrides
            .read()
            .ok()
            .and_then(|m| m.get(&rt.site_id).cloned());
        resolve_arm(
            em,
            ov.as_ref().filter(|o| o.tenant_id == rt.tenant_id),
            self.cfg.escrow.after_hours,
            self.local_minute(rt, now),
            now,
        )
    }

    fn hint_of(&self, camera: Uuid) -> Option<String> {
        let mut m = self.hints.lock().ok()?;
        match m.get(&camera) {
            Some((until, k)) if *until > Instant::now() => Some(k.clone()),
            Some(_) => {
                m.remove(&camera);
                None
            }
            None => None,
        }
    }

    pub fn site_status(&self, site: Uuid) -> Option<ArmStatus> {
        let now = Utc::now();
        let cams: Vec<_> = self
            .registry
            .all()
            .into_iter()
            .filter(|h| h.runtime.site_id == site)
            .collect();
        let ov = self
            .overrides
            .read()
            .ok()
            .and_then(|m| m.get(&site).cloned());
        let first = cams.first()?;
        let (armed, source) = self.arm_of(&first.runtime, now);
        let n_armed = cams
            .iter()
            .filter(|h| self.arm_of(&h.runtime, now).0)
            .count();
        Some(ArmStatus {
            site_id: site,
            tenant_id: first.runtime.tenant_id,
            armed,
            source,
            override_: ov,
            schedule: self
                .cfg
                .escrow
                .after_hours
                .map(|(s, e)| format!("{:02}:{:02}-{:02}:{:02}", s / 60, s % 60, e / 60, e % 60)),
            cameras: cams.len(),
            cameras_armed: n_armed,
        })
    }

    // -------------------------------------------------------------- hints

    pub fn hint(&self, rt: &Arc<CameraRuntime>, req: &HintRequest) -> Result<HintAccepted, String> {
        if req.kind.is_empty()
            || req.kind.len() > 64
            || !req
                .kind
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
        {
            return Err("kind must be 1..64 chars [A-Za-z0-9_.]".into());
        }
        let ttl = Duration::from_secs(
            req.ttl_secs
                .unwrap_or(HINT_DEFAULT_SECS)
                .clamp(10, HINT_MAX_SECS),
        );
        let until = Instant::now() + ttl;
        if let Ok(mut m) = self.hints.lock() {
            let e = m.entry(rt.id).or_insert((until, req.kind.clone()));
            if e.0 < until {
                *e = (until, req.kind.clone());
            }
        }
        // take a keyframe right away
        if let Ok(mut m) = self.last_kf.lock() {
            m.remove(&rt.id);
        }
        let mut clip_id = None;
        if req.clip {
            let id = Uuid::now_v7();
            clip_id = Some(id);
            let now = Utc::now();
            let creq = ClipRequest {
                schema_version: Some(1),
                request_id: id,
                tenant_id: rt.tenant_id,
                site_id: rt.site_id,
                camera_id: rt.id,
                from: now
                    - chrono::Duration::from_std(self.cfg.escrow.clip_pre).unwrap_or_default(),
                to: now + chrono::Duration::from_std(self.cfg.escrow.clip_post).unwrap_or_default(),
                quality: StreamQuality::Main,
                reason: ClipReason::Evidence,
                event_id: req.event_id,
                requested_by: "stream-gateway:escrow".into(),
                trace_id: req.trace_id.clone(),
            };
            let clips = self.clips.clone();
            let metrics = self.metrics.clone();
            let post = self.cfg.escrow.clip_post;
            tokio::spawn(async move {
                // the clip service waits for a bounded post-roll; wait the rest here
                tokio::time::sleep(post.saturating_sub(Duration::from_secs(5))).await;
                let outcome = match clips.process(creq, true).await {
                    Ok(r) if r.storage_key.is_some() => "uploaded",
                    Ok(_) => "failed",
                    Err(_) => "failed",
                };
                metrics
                    .ext
                    .escrow_objects
                    .with_label_values(&["clip", outcome])
                    .inc();
            });
        }
        Ok(HintAccepted {
            camera_id: rt.id,
            trail_until: rfc3339_ms(
                Utc::now() + chrono::Duration::from_std(ttl).unwrap_or_default(),
            ),
            clip_request_id: clip_id,
            interval_seconds: self.cfg.escrow.keyframe_interval.as_secs(),
        })
    }

    // ------------------------------------------------------------ capture

    fn enqueue(&self, obj: EscrowObject, jpeg: &[u8]) -> bool {
        let jpg = self.spool_dir.join(format!("{}.jpg", obj.object_id));
        let meta = jpg.with_extension("json");
        let Ok(m) = serde_json::to_vec(&obj) else {
            return false;
        };
        if std::fs::write(&jpg, jpeg).is_err() || std::fs::write(&meta, m).is_err() {
            let _ = std::fs::remove_file(&jpg);
            self.metrics
                .ext
                .escrow_objects
                .with_label_values(&[obj.kind.as_str(), "spool_error"])
                .inc();
            return false;
        }
        if let Ok(mut q) = self.queue.lock() {
            q.push_back(SpoolItem {
                obj,
                jpg,
                meta,
                next_try: Instant::now(),
            });
        }
        self.enforce_bounds();
        true
    }

    #[allow(clippy::too_many_arguments)]
    fn make_obj(
        &self,
        rt: &CameraRuntime,
        kind: &str,
        bucket: &str,
        jpeg: &[u8],
        at: DateTime<Utc>,
        trigger: &str,
        hint: Option<String>,
    ) -> EscrowObject {
        let mut o = EscrowObject {
            object_id: Uuid::now_v7(),
            kind: kind.into(),
            tenant_id: rt.tenant_id,
            site_id: rt.site_id,
            camera_id: rt.id,
            bucket: bucket.into(),
            key: String::new(),
            sha256: hex::encode(Sha256::digest(jpeg)),
            bytes: jpeg.len() as u64,
            captured_at: at,
            trigger: trigger.into(),
            hint_kind: hint,
            attempts: 0,
        };
        o.key = keyframe_key(&o);
        o
    }

    /// Capture keyframes for armed/hinted cameras. Returns objects queued.
    pub fn capture(&self, now: DateTime<Utc>) -> usize {
        let mut queued = 0;
        let mut armed_count = 0i64;
        let interval = self.cfg.escrow.keyframe_interval;
        for h in self.registry.all() {
            let rt = &h.runtime;
            let (armed, src) = self.arm_of(rt, now);
            let hint = self.hint_of(rt.id);
            if armed {
                armed_count += 1;
            }
            if !armed && hint.is_none() {
                continue;
            }
            let Some(frame) = rt.frames.latest() else {
                continue;
            };
            if (now - frame.received_at).to_std().unwrap_or_default()
                > interval.max(Duration::from_secs(5))
            {
                continue; // stale: the offline alarm covers it
            }
            let due = self.last_kf.lock().map(|m| {
                m.get(&rt.id)
                    .is_none_or(|(t, seq)| t.elapsed() >= interval && *seq != frame.seq)
            });
            if !due.unwrap_or(false) {
                continue;
            }
            if let Ok(mut m) = self.last_kf.lock() {
                m.insert(rt.id, (Instant::now(), frame.seq));
            }
            let trigger = match (armed, src) {
                (true, ArmSource::Emergency) => "emergency",
                (true, ArmSource::Override) => "override",
                (true, _) => "schedule",
                (false, _) => "hint",
            };
            let obj = self.make_obj(
                rt,
                "keyframe",
                &self.cfg.escrow.bucket,
                &frame.jpeg,
                frame.received_at,
                trigger,
                hint,
            );
            if self.enqueue(obj, &frame.jpeg) {
                queued += 1;
            }
        }
        self.metrics.ext.escrow_armed_cameras.set(armed_count);
        queued
    }

    // ------------------------------------------------------------- spool

    fn update_spool_gauges(&self) {
        if let Ok(q) = self.queue.lock() {
            self.metrics.ext.escrow_spool_items.set(q.len() as i64);
            self.metrics
                .ext
                .escrow_spool_bytes
                .set(q.iter().map(|i| i.obj.bytes).sum::<u64>() as i64);
        }
    }

    fn drop_item(&self, it: &SpoolItem, outcome: &str) {
        let _ = std::fs::remove_file(&it.jpg);
        let _ = std::fs::remove_file(&it.meta);
        self.metrics
            .ext
            .escrow_objects
            .with_label_values(&[it.obj.kind.as_str(), outcome])
            .inc();
        if let Ok(mut d) = self.dropped.lock() {
            *d.entry(it.obj.tenant_id).or_default() += 1;
        }
    }

    /// Drop the oldest items beyond the size bound / retention (P04).
    fn enforce_bounds(&self) {
        let max = self.cfg.escrow.spool_max_bytes;
        let retention =
            chrono::Duration::hours(i64::try_from(self.cfg.escrow.retention_hours).unwrap_or(72));
        let now = Utc::now();
        let mut victims = Vec::new();
        if let Ok(mut q) = self.queue.lock() {
            let busy = self.uploading.lock().map(|u| u.clone()).unwrap_or_default();
            let mut total: u64 = q.iter().map(|i| i.obj.bytes).sum();
            let mut keep = VecDeque::with_capacity(q.len());
            while let Some(it) = q.pop_front() {
                let old = now - it.obj.captured_at > retention;
                if !busy.contains(&it.obj.object_id) && (old || total > max) {
                    total = total.saturating_sub(it.obj.bytes);
                    victims.push((it, if old { "expired" } else { "dropped" }));
                } else {
                    keep.push_back(it);
                }
            }
            *q = keep;
        }
        for (it, why) in &victims {
            tracing::warn!(key = %it.obj.key, why, "escrow spool item discarded (P04)");
            self.drop_item(it, why);
        }
        self.update_spool_gauges();
    }

    /// Upload due spool items (bounded concurrency). Returns uploads started.
    pub async fn upload_due(self: &Arc<Self>) -> usize {
        let mut started = 0;
        loop {
            let Ok(permit) = self.sem.clone().try_acquire_owned() else {
                break;
            };
            let next = {
                let Ok(q) = self.queue.lock() else { break };
                let Ok(mut busy) = self.uploading.lock() else {
                    break;
                };
                let now = Instant::now();
                let pick = q
                    .iter()
                    .find(|i| i.next_try <= now && !busy.contains(&i.obj.object_id))
                    .map(|i| (i.obj.clone(), i.jpg.clone()));
                if let Some((o, _)) = &pick {
                    busy.insert(o.object_id);
                }
                pick
            };
            let Some((obj, jpg)) = next else { break };
            started += 1;
            let me = self.clone();
            tokio::spawn(async move {
                let _permit = permit;
                me.upload_one(obj, jpg).await;
            });
        }
        started
    }

    async fn upload_one(&self, obj: EscrowObject, jpg: PathBuf) {
        let t0 = Instant::now();
        let res = self
            .store
            .put_file_once(&obj.bucket, &obj.key, &jpg, "image/jpeg")
            .await;
        self.metrics
            .ext
            .escrow_upload_seconds
            .with_label_values(&[obj.kind.as_str()])
            .observe(t0.elapsed().as_secs_f64());
        let mut item = None;
        if let Ok(mut q) = self.queue.lock()
            && let Some(pos) = q.iter().position(|i| i.obj.object_id == obj.object_id)
        {
            match &res {
                Ok(()) => item = q.remove(pos),
                Err(e) if e.is_transient() => {
                    let it = &mut q[pos];
                    it.obj.attempts += 1;
                    let backoff = Duration::from_secs(2u64.saturating_pow(it.obj.attempts.min(8)));
                    it.next_try = Instant::now() + backoff.min(Duration::from_secs(300));
                }
                Err(_) => item = q.remove(pos),
            }
        }
        if let Ok(mut b) = self.uploading.lock() {
            b.remove(&obj.object_id);
        }
        match res {
            Ok(()) => {
                if let Some(it) = item {
                    let _ = std::fs::remove_file(&it.jpg);
                    let _ = std::fs::remove_file(&it.meta);
                }
                self.metrics
                    .ext
                    .escrow_objects
                    .with_label_values(&[obj.kind.as_str(), "uploaded"])
                    .inc();
                if let Ok(mut r) = self.recent.lock() {
                    let v = r.entry(obj.camera_id).or_default();
                    v.push_back(obj.key.clone());
                    while v.len() > RECENT_KEYS {
                        v.pop_front();
                    }
                }
                if let Ok(mut m) = self.manifest.lock() {
                    let v = m.entry(obj.tenant_id).or_default();
                    if v.len() < MANIFEST_MAX_OBJECTS * 4 {
                        v.push(ManifestObject {
                            object_id: obj.object_id,
                            kind: obj.kind.clone(),
                            site_id: obj.site_id,
                            camera_id: obj.camera_id,
                            bucket: obj.bucket.clone(),
                            key: obj.key.clone(),
                            sha256: obj.sha256.clone(),
                            bytes: obj.bytes,
                            captured_at: rfc3339_ms(obj.captured_at),
                            uploaded_at: rfc3339_ms(Utc::now()),
                            trigger: obj.trigger.clone(),
                            hint_kind: obj.hint_kind.clone(),
                        });
                    }
                }
            }
            Err(e) => {
                if let Some(it) = item {
                    tracing::error!(key = %obj.key, error = %e, "escrow upload rejected; dropping");
                    self.drop_item(&it, "rejected");
                } else {
                    self.metrics
                        .ext
                        .escrow_objects
                        .with_label_values(&[obj.kind.as_str(), "retry"])
                        .inc();
                }
            }
        }
        self.update_spool_gauges();
    }

    pub fn recent_keys(&self, camera: Uuid) -> Vec<String> {
        self.recent
            .lock()
            .map(|r| {
                r.get(&camera)
                    .map(|v| v.iter().cloned().collect())
                    .unwrap_or_default()
            })
            .unwrap_or_default()
    }

    pub fn spool_len(&self) -> usize {
        self.queue.lock().map(|q| q.len()).unwrap_or(0)
    }

    /// Publish batched manifests of uploaded objects.
    pub async fn flush_manifest(&self) {
        let batches: Vec<(Uuid, Vec<ManifestObject>)> = self
            .manifest
            .lock()
            .map(|mut m| m.drain().collect())
            .unwrap_or_default();
        let dropped: HashMap<Uuid, u64> = self
            .dropped
            .lock()
            .map(|mut d| d.drain().collect())
            .unwrap_or_default();
        let (items, bytes) = self
            .queue
            .lock()
            .map(|q| (q.len(), q.iter().map(|i| i.obj.bytes).sum()))
            .unwrap_or((0, 0));
        let mut tenants: HashSet<Uuid> = batches.iter().map(|(t, _)| *t).collect();
        tenants.extend(dropped.keys());
        let mut by: HashMap<Uuid, Vec<ManifestObject>> = batches.into_iter().collect();
        for t in tenants {
            let objs = by.remove(&t).unwrap_or_default();
            let chunks: Vec<Vec<ManifestObject>> = if objs.is_empty() {
                vec![Vec::new()]
            } else {
                objs.chunks(MANIFEST_MAX_OBJECTS)
                    .map(<[_]>::to_vec)
                    .collect()
            };
            for (i, chunk) in chunks.into_iter().enumerate() {
                let m = EscrowManifest {
                    schema_version: 1,
                    tenant_id: t,
                    shard: self.cfg.shard.index,
                    objects: chunk,
                    dropped: if i == 0 {
                        dropped.get(&t).copied().unwrap_or(0)
                    } else {
                        0
                    },
                    spool_items: items,
                    spool_bytes: bytes,
                    at: rfc3339_ms(Utc::now()),
                    trace_id: crate::telemetry::new_trace_id(),
                };
                let (_, headers) = crate::telemetry::trace_headers();
                if let Ok(payload) = serde_json::to_vec(&m) {
                    self.publisher
                        .publish(OutboundMessage {
                            subject: format!("wm.event.escrow.{t}"),
                            payload: Bytes::from(payload),
                            msg_id: Some(Uuid::now_v7().to_string()),
                            headers,
                        })
                        .await;
                }
            }
        }
    }

    // ------------------------------------------------------ offline alarm

    fn offline_threshold(&self, rt: &CameraRuntime) -> Duration {
        let base = self.cfg.escrow.offline_alarm_after;
        if rt.budget_level() >= 3 {
            // snapshot polling: frames arrive only every poll interval
            base.max(
                self.cfg.bandwidth.snapshot_interval * 2
                    + self.cfg.rtsp_timeout
                    + Duration::from_secs(10),
            )
        } else {
            base
        }
    }

    /// Detect armed cameras whose video stopped; returns alarms published.
    pub async fn check_offline(&self, now: DateTime<Utc>) -> usize {
        let mut fire: HashMap<Uuid, Vec<DownCam>> = HashMap::new();
        let mut down_groups: HashSet<Uuid> = HashSet::new();
        let warm = self.started.elapsed();
        for h in self.registry.all() {
            let rt = h.runtime.clone();
            let group = h.config().recorder_id.unwrap_or(rt.id);
            let state = rt.status().state;
            let last = rt.frames.latest().map(|f| f.received_at);
            let thr = self.offline_threshold(&rt);
            let stale = last.is_none_or(|t| (now - t).to_std().unwrap_or_default() > thr);
            let down = stale && state != CameraState::Disabled;
            let Ok(mut o) = self.outages.lock() else {
                continue;
            };
            let out = o.entry(rt.id).or_default();
            if !down {
                out.since = None;
                out.since_at = None;
                continue;
            }
            down_groups.insert(group);
            let since = *out.since.get_or_insert_with(Instant::now);
            let since_at = *out.since_at.get_or_insert(last.unwrap_or(now));
            drop(o);
            let (armed, src) = self.arm_of(&rt, now);
            // Down for the threshold (counted from the last frame when we saw
            // one; from first observation otherwise, after a warm-up).
            let long_enough = match last {
                Some(t) => (now - t).to_std().unwrap_or_default() > thr,
                None => since.elapsed() >= thr && warm >= thr + Duration::from_secs(30),
            };
            if armed && long_enough {
                fire.entry(group).or_default().push((rt, src, since_at));
            }
        }
        // groups fully recovered: re-arm their alarm
        if let Ok(mut a) = self.alarmed.lock() {
            a.retain(|g| down_groups.contains(g));
        }
        let mut sent = 0;
        for (group, cams) in fire {
            let first_time = self
                .alarmed
                .lock()
                .map(|mut a| a.insert(group))
                .unwrap_or(false);
            if !first_time {
                continue;
            }
            self.raise_alarm(group, &cams, now).await;
            sent += 1;
        }
        sent
    }

    async fn raise_alarm(&self, group: Uuid, cams: &[DownCam], now: DateTime<Utc>) {
        let Some((rt, src, since)) = cams.first().cloned() else {
            return;
        };
        let event_id = Uuid::now_v7();
        // last good frame → snapshots bucket (best effort, bounded)
        let mut snap_key = None;
        if let Some(f) = rt.frames.latest() {
            let key = snapshot_key(rt.tenant_id, rt.site_id, rt.id, now, event_id);
            let path = self.spool_dir.join(format!("alarm-{event_id}.jpg"));
            if tokio::fs::write(&path, &f.jpeg).await.is_ok() {
                let up = tokio::time::timeout(
                    Duration::from_secs(5),
                    self.store.put_file_once(
                        &self.cfg.escrow.snapshots_bucket,
                        &key,
                        &path,
                        "image/jpeg",
                    ),
                )
                .await;
                let ok = matches!(up, Ok(Ok(())));
                self.metrics
                    .ext
                    .escrow_objects
                    .with_label_values(&["alarm_snapshot", if ok { "uploaded" } else { "failed" }])
                    .inc();
                if ok {
                    snap_key = Some(key);
                }
                let _ = tokio::fs::remove_file(&path).await;
            }
        }
        let recorder_id = self
            .registry
            .get(rt.id)
            .and_then(|h| h.config().recorder_id);
        let affected: Vec<Uuid> = cams.iter().map(|(r, _, _)| r.id).collect();
        let mut keys: Vec<String> = Vec::new();
        for c in &affected {
            keys.extend(self.recent_keys(*c));
        }
        let (trace_id, headers) = crate::telemetry::trace_headers();
        let payload = serde_json::json!({
            "schema_version": 1,
            "event_id": event_id,
            "tenant_id": rt.tenant_id,
            "site_id": rt.site_id,
            "camera_id": rt.id,
            "rule_id": ALARM_RULE,
            "pack": "platform.health",
            "severity": "critical",
            "started_at": rfc3339_ms(since),
            "ended_at": null,
            "detected_at": rfc3339_ms(now),
            "confidence": 1.0,
            "verification": {"status": "skipped", "provider": "stream-gateway",
                "reason": "infrastructure signal: video lost while site armed"},
            "attributes": {
                "recorder_id": recorder_id,
                "group_id": group,
                "cameras_affected": affected,
                "arm_source": src,
                "camera_state": rt.status().state,
                "last_frame_at": rt.frames.latest().map(|f| rfc3339_ms(f.received_at)),
                "escrow_bucket": self.cfg.escrow.bucket,
                "escrow_keys": keys,
                "snapshot_bucket": self.cfg.escrow.snapshots_bucket,
                "budget_level": rt.budget_level(),
            },
            "snapshot_key": snap_key,
            "clip_request_id": null,
            "trace_id": trace_id,
        });
        self.metrics.ext.escrow_offline_alarms.inc();
        tracing::error!(camera_id = %rt.id, site_id = %rt.site_id, recorder_id = ?recorder_id,
            cameras = affected.len(), "recorder offline while armed (BL-01)");
        if let Ok(b) = serde_json::to_vec(&payload) {
            self.publisher
                .publish(OutboundMessage {
                    subject: format!("wm.event.detected.{}", rt.tenant_id),
                    payload: Bytes::from(b),
                    msg_id: Some(format!("recorder-offline-armed-{event_id}")),
                    headers,
                })
                .await;
        }
    }

    pub async fn run(self: Arc<Self>, cancel: CancellationToken) {
        if !self.cfg.escrow.enabled {
            tracing::info!("evidence escrow disabled (WM_ESCROW_ENABLED=false)");
            return;
        }
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut last_flush = Instant::now();
        let mut last_bounds = Instant::now();
        loop {
            tokio::select! {
                () = cancel.cancelled() => {
                    self.flush_manifest().await;
                    return;
                }
                _ = tick.tick() => {
                    let now = Utc::now();
                    self.capture(now);
                    self.check_offline(now).await;
                    self.upload_due().await;
                    if last_bounds.elapsed() >= Duration::from_secs(60) {
                        last_bounds = Instant::now();
                        self.enforce_bounds();
                    }
                    if last_flush.elapsed() >= self.cfg.escrow.manifest_flush {
                        last_flush = Instant::now();
                        self.flush_manifest().await;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    #[test]
    fn test_BL01_window_wraps_midnight() {
        let w = (21 * 60, 9 * 60);
        assert!(in_window(w, 22 * 60));
        assert!(in_window(w, 3 * 60));
        assert!(!in_window(w, 12 * 60));
        assert!(!in_window(w, 9 * 60));
        assert!(in_window((9 * 60, 18 * 60), 10 * 60));
        assert!(in_window((0, 0), 5));
    }

    #[test]
    fn test_BL01_arm_resolution_precedence() {
        let now = t("2026-12-03T12:00:00Z");
        let w = Some((21 * 60, 9 * 60));
        let ov = |armed, until| ArmOverride {
            tenant_id: Uuid::nil(),
            armed,
            until,
            reason: None,
            actor: None,
            set_at: now,
        };
        assert_eq!(
            resolve_arm(false, None, w, 22 * 60, now),
            (true, ArmSource::Schedule)
        );
        assert_eq!(
            resolve_arm(false, None, w, 12 * 60, now),
            (false, ArmSource::Disarmed)
        );
        let dis = ov(false, None);
        assert!(!resolve_arm(false, Some(&dis), w, 22 * 60, now).0);
        assert_eq!(
            resolve_arm(true, Some(&dis), w, 22 * 60, now),
            (true, ArmSource::Emergency)
        );
        let arm_expired = ov(true, Some(t("2026-12-03T11:00:00Z")));
        assert!(!resolve_arm(false, Some(&arm_expired), w, 12 * 60, now).0);
        let arm = ov(true, Some(t("2026-12-03T13:00:00Z")));
        assert_eq!(
            resolve_arm(false, Some(&arm), None, 12 * 60, now),
            (true, ArmSource::Override)
        );
    }

    #[test]
    fn escrow_keys_are_tenant_scoped() {
        let o = EscrowObject {
            object_id: Uuid::nil(),
            kind: "keyframe".into(),
            tenant_id: Uuid::from_u128(1),
            site_id: Uuid::from_u128(2),
            camera_id: Uuid::from_u128(3),
            bucket: "evidence".into(),
            key: String::new(),
            sha256: String::new(),
            bytes: 0,
            captured_at: t("2026-12-03T23:05:01.250Z"),
            trigger: "schedule".into(),
            hint_kind: None,
            attempts: 0,
        };
        let k = keyframe_key(&o);
        assert!(k.starts_with(&format!(
            "{}/{}/{}/escrow/2026/12/03/23/",
            o.tenant_id, o.site_id, o.camera_id
        )));
        assert!(k.ends_with(".jpg"));
        assert!(crate::storage::validate_key(&k));
        let s = snapshot_key(
            o.tenant_id,
            o.site_id,
            o.camera_id,
            o.captured_at,
            Uuid::nil(),
        );
        assert!(crate::storage::validate_key(&s));
    }
}
