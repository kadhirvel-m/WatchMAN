//! Camera registry: reconciles desired cameras (from the DB) with running
//! supervisors. Hot reload on `wm.cmd.config.changed.<tenant>`.

use crate::camera::CameraConfig;
use crate::runtime::CameraRuntime;
use crate::source::{CameraSource, SourceError};
use crate::supervisor::{CameraHandle, Command, SupervisorCtx, spawn_camera};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Default, Clone, PartialEq)]
pub struct ReloadReport {
    pub added: usize,
    pub updated: usize,
    pub removed: usize,
    pub unchanged: usize,
    pub invalid: usize,
}

pub struct Registry {
    ctx: Arc<SupervisorCtx>,
    source: Arc<dyn CameraSource>,
    cameras: RwLock<HashMap<Uuid, Arc<CameraHandle>>>,
    cancel: CancellationToken,
    loaded: AtomicBool,
    reload_lock: tokio::sync::Mutex<()>,
    /// Every recorder of the loaded tenants (built before the shard filter,
    /// so the owner of `fnv1a(recorder_id)` sees all channels, BL-02).
    recorders: RwLock<HashMap<Uuid, crate::recorder::RecorderInfo>>,
}

impl Registry {
    pub fn new(
        ctx: Arc<SupervisorCtx>,
        source: Arc<dyn CameraSource>,
        cancel: CancellationToken,
    ) -> Self {
        Self {
            ctx,
            source,
            cameras: RwLock::new(HashMap::new()),
            cancel,
            loaded: AtomicBool::new(false),
            recorders: RwLock::new(HashMap::new()),
            reload_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn ctx(&self) -> &Arc<SupervisorCtx> {
        &self.ctx
    }

    pub fn source(&self) -> &Arc<dyn CameraSource> {
        &self.source
    }

    pub fn is_loaded(&self) -> bool {
        self.loaded.load(Ordering::Acquire)
    }

    pub fn get(&self, id: Uuid) -> Option<Arc<CameraHandle>> {
        self.cameras.read().ok()?.get(&id).cloned()
    }

    pub fn all(&self) -> Vec<Arc<CameraHandle>> {
        self.cameras
            .read()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default()
    }

    pub fn len(&self) -> usize {
        self.cameras.read().map(|m| m.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Recorder index (all shards' cameras), for recorder health and playback.
    pub fn recorders(&self) -> Vec<crate::recorder::RecorderInfo> {
        self.recorders
            .read()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default()
    }

    pub fn recorder(&self, id: Uuid) -> Option<crate::recorder::RecorderInfo> {
        self.recorders.read().ok()?.get(&id).cloned()
    }

    pub fn cameras_root(&self) -> PathBuf {
        self.ctx.cfg.data_dir.join("cameras")
    }

    fn camera_dir(&self, c: &CameraConfig) -> PathBuf {
        self.cameras_root()
            .join(c.tenant_id.to_string())
            .join(c.id.to_string())
    }

    fn quota(&self, c: &CameraConfig) -> u64 {
        c.buffer_quota_mb
            .map_or(self.ctx.cfg.camera_quota_bytes, |mb| mb * 1024 * 1024)
    }

    fn start_camera(&self, cfg: CameraConfig) -> Option<Arc<CameraHandle>> {
        let dir = self.camera_dir(&cfg);
        let rt = match CameraRuntime::new(
            cfg.id,
            cfg.tenant_id,
            cfg.site_id,
            cfg.name.clone(),
            &dir,
            self.quota(&cfg),
            self.ctx.metrics.clone(),
        ) {
            Ok(rt) => Arc::new(rt),
            Err(e) => {
                tracing::error!(camera_id = %cfg.id, error = %e, "cannot create camera buffer dir");
                return None;
            }
        };
        Some(Arc::new(spawn_camera(
            self.ctx.clone(),
            Arc::new(cfg),
            rt,
            &self.cancel,
        )))
    }

    async fn stop_camera(&self, h: Arc<CameraHandle>, purge: bool) {
        let rt = h.runtime.clone();
        h.shutdown(Duration::from_secs(10)).await;
        let [t, c] = rt.labels();
        self.ctx.metrics.remove_camera(t, c);
        if purge {
            let dir = self.cameras_root().join(t).join(c);
            let _ = tokio::task::spawn_blocking(move || std::fs::remove_dir_all(dir)).await;
        }
    }

    /// Reload from the source and reconcile. `tenant` limits the scope.
    pub async fn reload(&self, tenant: Option<Uuid>) -> Result<ReloadReport, SourceError> {
        let _guard = self.reload_lock.lock().await;
        let result = self.source.load(tenant).await;
        let loaded = match result {
            Ok(mut l) => {
                let idx = crate::recorder::recorders_from(
                    &l.cameras,
                    self.ctx.cfg.recorder.default_utc_offset_minutes,
                );
                if let Ok(mut m) = self.recorders.write() {
                    if tenant.is_none() {
                        if !(idx.is_empty() && !m.is_empty() && l.cameras.is_empty()) {
                            *m = idx;
                        }
                    } else {
                        m.retain(|_, r| Some(r.tenant_id) != tenant);
                        m.extend(idx);
                    }
                }
                // R9: this replica supervises only the cameras its shard owns.
                let shard = self.ctx.cfg.shard;
                l.cameras.retain(|c| shard.owns(&c.id));
                l.invalid.retain(|i| shard.owns(&i.camera_id));
                self.ctx
                    .metrics
                    .registry_reloads
                    .with_label_values(&["ok"])
                    .inc();
                l
            }
            Err(e) => {
                // P03: keep running cameras with the last known config.
                self.ctx
                    .metrics
                    .registry_reloads
                    .with_label_values(&["error"])
                    .inc();
                tracing::error!(error = %e, source = self.source.name(), "camera registry reload failed; keeping last known config");
                return Err(e);
            }
        };
        let mut report = ReloadReport {
            invalid: loaded.invalid.len(),
            ..Default::default()
        };
        for inv in &loaded.invalid {
            tracing::warn!(camera_id = %inv.camera_id, tenant_id = %inv.tenant_id, error = %inv.error, "invalid camera config skipped");
        }
        let current: Vec<Arc<CameraHandle>> = self
            .all()
            .into_iter()
            .filter(|h| tenant.is_none_or(|t| h.runtime.tenant_id == t))
            .collect();

        // Safety: an empty full result while cameras are running is far more
        // likely a DB/RLS problem than a real mass deletion.
        if loaded.cameras.is_empty() && !current.is_empty() && loaded.invalid.is_empty() {
            tracing::error!(
                running = current.len(),
                "registry returned no cameras; refusing to stop running cameras"
            );
            self.loaded.store(true, Ordering::Release);
            return Ok(report);
        }

        let desired: HashMap<Uuid, CameraConfig> =
            loaded.cameras.into_iter().map(|c| (c.id, c)).collect();
        let invalid_ids: HashSet<Uuid> = loaded.invalid.iter().map(|i| i.camera_id).collect();

        // removals (and tenant moves)
        for h in &current {
            let id = h.runtime.id;
            let keep = desired.get(&id).is_some_and(|d| {
                d.tenant_id == h.runtime.tenant_id && d.site_id == h.runtime.site_id
            });
            if !keep && !invalid_ids.contains(&id) {
                if let Ok(mut m) = self.cameras.write() {
                    m.remove(&id);
                }
                let purge = !desired.contains_key(&id);
                self.stop_camera(h.clone(), purge).await;
                report.removed += 1;
                tracing::info!(camera_id = %id, "camera removed from registry");
            }
        }
        // additions / updates
        for (id, cfg) in desired {
            match self.get(id) {
                Some(h) => {
                    let old = h.config();
                    if old.connection_fingerprint() != cfg.connection_fingerprint()
                        || old.enabled != cfg.enabled
                        || old.name != cfg.name
                        || old.buffer_quota_mb != cfg.buffer_quota_mb
                        || old.version != cfg.version
                    {
                        h.send(Command::Update(Arc::new(cfg))).await;
                        report.updated += 1;
                    } else {
                        report.unchanged += 1;
                    }
                }
                None => {
                    if let Some(h) = self.start_camera(cfg) {
                        if let Ok(mut m) = self.cameras.write() {
                            m.insert(id, h);
                        }
                        report.added += 1;
                    }
                }
            }
        }
        self.ctx.metrics.cameras_configured.set(self.len() as i64);
        self.loaded.store(true, Ordering::Release);
        tracing::info!(
            scope = ?tenant,
            added = report.added,
            updated = report.updated,
            removed = report.removed,
            unchanged = report.unchanged,
            invalid = report.invalid,
            "camera registry reconciled"
        );
        Ok(report)
    }

    /// Remove buffer directories of cameras that no longer exist.
    pub async fn purge_orphans(&self) {
        if self.is_empty() {
            return;
        }
        let known: HashSet<(String, String)> = self
            .all()
            .iter()
            .map(|h| (h.runtime.tenant_id.to_string(), h.runtime.id.to_string()))
            .collect();
        let root = self.cameras_root();
        let _ = tokio::task::spawn_blocking(move || {
            let Ok(tenants) = std::fs::read_dir(&root) else {
                return;
            };
            for t in tenants.flatten() {
                let tname = t.file_name().to_string_lossy().into_owned();
                let Ok(cams) = std::fs::read_dir(t.path()) else {
                    continue;
                };
                for c in cams.flatten() {
                    let cname = c.file_name().to_string_lossy().into_owned();
                    if !known.contains(&(tname.clone(), cname)) {
                        tracing::info!(path = %c.path().display(), "purging orphan camera buffer");
                        let _ = std::fs::remove_dir_all(c.path());
                    }
                }
            }
        })
        .await;
    }

    /// Periodic safety-net reload (and recovery after DB outages).
    pub async fn run_periodic(self: Arc<Self>, every: Duration, cancel: CancellationToken) {
        let mut first_ok = self.is_loaded();
        loop {
            let delay = if self.is_loaded() {
                every
            } else {
                Duration::from_secs(10)
            };
            tokio::select! {
                () = cancel.cancelled() => return,
                () = tokio::time::sleep(delay) => {}
            }
            if self.reload(None).await.is_ok() && !first_ok {
                first_ok = true;
                self.purge_orphans().await;
            }
        }
    }

    pub async fn shutdown(&self) {
        let all: Vec<Arc<CameraHandle>> = self
            .cameras
            .write()
            .map(|mut m| m.drain().map(|(_, h)| h).collect())
            .unwrap_or_default();
        let grace = self.ctx.cfg.shutdown_grace;
        futures::future::join_all(
            all.into_iter()
                .map(|h| async move { h.shutdown(grace).await }),
        )
        .await;
    }
}
