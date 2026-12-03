//! Site uplink meter and budget mode (BL-21).
//!
//! Every byte this shard pulls from a site (ring-buffer segments of the sub
//! and main streams, DVR playback, snapshot polls) is attributed to the site.
//! Usage is kept per site-local day and month, persisted under
//! `$WM_DATA_DIR/bandwidth/state.json`, and compared with the site budget.
//! The resulting degrade floor (0 normal, 1 low fps + no main stream,
//! 2 keyframe-only decode, 3 snapshot polling) is applied to every camera of
//! the site through [`CameraRuntime::set_budget_level`]. Panic/lockdown lifts
//! the floor. Reports go to `wm.health.bandwidth.<tenant_id>`.
//!
//! Multi-shard sites: each shard meters only its own cameras and reports with
//! `shard`/`shard_count`; the gateway sums. Budgets are scaled by
//! `owned_cameras / total_cameras` when the gateway sends `total_cameras`.

use crate::bus::{OutboundMessage, Publisher};
use crate::camera::{StreamQuality, tz_offset_minutes};
use crate::config::Config;
use crate::emergency::EmergencyState;
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::runtime::rfc3339_ms;
use bytes::Bytes;
use chrono::{DateTime, Datelike, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BudgetMode {
    /// Step down automatically as the budget is consumed.
    #[default]
    Auto,
    /// Never degrade for budget reasons.
    Normal,
    /// Always level 1: analysis substream at low fps, no main stream.
    Saver,
    /// Always level 3: snapshot polling (keyframes), clips only from the DVR.
    EventOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SiteBudget {
    pub tenant_id: Uuid,
    pub daily_bytes: u64,
    pub monthly_bytes: u64,
    pub mode: BudgetMode,
    pub total_cameras: Option<u32>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct SiteUsage {
    pub tenant_id: Uuid,
    pub day: String,
    pub month: String,
    pub day_bytes: u64,
    pub month_bytes: u64,
    pub level: u8,
    /// Month key for which the 80 % warning was already sent.
    pub warned_month: Option<String>,
    /// Period keys for which "exceeded" was already sent.
    pub exceeded_day: Option<String>,
    pub exceeded_month: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct Persisted {
    budgets: HashMap<Uuid, SiteBudget>,
    usage: HashMap<Uuid, SiteUsage>,
}

/// `PUT /v1/sites/{site_id}/bandwidth-budget` body.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BudgetRequest {
    pub tenant_id: Uuid,
    #[serde(default)]
    pub daily_mb: Option<u64>,
    #[serde(default)]
    pub monthly_mb: Option<u64>,
    #[serde(default)]
    pub mode: Option<BudgetMode>,
    #[serde(default)]
    pub total_cameras: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BudgetOut {
    pub daily_bytes: u64,
    pub monthly_bytes: u64,
    pub mode: BudgetMode,
    /// Fraction of the site budget enforced by this shard.
    pub share: f64,
}

/// `wm.health.bandwidth.<tenant_id>` payload and HTTP view.
#[derive(Debug, Clone, Serialize)]
pub struct BandwidthReport {
    pub schema_version: u32,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub shard: u32,
    pub shard_count: u32,
    pub cameras: usize,
    pub uplink_kbps: f64,
    pub day: String,
    pub month: String,
    pub day_bytes: u64,
    pub month_bytes: u64,
    pub projected_month_bytes: u64,
    pub budget: BudgetOut,
    pub usage_ratio: Option<f64>,
    /// Degrade floor applied to the site's cameras (0..=3).
    pub level: u8,
    pub level_reason: &'static str,
    /// Events in this report: budget_80, budget_exceeded, step_down, step_up.
    pub events: Vec<&'static str>,
    pub at: String,
    pub trace_id: String,
}

/// Pure level selection (unit-tested).
pub fn level_for(
    mode: BudgetMode,
    ratio: Option<f64>,
    steps: [f64; 3],
    emergency: bool,
) -> (u8, &'static str) {
    if emergency {
        return (0, "emergency_override");
    }
    match mode {
        BudgetMode::Normal => (0, "mode_normal"),
        BudgetMode::Saver => (1, "mode_saver"),
        BudgetMode::EventOnly => (3, "mode_event_only"),
        BudgetMode::Auto => match ratio {
            None => (0, "no_budget"),
            Some(r) => {
                let l = steps.iter().filter(|s| r >= **s).count() as u8;
                (
                    l,
                    if l == 0 {
                        "within_budget"
                    } else {
                        "budget_auto"
                    },
                )
            }
        },
    }
}

fn local_keys(now: DateTime<Utc>, offset_min: i32) -> (String, String, f64) {
    let local = now + chrono::Duration::minutes(i64::from(offset_min));
    let day = local.format("%Y-%m-%d").to_string();
    let month = local.format("%Y-%m").to_string();
    let days_in_month = {
        let (y, m) = (local.year(), local.month());
        let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
        chrono::NaiveDate::from_ymd_opt(ny, nm, 1)
            .and_then(|n| Some((n - chrono::NaiveDate::from_ymd_opt(y, m, 1)?).num_days()))
            .unwrap_or(30)
    };
    let elapsed =
        f64::from(local.day0()) + f64::from(local.num_seconds_from_midnight_compat()) / 86_400.0;
    (
        day,
        month,
        (elapsed / days_in_month as f64).clamp(1.0 / 720.0, 1.0),
    )
}

trait SecsFromMidnight {
    fn num_seconds_from_midnight_compat(&self) -> u32;
}
impl SecsFromMidnight for DateTime<Utc> {
    fn num_seconds_from_midnight_compat(&self) -> u32 {
        use chrono::Timelike;
        self.num_seconds_from_midnight()
    }
}

pub struct BandwidthManager {
    cfg: Arc<Config>,
    registry: Arc<Registry>,
    publisher: Arc<Publisher>,
    metrics: Arc<Metrics>,
    emergency: Arc<EmergencyState>,
    state: Mutex<Persisted>,
    last_bytes: Mutex<HashMap<Uuid, u64>>,
    extra: Mutex<HashMap<(Uuid, Uuid), u64>>,
    rates: Mutex<HashMap<Uuid, f64>>,
    last_sample: Mutex<Option<Instant>>,
    last_report: Mutex<Option<Instant>>,
    path: PathBuf,
}

impl BandwidthManager {
    pub fn new(
        cfg: Arc<Config>,
        registry: Arc<Registry>,
        publisher: Arc<Publisher>,
        metrics: Arc<Metrics>,
        emergency: Arc<EmergencyState>,
    ) -> Self {
        let path = cfg.data_dir.join("bandwidth").join("state.json");
        let state = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Persisted>(&b).ok())
            .unwrap_or_default();
        Self {
            cfg,
            registry,
            publisher,
            metrics,
            emergency,
            state: Mutex::new(state),
            last_bytes: Mutex::new(HashMap::new()),
            extra: Mutex::new(HashMap::new()),
            rates: Mutex::new(HashMap::new()),
            last_sample: Mutex::new(None),
            last_report: Mutex::new(None),
            path,
        }
    }

    /// Attribute bytes pulled outside the ring buffer (DVR playback, polls).
    pub fn add_bytes(&self, tenant: Uuid, site: Uuid, n: u64) {
        if let Ok(mut e) = self.extra.lock() {
            *e.entry((tenant, site)).or_default() += n;
        }
    }

    pub fn set_budget(&self, site: Uuid, req: &BudgetRequest) -> Result<(), String> {
        for v in [req.daily_mb, req.monthly_mb].into_iter().flatten() {
            if v > 100_000_000 {
                return Err("budget too large".into());
            }
        }
        if req.total_cameras.is_some_and(|n| n == 0 || n > 10_000) {
            return Err("total_cameras must be 1..=10000".into());
        }
        let Ok(mut st) = self.state.lock() else {
            return Err("state unavailable".into());
        };
        let prev = st.budgets.get(&site).cloned();
        let b = SiteBudget {
            tenant_id: req.tenant_id,
            daily_bytes: req
                .daily_mb
                .map(|m| m * 1024 * 1024)
                .or(prev.as_ref().map(|p| p.daily_bytes))
                .unwrap_or(self.cfg.bandwidth.default_daily_bytes),
            monthly_bytes: req
                .monthly_mb
                .map(|m| m * 1024 * 1024)
                .or(prev.as_ref().map(|p| p.monthly_bytes))
                .unwrap_or(self.cfg.bandwidth.default_monthly_bytes),
            mode: req
                .mode
                .or(prev.as_ref().map(|p| p.mode))
                .unwrap_or_default(),
            total_cameras: req.total_cameras.or(prev.and_then(|p| p.total_cameras)),
            updated_at: Utc::now(),
        };
        st.budgets.insert(site, b);
        drop(st);
        self.persist();
        Ok(())
    }

    fn site_cameras(&self) -> HashMap<Uuid, (Uuid, Vec<Arc<crate::supervisor::CameraHandle>>)> {
        let mut m: HashMap<Uuid, (Uuid, Vec<_>)> = HashMap::new();
        for h in self.registry.all() {
            m.entry(h.runtime.site_id)
                .or_insert_with(|| (h.runtime.tenant_id, Vec::new()))
                .1
                .push(h);
        }
        m
    }

    /// Sample counters, update usage, apply levels. Returns reports with events.
    pub fn sample(&self, now: DateTime<Utc>) -> Vec<BandwidthReport> {
        let elapsed = {
            let mut l = match self.last_sample.lock() {
                Ok(l) => l,
                Err(e) => e.into_inner(),
            };
            let e = l.map(|t| t.elapsed().as_secs_f64()).unwrap_or(0.0);
            *l = Some(Instant::now());
            e
        };
        let sites = self.site_cameras();
        let mut deltas: HashMap<Uuid, u64> = HashMap::new();
        if let Ok(mut last) = self.last_bytes.lock() {
            for (site, (_, hs)) in &sites {
                for h in hs {
                    let rt = &h.runtime;
                    let [t, c] = rt.labels();
                    let total: u64 = [StreamQuality::Sub, StreamQuality::Main]
                        .iter()
                        .map(|q| {
                            self.metrics
                                .camera_bytes
                                .with_label_values(&[t, c, q.as_str()])
                                .get()
                        })
                        .sum();
                    let prev = last.insert(rt.id, total);
                    let d = prev.map_or(0, |p| total.saturating_sub(p));
                    *deltas.entry(*site).or_default() += d;
                }
            }
            let live: std::collections::HashSet<Uuid> = sites
                .values()
                .flat_map(|(_, hs)| hs.iter().map(|h| h.runtime.id))
                .collect();
            last.retain(|k, _| live.contains(k));
        }
        if let Ok(mut e) = self.extra.lock() {
            for ((_, site), n) in e.drain() {
                *deltas.entry(site).or_default() += n;
            }
        }
        let mut reports = Vec::new();
        let Ok(mut st) = self.state.lock() else {
            return reports;
        };
        for (site, (tenant, hs)) in &sites {
            let tz = hs
                .first()
                .map(|h| {
                    tz_offset_minutes(
                        h.config().ext.site_timezone.as_deref(),
                        self.cfg.recorder.default_utc_offset_minutes,
                    )
                })
                .unwrap_or(self.cfg.recorder.default_utc_offset_minutes);
            let (day, month, month_frac) = local_keys(now, tz);
            let delta = deltas.get(site).copied().unwrap_or(0);
            let kbps = if elapsed > 0.5 {
                delta as f64 * 8.0 / 1000.0 / elapsed
            } else {
                0.0
            };
            if let Ok(mut r) = self.rates.lock() {
                r.insert(*site, kbps);
            }
            let budget = st.budgets.get(site).cloned();
            let u = st.usage.entry(*site).or_insert_with(|| SiteUsage {
                tenant_id: *tenant,
                day: day.clone(),
                month: month.clone(),
                ..Default::default()
            });
            u.tenant_id = *tenant;
            if u.day != day {
                u.day.clone_from(&day);
                u.day_bytes = 0;
            }
            if u.month != month {
                u.month.clone_from(&month);
                u.month_bytes = 0;
            }
            u.day_bytes += delta;
            u.month_bytes += delta;
            let (ls, ss) = (tenant.to_string(), site.to_string());
            self.metrics
                .ext
                .bandwidth_site_bytes
                .with_label_values(&[&ls, &ss])
                .inc_by(delta);
            self.metrics
                .ext
                .bandwidth_site_kbps
                .with_label_values(&[&ls, &ss])
                .set(kbps);
            let share = match budget.as_ref().and_then(|b| b.total_cameras) {
                Some(total) => (hs.len() as f64 / f64::from(total)).clamp(0.01, 1.0),
                None => 1.0,
            };
            let (daily, monthly, mode) = budget.as_ref().map_or(
                (
                    self.cfg.bandwidth.default_daily_bytes,
                    self.cfg.bandwidth.default_monthly_bytes,
                    BudgetMode::Auto,
                ),
                |b| (b.daily_bytes, b.monthly_bytes, b.mode),
            );
            let ratio_of =
                |used: u64, cap: u64| (cap > 0).then(|| used as f64 / (cap as f64 * share));
            let day_ratio = ratio_of(u.day_bytes, daily);
            let month_ratio = ratio_of(u.month_bytes, monthly);
            let ratio = match (day_ratio, month_ratio) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (a, b) => a.or(b),
            };
            let emergency = hs.iter().any(|h| {
                self.emergency.is_critical(
                    h.runtime.tenant_id,
                    h.runtime.site_id,
                    h.runtime.id,
                    now,
                )
            });
            let (level, reason) = level_for(mode, ratio, self.cfg.bandwidth.step_ratios, emergency);
            let mut events = Vec::new();
            if level > u.level {
                events.push("step_down");
            } else if level < u.level {
                events.push("step_up");
            }
            u.level = level;
            let warn_at = self.cfg.bandwidth.step_ratios[0];
            if month_ratio.is_some_and(|r| r >= warn_at)
                && u.warned_month.as_deref() != Some(&month)
            {
                u.warned_month = Some(month.clone());
                events.push("budget_80");
            }
            if month_ratio.is_some_and(|r| r >= 1.0) && u.exceeded_month.as_deref() != Some(&month)
            {
                u.exceeded_month = Some(month.clone());
                events.push("budget_exceeded");
            } else if day_ratio.is_some_and(|r| r >= 1.0) && u.exceeded_day.as_deref() != Some(&day)
            {
                u.exceeded_day = Some(day.clone());
                events.push("budget_exceeded");
            }
            for h in hs {
                if h.runtime.set_budget_level(level) {
                    tracing::warn!(camera_id = %h.runtime.id, site_id = %site, level, reason, "bandwidth budget level applied (BL-21)");
                }
            }
            for e in &events {
                self.metrics
                    .ext
                    .bandwidth_events
                    .with_label_values(&[e])
                    .inc();
            }
            self.metrics
                .ext
                .bandwidth_budget_level
                .with_label_values(&[&ls, &ss])
                .set(i64::from(level));
            if let Some(r) = ratio {
                self.metrics
                    .ext
                    .bandwidth_budget_ratio
                    .with_label_values(&[&ls, &ss])
                    .set(r);
            }
            reports.push(BandwidthReport {
                schema_version: 1,
                tenant_id: *tenant,
                site_id: *site,
                shard: self.cfg.shard.index,
                shard_count: self.cfg.shard.count,
                cameras: hs.len(),
                uplink_kbps: (kbps * 10.0).round() / 10.0,
                day: u.day.clone(),
                month: u.month.clone(),
                day_bytes: u.day_bytes,
                month_bytes: u.month_bytes,
                projected_month_bytes: (u.month_bytes as f64 / month_frac) as u64,
                budget: BudgetOut {
                    daily_bytes: daily,
                    monthly_bytes: monthly,
                    mode,
                    share: (share * 1000.0).round() / 1000.0,
                },
                usage_ratio: ratio.map(|r| (r * 1000.0).round() / 1000.0),
                level,
                level_reason: reason,
                events,
                at: rfc3339_ms(now),
                trace_id: crate::telemetry::new_trace_id(),
            });
        }
        reports
    }

    pub fn report(&self, site: Uuid) -> Option<BandwidthReport> {
        self.sample_view().into_iter().find(|r| r.site_id == site)
    }

    /// Current view without advancing counters (HTTP).
    pub fn sample_view(&self) -> Vec<BandwidthReport> {
        let rates = self.rates.lock().map(|r| r.clone()).unwrap_or_default();
        let sites = self.site_cameras();
        let Ok(st) = self.state.lock() else {
            return Vec::new();
        };
        let now = Utc::now();
        sites
            .iter()
            .map(|(site, (tenant, hs))| {
                let u = st.usage.get(site).cloned().unwrap_or_default();
                let b = st.budgets.get(site);
                let share = b
                    .and_then(|b| b.total_cameras)
                    .map_or(1.0, |t| (hs.len() as f64 / f64::from(t)).clamp(0.01, 1.0));
                let (daily, monthly, mode) = b.map_or(
                    (
                        self.cfg.bandwidth.default_daily_bytes,
                        self.cfg.bandwidth.default_monthly_bytes,
                        BudgetMode::Auto,
                    ),
                    |b| (b.daily_bytes, b.monthly_bytes, b.mode),
                );
                let tz = self.cfg.recorder.default_utc_offset_minutes;
                let (_, _, frac) = local_keys(now, tz);
                let ratio = [(u.day_bytes, daily), (u.month_bytes, monthly)]
                    .iter()
                    .filter(|(_, c)| *c > 0)
                    .map(|(used, cap)| *used as f64 / (*cap as f64 * share))
                    .fold(None, |a: Option<f64>, r| Some(a.map_or(r, |a| a.max(r))));
                BandwidthReport {
                    schema_version: 1,
                    tenant_id: *tenant,
                    site_id: *site,
                    shard: self.cfg.shard.index,
                    shard_count: self.cfg.shard.count,
                    cameras: hs.len(),
                    uplink_kbps: (rates.get(site).copied().unwrap_or(0.0) * 10.0).round() / 10.0,
                    day: u.day.clone(),
                    month: u.month.clone(),
                    day_bytes: u.day_bytes,
                    month_bytes: u.month_bytes,
                    projected_month_bytes: (u.month_bytes as f64 / frac) as u64,
                    budget: BudgetOut {
                        daily_bytes: daily,
                        monthly_bytes: monthly,
                        mode,
                        share,
                    },
                    usage_ratio: ratio.map(|r| (r * 1000.0).round() / 1000.0),
                    level: u.level,
                    level_reason: "current",
                    events: Vec::new(),
                    at: rfc3339_ms(now),
                    trace_id: crate::telemetry::new_trace_id(),
                }
            })
            .collect()
    }

    fn persist(&self) {
        let Ok(st) = self.state.lock() else { return };
        let Ok(bytes) = serde_json::to_vec(&*st) else {
            return;
        };
        drop(st);
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let tmp = self.path.with_extension("json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(&tmp, &self.path);
        }
    }

    async fn publish(&self, r: &BandwidthReport) {
        let (_, headers) = crate::telemetry::trace_headers();
        if let Ok(payload) = serde_json::to_vec(r) {
            self.publisher
                .publish(OutboundMessage {
                    subject: format!("wm.health.bandwidth.{}", r.tenant_id),
                    payload: Bytes::from(payload),
                    msg_id: Some(Uuid::now_v7().to_string()),
                    headers,
                })
                .await;
        }
    }

    /// One cycle: sample, publish events now, periodic reports on schedule.
    pub async fn tick(&self) {
        let reports = self.sample(Utc::now());
        let periodic = {
            let mut l = match self.last_report.lock() {
                Ok(l) => l,
                Err(e) => e.into_inner(),
            };
            let due = l.is_none_or(|t| t.elapsed() >= self.cfg.bandwidth.report_interval);
            if due {
                *l = Some(Instant::now());
            }
            due
        };
        for r in &reports {
            if periodic || !r.events.is_empty() {
                self.publish(r).await;
            }
        }
        if periodic {
            self.persist();
        }
    }

    pub async fn run(self: Arc<Self>, cancel: CancellationToken) {
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                () = cancel.cancelled() => {
                    self.persist();
                    return;
                }
                _ = tick.tick() => self.tick().await,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_BL21_level_selection() {
        let steps = [0.8, 0.9, 1.0];
        assert_eq!(level_for(BudgetMode::Auto, None, steps, false).0, 0);
        assert_eq!(level_for(BudgetMode::Auto, Some(0.5), steps, false).0, 0);
        assert_eq!(level_for(BudgetMode::Auto, Some(0.85), steps, false).0, 1);
        assert_eq!(level_for(BudgetMode::Auto, Some(0.95), steps, false).0, 2);
        assert_eq!(level_for(BudgetMode::Auto, Some(1.2), steps, false).0, 3);
        assert_eq!(
            level_for(BudgetMode::Auto, Some(1.2), steps, true),
            (0, "emergency_override")
        );
        assert_eq!(level_for(BudgetMode::Saver, None, steps, false).0, 1);
        assert_eq!(level_for(BudgetMode::EventOnly, None, steps, false).0, 3);
        assert_eq!(level_for(BudgetMode::Normal, Some(5.0), steps, false).0, 0);
    }

    #[test]
    fn local_period_keys_use_site_offset() {
        let t = DateTime::parse_from_rfc3339("2026-11-30T20:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let (d, m, frac) = local_keys(t, 330); // 01:30 IST on 1 Dec
        assert_eq!((d.as_str(), m.as_str()), ("2026-12-01", "2026-12"));
        assert!(frac < 0.01);
        let (d, _, _) = local_keys(t, 0);
        assert_eq!(d, "2026-11-30");
    }
}
