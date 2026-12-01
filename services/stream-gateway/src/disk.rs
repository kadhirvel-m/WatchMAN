//! Disk-pressure monitor (V11) and periodic health publishing.

use crate::bus::{OutboundMessage, Publisher};
use crate::config::{Config, SERVICE_NAME};
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::runtime::rfc3339_ms;
use crate::supervisor::publish_health;
use bytes::Bytes;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DiskUsage {
    pub total: u64,
    pub available: u64,
}

impl DiskUsage {
    pub fn ratio(&self) -> f64 {
        if self.total == 0 {
            return 0.0;
        }
        1.0 - self.available as f64 / self.total as f64
    }
}

pub fn disk_usage(path: &Path) -> std::io::Result<DiskUsage> {
    let st = nix::sys::statvfs::statvfs(path).map_err(std::io::Error::from)?;
    let frag = st.fragment_size() as u64;
    Ok(DiskUsage {
        total: st.blocks() as u64 * frag,
        available: st.blocks_available() as u64 * frag,
    })
}

/// Bytes to free to get from `usage` down to `target` ratio.
pub fn bytes_to_free(usage: DiskUsage, target: f64) -> u64 {
    let used = usage.total.saturating_sub(usage.available) as f64;
    let want = usage.total as f64 * target;
    (used - want).max(0.0) as u64
}

/// Shared disk state for the service health report.
#[derive(Default)]
pub struct DiskState {
    ratio_millis: AtomicU64,
}

impl DiskState {
    pub fn ratio(&self) -> f64 {
        self.ratio_millis.load(Ordering::Relaxed) as f64 / 1000.0
    }
}

/// Evict the globally oldest segments across cameras until `bytes` freed.
pub fn evict_globally(registry: &Registry, bytes: u64) -> u64 {
    let mut freed = 0u64;
    let chunk = 64 * 1024 * 1024;
    for _ in 0..10_000 {
        if freed >= bytes {
            break;
        }
        let oldest = registry
            .all()
            .into_iter()
            .filter_map(|h| h.runtime.oldest_segment_start().map(|t| (t, h)))
            .min_by_key(|(t, _)| *t);
        let Some((_, h)) = oldest else { break };
        let f = h.runtime.evict_oldest_bytes(chunk.min(bytes - freed));
        if f == 0 {
            break;
        }
        freed += f;
    }
    freed
}

pub async fn run_disk_monitor(
    cfg: Arc<Config>,
    registry: Arc<Registry>,
    metrics: Arc<Metrics>,
    state: Arc<DiskState>,
    cancel: CancellationToken,
) {
    let mut last_alert: Option<Instant> = None;
    loop {
        let dir = cfg.data_dir.clone();
        match tokio::task::spawn_blocking(move || disk_usage(&dir)).await {
            Ok(Ok(u)) => {
                let ratio = u.ratio();
                metrics.disk_usage_ratio.set(ratio);
                state
                    .ratio_millis
                    .store((ratio * 1000.0) as u64, Ordering::Relaxed);
                if ratio >= cfg.disk_alert_ratio
                    && last_alert.is_none_or(|t| t.elapsed() > Duration::from_secs(600))
                {
                    last_alert = Some(Instant::now());
                    tracing::error!(
                        usage = ratio,
                        "segment buffer disk usage above alert threshold (V11)"
                    );
                }
                if ratio >= cfg.disk_emergency_ratio {
                    let target = (cfg.disk_emergency_ratio - 0.05).max(0.5);
                    let need = bytes_to_free(u, target);
                    let reg = registry.clone();
                    let freed = tokio::task::spawn_blocking(move || evict_globally(&reg, need))
                        .await
                        .unwrap_or(0);
                    metrics.disk_emergency_evictions.inc();
                    tracing::error!(need, freed, "emergency eviction due to disk pressure (V11)");
                }
            }
            Ok(Err(e)) => tracing::warn!(error = %e, "statvfs failed"),
            Err(e) => tracing::warn!(error = %e, "disk monitor task failed"),
        }
        tokio::select! {
            () = cancel.cancelled() => return,
            () = tokio::time::sleep(Duration::from_secs(10)) => {}
        }
    }
}

/// Every `interval`: `wm.health.camera.<tenant>` for each camera and
/// `wm.health.service.stream-gateway`.
pub async fn run_health_publisher(
    cfg: Arc<Config>,
    registry: Arc<Registry>,
    publisher: Arc<Publisher>,
    disk: Arc<DiskState>,
    instance: String,
    cancel: CancellationToken,
) {
    let mut tick = tokio::time::interval(cfg.health_interval);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = cancel.cancelled() => return,
            _ = tick.tick() => {}
        }
        let cams = registry.all();
        let mut online = 0usize;
        for h in &cams {
            if h.runtime.status().status == "online" {
                online += 1;
            }
            publish_health(&publisher, &h.runtime).await;
        }
        let disk_ratio = disk.ratio();
        let disk_status = if disk_ratio >= cfg.disk_emergency_ratio {
            "down"
        } else if disk_ratio >= cfg.disk_alert_ratio {
            "degraded"
        } else {
            "ok"
        };
        let spooled = publisher.spooled();
        let bus = if publisher.bus_connected() {
            "ok"
        } else {
            "degraded"
        };
        let overall = if disk_status != "ok" || bus != "ok" {
            "degraded"
        } else {
            "ok"
        };
        let (trace_id, headers) = crate::telemetry::trace_headers();
        let body = serde_json::json!({
            "schema_version": 1,
            "service": SERVICE_NAME,
            "instance": instance,
            "version": env!("CARGO_PKG_VERSION"),
            "status": overall,
            "checks": {
                "disk": {"status": disk_status, "detail": format!("segment buffer filesystem {:.1}% used", disk_ratio * 100.0)},
                "nats": {"status": bus, "detail": format!("{spooled} messages spooled")},
                "cameras": {"status": "ok", "detail": format!("{online}/{} online", cams.len())},
            },
            "at": rfc3339_ms(chrono::Utc::now()),
            "trace_id": trace_id,
        });
        publisher
            .publish(OutboundMessage {
                subject: format!("wm.health.service.{SERVICE_NAME}"),
                payload: Bytes::from(body.to_string()),
                msg_id: Some(Uuid::now_v7().to_string()),
                headers,
            })
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_V11_usage_ratio_and_bytes_to_free() {
        let u = DiskUsage {
            total: 1000,
            available: 50,
        };
        assert!((u.ratio() - 0.95).abs() < 1e-9);
        assert_eq!(bytes_to_free(u, 0.90), 50);
        assert_eq!(
            bytes_to_free(
                DiskUsage {
                    total: 1000,
                    available: 500
                },
                0.9
            ),
            0
        );
    }

    #[test]
    fn statvfs_works_on_tmp() {
        let u = disk_usage(Path::new("/tmp")).unwrap();
        assert!(u.total > 0);
        assert!((0.0..=1.0).contains(&u.ratio()));
    }
}
