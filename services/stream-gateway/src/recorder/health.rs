//! Recorder health poller (BL-02) and recording search front-end.
//!
//! Each recorder is polled by exactly one shard: the owner of
//! `fnv1a32(recorder_id) % N` (same function as camera ownership, R9).
//! Results are published as `wm.health.recorder.<tenant_id>`.

use super::client::{RecError, RecorderHttp};
use super::vendors::{self, Onvif};
use super::{
    Api, DiskInfo, DiskStatus, DvrClock, RecSpan, RecorderInfo, gaps_and_coverage, merge_spans,
};
use crate::bus::{OutboundMessage, Publisher};
use crate::config::Config;
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::runtime::rfc3339_ms;
use crate::state::CameraState;
use bytes::Bytes;
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Issue {
    pub code: &'static str,
    /// Suggested alert rule id for the gateway (`platform.health.*`).
    pub rule_id: &'static str,
    pub severity: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_id: Option<Uuid>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChannelHealth {
    pub channel: u32,
    pub camera_id: Uuid,
    /// `null` = unknown (API cannot tell).
    pub recording: Option<bool>,
    pub last_recording_end: Option<String>,
    pub coverage_24h_ratio: Option<f64>,
    pub gaps_24h: Vec<GapOut>,
    /// RTSP stream state on this shard if the camera is owned here.
    pub stream_state: Option<CameraState>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GapOut {
    pub start: String,
    pub end: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StorageOut {
    pub capacity_bytes: Option<u64>,
    pub free_bytes: Option<u64>,
    pub free_ratio: Option<f64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ClockOut {
    pub dvr_time: Option<String>,
    /// DVR wall clock minus true UTC (persist to `recorders.clock_offset_ms`).
    pub offset_ms: Option<i64>,
    pub time_mode: Option<String>,
    pub utc_offset_minutes: i32,
}

/// `wm.health.recorder.<tenant_id>` payload (`health.recorder.json`).
#[derive(Debug, Clone, Serialize)]
pub struct RecorderHealth {
    pub schema_version: u32,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub recorder_id: Uuid,
    pub vendor: String,
    pub api: Api,
    /// ok | degraded | error | unsupported | auth_stopped | locked | unreachable
    pub status: &'static str,
    pub model: Option<String>,
    pub firmware: Option<String>,
    pub disks: Vec<DiskInfo>,
    pub storage: StorageOut,
    pub clock: ClockOut,
    pub channels: Vec<ChannelHealth>,
    pub issues: Vec<Issue>,
    pub shard: u32,
    pub polled_at: String,
    pub next_poll_at: String,
    pub at: String,
    pub trace_id: String,
}

#[derive(Debug, Default, Clone)]
struct PollState {
    fingerprint: String,
    auth_failures: u32,
    stopped: bool,
    locked_until: Option<Instant>,
    next_poll: Option<Instant>,
    next_coverage: Option<Instant>,
    coverage: HashMap<u32, (f64, Vec<GapOut>)>,
}

pub struct RecorderHub {
    cfg: Arc<Config>,
    registry: Arc<Registry>,
    publisher: Arc<Publisher>,
    metrics: Arc<Metrics>,
    client: reqwest::Client,
    guard: bool,
    clients: Mutex<HashMap<Uuid, (String, Arc<RecorderHttp>)>>,
    offsets: RwLock<HashMap<Uuid, i64>>,
    state: Mutex<HashMap<Uuid, PollState>>,
    last: RwLock<HashMap<Uuid, RecorderHealth>>,
    pace: Duration,
}

fn sev_rank(s: &str) -> u8 {
    match s {
        "critical" => 4,
        "high" => 3,
        "medium" => 2,
        "low" => 1,
        _ => 0,
    }
}

impl RecorderHub {
    pub fn new(
        cfg: Arc<Config>,
        registry: Arc<Registry>,
        publisher: Arc<Publisher>,
        metrics: Arc<Metrics>,
        guard: bool,
    ) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(cfg.recorder.http_timeout)
            .timeout(cfg.recorder.http_timeout * 2)
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("watchman-stream-gateway")
            .build()
            .unwrap_or_default();
        Self {
            cfg,
            registry,
            publisher,
            metrics,
            client,
            guard,
            clients: Mutex::new(HashMap::new()),
            offsets: RwLock::new(HashMap::new()),
            state: Mutex::new(HashMap::new()),
            last: RwLock::new(HashMap::new()),
            pace: Duration::from_millis(150),
        }
    }

    /// Faster request pacing (tests).
    pub fn with_pace(mut self, pace: Duration) -> Self {
        self.pace = pace;
        self
    }

    fn http(&self, info: &RecorderInfo) -> Arc<RecorderHttp> {
        let fp = info.fingerprint();
        let mut m = match self.clients.lock() {
            Ok(m) => m,
            Err(e) => e.into_inner(),
        };
        if let Some((f, c)) = m.get(&info.recorder_id)
            && *f == fp
        {
            return c.clone();
        }
        let c = Arc::new(
            RecorderHttp::new(
                self.client.clone(),
                &info.host,
                info.port(),
                &info.username,
                info.password.clone(),
                self.guard.then(|| self.cfg.dest_policy.clone()),
            )
            .with_pace(self.pace),
        );
        m.insert(info.recorder_id, (fp, c.clone()));
        c
    }

    /// A recorder from the full index (any shard).
    pub fn recorder(&self, id: Uuid) -> Option<RecorderInfo> {
        self.registry.recorder(id)
    }

    /// Every recorder of the full index.
    pub fn recorders_all(&self) -> Vec<RecorderInfo> {
        self.registry.recorders()
    }

    /// API client for a recorder, unless V02 stopped credentials for it
    /// (deterrence and other on-demand callers).
    pub fn api_client(&self, info: &RecorderInfo) -> Result<Arc<RecorderHttp>, RecError> {
        self.allowed(info)?;
        Ok(self.http(info))
    }

    /// Feed an on-demand call's outcome into the V02 auth bookkeeping.
    pub fn note_result(&self, info: &RecorderInfo, r: &Result<(), RecError>) {
        match r {
            Ok(()) => self.note_ok(info),
            Err(e) => self.note_error(info, e),
        }
    }

    /// Best known clock for a recorder: fresh measurement, else the DB value.
    pub fn clock(&self, info: &RecorderInfo) -> DvrClock {
        let measured = self
            .offsets
            .read()
            .ok()
            .and_then(|m| m.get(&info.recorder_id).copied());
        DvrClock {
            utc_offset_minutes: info.utc_offset_minutes,
            clock_offset_ms: measured.unwrap_or(info.stored_clock_offset_ms),
        }
    }

    pub fn last_health(&self, recorder: Uuid) -> Option<RecorderHealth> {
        self.last.read().ok()?.get(&recorder).cloned()
    }

    /// V02: may we send credentials to this recorder now?
    fn allowed(&self, info: &RecorderInfo) -> Result<(), RecError> {
        let fp = info.fingerprint();
        let mut st = self
            .state
            .lock()
            .map_err(|_| RecError::Parse("state".into()))?;
        let s = st.entry(info.recorder_id).or_default();
        if s.fingerprint != fp {
            // credentials or host changed: lift any stop
            *s = PollState {
                fingerprint: fp,
                ..Default::default()
            };
        }
        if s.stopped {
            return Err(RecError::Auth);
        }
        if s.locked_until.is_some_and(|u| Instant::now() < u) {
            return Err(RecError::Locked);
        }
        // If the RTSP side already hit V02 for this recorder's cameras, the
        // shared account must not receive more bad logins from the API side.
        let rtsp_auth_stopped = info.channels.iter().any(|(_, cam)| {
            self.registry
                .get(*cam)
                .is_some_and(|h| h.runtime.status().state == CameraState::AuthFailed)
        });
        if rtsp_auth_stopped {
            return Err(RecError::Auth);
        }
        Ok(())
    }

    fn note_error(&self, info: &RecorderInfo, e: &RecError) {
        let Ok(mut st) = self.state.lock() else {
            return;
        };
        let s = st.entry(info.recorder_id).or_default();
        match e {
            RecError::Auth => {
                s.auth_failures += 1;
                if s.auth_failures >= self.cfg.recorder.auth_failure_limit {
                    s.stopped = true;
                    tracing::error!(
                        recorder_id = %info.recorder_id, tenant_id = %info.tenant_id,
                        "recorder API rejected credentials; polling stopped until the config changes (V02)"
                    );
                }
            }
            RecError::Locked => {
                s.locked_until = Some(Instant::now() + self.cfg.recorder.lockout_backoff);
                tracing::error!(recorder_id = %info.recorder_id, "recorder account appears locked; backing off (V02)");
            }
            _ => {}
        }
        self.metrics
            .ext
            .recorder_poll_stopped
            .with_label_values(&[&info.tenant_id.to_string(), &info.recorder_id.to_string()])
            .set(i64::from(
                s.stopped || s.locked_until.is_some_and(|u| Instant::now() < u),
            ));
    }

    fn note_ok(&self, info: &RecorderInfo) {
        if let Ok(mut st) = self.state.lock() {
            let s = st.entry(info.recorder_id).or_default();
            s.auth_failures = 0;
        }
    }

    fn count(&self, api: Api, r: &Result<impl Sized, RecError>) {
        let status = match r {
            Ok(_) => "ok",
            Err(e) => e.label(),
        };
        self.metrics
            .ext
            .recorder_api_requests
            .with_label_values(&[api.as_str(), status])
            .inc();
    }

    /// Search the recorder for recordings of `channels` in [from, to].
    pub async fn search(
        &self,
        info: &RecorderInfo,
        channels: &[u32],
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<Vec<RecSpan>, RecError> {
        self.allowed(info)?;
        let http = self.http(info);
        let clock = self.clock(info);
        let api = info.api();
        let res = match api {
            Api::HikvisionIsapi => {
                vendors::hik_search(
                    &http,
                    &clock,
                    channels,
                    from,
                    to,
                    self.cfg.playback.hikvision_times_are_local,
                )
                .await
            }
            Api::DahuaCgi => vendors::dahua_search(&http, &clock, channels, from, to).await,
            Api::Onvif => {
                let o = Onvif {
                    http: &http,
                    user: &info.username,
                    pass: info.password.expose(),
                };
                o.recordings(&clock).await.map(|recs| {
                    // ONVIF gives earliest/latest per recording only (no gap
                    // detail); recordings are mapped to channels by order.
                    recs.into_iter()
                        .enumerate()
                        .filter_map(|(i, r)| {
                            let ch = u32::try_from(i + 1).ok()?;
                            (channels.contains(&ch)).then_some(RecSpan {
                                channel: ch,
                                start: r.earliest?.max(from),
                                end: r.latest?.min(to),
                            })
                        })
                        .filter(|s| s.end > s.start)
                        .collect()
                })
            }
            Api::None => Err(RecError::Unsupported),
        };
        self.count(api, &res);
        match &res {
            Ok(_) => self.note_ok(info),
            Err(e) => self.note_error(info, e),
        }
        res
    }

    /// One health poll (also used by tests directly).
    #[allow(clippy::too_many_lines)]
    pub async fn poll(&self, info: &RecorderInfo, with_coverage: bool) -> RecorderHealth {
        let api = info.api();
        let now = Utc::now();
        let mut issues: Vec<Issue> = Vec::new();
        let mut model = None;
        let mut firmware = None;
        let mut disks: Vec<DiskInfo> = Vec::new();
        let mut dvr_time: Option<DateTime<Utc>> = None;
        let mut time_mode = None;
        let mut recording: HashMap<u32, (bool, Option<DateTime<Utc>>)> = HashMap::new();
        let mut status: &'static str = "ok";
        let channels: Vec<u32> = info.channels.iter().map(|c| c.0).collect();

        let gate = self.allowed(info);
        let mut fatal: Option<RecError> = gate.err();
        if fatal.is_none() && api != Api::None {
            let http = self.http(info);
            let t0 = Utc::now();
            let step: Result<(), RecError> = async {
                match api {
                    Api::HikvisionIsapi => {
                        let r = http.get("/ISAPI/System/deviceInfo").await?;
                        vendors::check_status(r.status)?;
                        (model, firmware) = vendors::hik_parse_device(&r.body);
                        let r = http.get("/ISAPI/System/time").await?;
                        let t1 = Utc::now();
                        if r.status == 200 {
                            let (t, m) = vendors::hik_parse_time(&r.body)?;
                            dvr_time = Some(t);
                            time_mode = m;
                            let mid = t0 + (t1 - t0) / 2;
                            self.set_offset(info, (t - mid).num_milliseconds());
                        }
                        let r = http.get("/ISAPI/ContentMgmt/Storage").await?;
                        vendors::check_status(r.status)?;
                        disks = vendors::hik_parse_storage(&r.body)?;
                    }
                    Api::DahuaCgi => {
                        let r = http
                            .get("/cgi-bin/magicBox.cgi?action=getDeviceType")
                            .await?;
                        vendors::check_status(r.status)?;
                        model = vendors::kv_lines(&r.body)
                            .into_iter()
                            .find(|(k, _)| k == "type")
                            .map(|(_, v)| v);
                        let r = http
                            .get("/cgi-bin/magicBox.cgi?action=getSoftwareVersion")
                            .await?;
                        firmware = vendors::kv_lines(&r.body)
                            .into_iter()
                            .find(|(k, _)| k == "version")
                            .map(|(_, v)| v);
                        let r = http
                            .get("/cgi-bin/global.cgi?action=getCurrentTime")
                            .await?;
                        let t1 = Utc::now();
                        if r.status == 200 {
                            let t = vendors::dahua_parse_time(&r.body, &self.clock(info))?;
                            dvr_time = Some(t);
                            let mid = t0 + (t1 - t0) / 2;
                            self.set_offset(info, (t - mid).num_milliseconds());
                        }
                        let r = http
                            .get("/cgi-bin/storageDevice.cgi?action=getDeviceAllInfo")
                            .await?;
                        vendors::check_status(r.status)?;
                        disks = vendors::dahua_parse_storage(&r.body)?;
                    }
                    Api::Onvif => {
                        let o = Onvif {
                            http: &http,
                            user: &info.username,
                            pass: info.password.expose(),
                        };
                        let t = o.system_time().await?;
                        let t1 = Utc::now();
                        dvr_time = Some(t);
                        self.set_offset(info, (t - (t0 + (t1 - t0) / 2)).num_milliseconds());
                        (model, firmware) = o.device_info().await?;
                    }
                    Api::None => {}
                }
                Ok(())
            }
            .await;
            self.count(api, &step);
            if let Err(e) = step {
                self.note_error(info, &e);
                fatal = Some(e);
            }
        }
        // recording on/off per channel from a search over the lookback window
        if fatal.is_none() && api != Api::None {
            let lookback = chrono::Duration::from_std(self.cfg.recorder.recording_lookback)
                .unwrap_or_else(|_| chrono::Duration::minutes(15));
            match self.search(info, &channels, now - lookback, now).await {
                Ok(spans) => {
                    // a channel records if its newest recording ends within 5 min
                    let tolerance = chrono::Duration::minutes(5);
                    for ch in &channels {
                        let last = spans
                            .iter()
                            .filter(|s| s.channel == *ch)
                            .map(|s| s.end)
                            .max();
                        recording.insert(*ch, (last.is_some_and(|l| now - l <= tolerance), last));
                    }
                }
                Err(RecError::Unsupported) => {}
                Err(e) => fatal = Some(e),
            }
        }
        // daily coverage (hourly by default)
        if fatal.is_none() && with_coverage && api != Api::None && api != Api::Onvif {
            let from = now - chrono::Duration::hours(24);
            if let Ok(spans) = self.search(info, &channels, from, now).await {
                let mut cov = HashMap::new();
                for ch in &channels {
                    let merged = merge_spans(
                        spans
                            .iter()
                            .filter(|s| s.channel == *ch)
                            .map(|s| (s.start, s.end)),
                        from,
                        now,
                    );
                    let (gaps, ratio) =
                        gaps_and_coverage(&merged, from, now, chrono::Duration::seconds(60));
                    let mut g: Vec<GapOut> = gaps
                        .into_iter()
                        .map(|(s, e)| GapOut {
                            start: rfc3339_ms(s),
                            end: rfc3339_ms(e),
                        })
                        .collect();
                    g.truncate(20);
                    cov.insert(*ch, ((ratio * 1000.0).round() / 1000.0, g));
                }
                if let Ok(mut st) = self.state.lock() {
                    st.entry(info.recorder_id).or_default().coverage = cov;
                }
            }
        }
        let coverage = self
            .state
            .lock()
            .ok()
            .and_then(|s| s.get(&info.recorder_id).map(|p| p.coverage.clone()))
            .unwrap_or_default();

        // ---- issues ----
        match &fatal {
            Some(RecError::Auth) => {
                status = "auth_stopped";
                issues.push(Issue {
                    code: "api_auth_failed",
                    rule_id: "platform.health.recorder_auth_failed",
                    severity: "high",
                    channel: None,
                    camera_id: None,
                    detail: "Recorder rejected the WatchMAN login; health polling stopped to avoid locking the DVR account. Check the recorder password.".into(),
                });
            }
            Some(RecError::Locked) => {
                status = "locked";
                issues.push(Issue {
                    code: "account_locked",
                    rule_id: "platform.health.recorder_auth_failed",
                    severity: "critical",
                    channel: None,
                    camera_id: None,
                    detail: "Recorder reports the account is locked".into(),
                });
            }
            Some(RecError::Unreachable(d) | RecError::Blocked(d)) => {
                status = "unreachable";
                issues.push(Issue {
                    code: "unreachable",
                    rule_id: "platform.health.recorder_unreachable",
                    severity: "medium",
                    channel: None,
                    camera_id: None,
                    detail: d.chars().take(200).collect(),
                });
            }
            Some(RecError::Unsupported) => status = "unsupported",
            Some(e) => {
                status = "error";
                issues.push(Issue {
                    code: "api_error",
                    rule_id: "platform.health.recorder_unreachable",
                    severity: "low",
                    channel: None,
                    camera_id: None,
                    detail: e.to_string(),
                });
            }
            None if api == Api::None => {
                status = "unsupported";
            }
            None => {}
        }
        if status == "unsupported" {
            issues.push(Issue {
                code: "unsupported",
                rule_id: "platform.health.recorder_unsupported",
                severity: "info",
                channel: None,
                camera_id: None,
                detail: format!(
                    "No health API for vendor {}; only stream liveness is monitored",
                    info.vendor
                ),
            });
        }
        if fatal.is_none() && api != Api::None && api != Api::Onvif && disks.is_empty() {
            issues.push(Issue {
                code: "hdd_missing",
                rule_id: "platform.health.hdd_error",
                severity: "high",
                channel: None,
                camera_id: None,
                detail: "Recorder reports no hard disk".into(),
            });
        }
        for d in &disks {
            let code = match d.status {
                DiskStatus::Ok | DiskStatus::Maintenance => continue,
                DiskStatus::Error => "hdd_error",
                DiskStatus::Unformatted => "hdd_unformatted",
                DiskStatus::Missing => "hdd_missing",
            };
            issues.push(Issue {
                code,
                rule_id: "platform.health.hdd_error",
                severity: "high",
                channel: None,
                camera_id: None,
                detail: format!("disk {} status '{}'", d.id, d.raw_status),
            });
        }
        let offset = self
            .offsets
            .read()
            .ok()
            .and_then(|m| m.get(&info.recorder_id).copied())
            .filter(|_| dvr_time.is_some());
        if let Some(o) = offset
            && o.unsigned_abs() > self.cfg.recorder.clock_drift_alert.as_millis() as u64
        {
            issues.push(Issue {
                code: "clock_drift",
                rule_id: "platform.health.clock_drift",
                severity: "medium",
                channel: None,
                camera_id: None,
                detail: format!("Recorder clock is off by {} s", o / 1000),
            });
        }
        let mut channel_out = Vec::new();
        for (ch, cam) in &info.channels {
            let rec = recording.get(ch);
            let stream_state = self.registry.get(*cam).map(|h| h.runtime.status().state);
            if let Some((false, last)) = rec {
                issues.push(Issue {
                    code: "recording_stopped",
                    rule_id: "platform.health.recording_stopped",
                    severity: "high",
                    channel: Some(*ch),
                    camera_id: Some(*cam),
                    detail: match last {
                        Some(l) => format!("No recording since {}", rfc3339_ms(*l)),
                        None => "No recording in the lookback window".into(),
                    },
                });
            }
            let cov = coverage.get(ch);
            if let Some((ratio, _)) = cov
                && *ratio < 0.9
            {
                issues.push(Issue {
                    code: "recording_gap",
                    rule_id: "platform.health.recording_gap",
                    severity: "medium",
                    channel: Some(*ch),
                    camera_id: Some(*cam),
                    detail: format!("24 h recording coverage {:.0}%", ratio * 100.0),
                });
            }
            channel_out.push(ChannelHealth {
                channel: *ch,
                camera_id: *cam,
                recording: rec.map(|r| r.0),
                last_recording_end: rec.and_then(|r| r.1).map(rfc3339_ms),
                coverage_24h_ratio: cov.map(|c| c.0),
                gaps_24h: cov.map(|c| c.1.clone()).unwrap_or_default(),
                stream_state,
            });
        }
        if status == "ok" && issues.iter().any(|i| sev_rank(i.severity) >= 2) {
            status = "degraded";
        }
        let cap: Option<u64> = disks.iter().map(|d| d.capacity_bytes).sum();
        let free: Option<u64> = disks.iter().map(|d| d.free_bytes).sum();
        let free_ratio = match (cap, free) {
            (Some(c), Some(f)) if c > 0 => Some(((f as f64 / c as f64) * 1000.0).round() / 1000.0),
            _ => None,
        };
        let labels = [info.tenant_id.to_string(), info.recorder_id.to_string()];
        let lv = [labels[0].as_str(), labels[1].as_str()];
        if let Some(r) = free_ratio {
            self.metrics
                .ext
                .recorder_hdd_free_ratio
                .with_label_values(&lv)
                .set(r);
        }
        if let Some(o) = offset {
            self.metrics
                .ext
                .recorder_clock_offset_seconds
                .with_label_values(&lv)
                .set(o as f64 / 1000.0);
        }
        self.metrics
            .ext
            .recorder_channels_recording
            .with_label_values(&lv)
            .set(recording.values().filter(|r| r.0).count() as i64);
        self.metrics
            .ext
            .recorder_polls
            .with_label_values(&[api.as_str(), status])
            .inc();
        let next =
            now + chrono::Duration::from_std(self.cfg.recorder.poll_interval).unwrap_or_default();
        RecorderHealth {
            schema_version: 1,
            tenant_id: info.tenant_id,
            site_id: info.site_id,
            recorder_id: info.recorder_id,
            vendor: info.vendor.to_string(),
            api,
            status,
            model,
            firmware,
            disks,
            storage: StorageOut {
                capacity_bytes: cap,
                free_bytes: free,
                free_ratio,
            },
            clock: ClockOut {
                dvr_time: dvr_time.map(rfc3339_ms),
                offset_ms: offset,
                time_mode,
                utc_offset_minutes: info.utc_offset_minutes,
            },
            channels: channel_out,
            issues,
            shard: self.cfg.shard.index,
            polled_at: rfc3339_ms(now),
            next_poll_at: rfc3339_ms(next),
            at: rfc3339_ms(Utc::now()),
            trace_id: crate::telemetry::new_trace_id(),
        }
    }

    fn set_offset(&self, info: &RecorderInfo, ms: i64) {
        if let Ok(mut m) = self.offsets.write() {
            m.insert(info.recorder_id, ms);
        }
    }

    pub async fn publish(&self, h: &RecorderHealth) {
        if let Ok(mut m) = self.last.write() {
            m.insert(h.recorder_id, h.clone());
        }
        let (_, headers) = crate::telemetry::trace_headers();
        if let Ok(payload) = serde_json::to_vec(h) {
            self.publisher
                .publish(OutboundMessage {
                    subject: format!("wm.health.recorder.{}", h.tenant_id),
                    payload: Bytes::from(payload),
                    msg_id: Some(Uuid::now_v7().to_string()),
                    headers,
                })
                .await;
        }
    }

    /// Recorders this shard owns (R9 semantics on the recorder id).
    pub fn owned(&self) -> Vec<RecorderInfo> {
        let shard = self.cfg.shard;
        self.registry
            .recorders()
            .into_iter()
            .filter(|r| shard.owns(&r.recorder_id))
            .collect()
    }

    pub async fn run(self: Arc<Self>, cancel: CancellationToken) {
        if !self.cfg.recorder.poll_enabled {
            return;
        }
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                () = cancel.cancelled() => return,
                _ = tick.tick() => {}
            }
            let now = Instant::now();
            for info in self.owned() {
                let (due, coverage) = {
                    let Ok(mut st) = self.state.lock() else {
                        continue;
                    };
                    let s = st.entry(info.recorder_id).or_default();
                    // first poll spread over 0..60 s to avoid a thundering herd
                    let jitter = Duration::from_millis(rand::random::<u64>() % 60_000);
                    let next = *s.next_poll.get_or_insert(now + jitter);
                    let cov_due = s.next_coverage.is_none_or(|c| now >= c);
                    (now >= next, cov_due)
                };
                if !due {
                    continue;
                }
                let h = self.poll(&info, coverage).await;
                if let Ok(mut st) = self.state.lock() {
                    let s = st.entry(info.recorder_id).or_default();
                    let j = Duration::from_millis(rand::random::<u64>() % 10_000);
                    s.next_poll = Some(Instant::now() + self.cfg.recorder.poll_interval + j);
                    if coverage {
                        s.next_coverage =
                            Some(Instant::now() + self.cfg.recorder.coverage_interval);
                    }
                }
                self.publish(&h).await;
                if cancel.is_cancelled() {
                    return;
                }
            }
        }
    }
}
