//! Service wiring: builds every component, starts background tasks and
//! the HTTP server, and performs graceful shutdown.

use crate::bus::{MessageBus, NatsBus, Publisher};
use crate::clips::ClipService;
use crate::config::{CameraSourceKind, Config};
use crate::disk::{DiskState, run_disk_monitor, run_health_publisher};
use crate::emergency::EmergencyState;
use crate::http::{AppState, router};
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::source::{CameraSource, FileSource, PgSource};
use crate::spool::Spool;
use crate::storage::{LocalStore, ObjectStore, SupabaseStorage};
use crate::supervisor::{InputFactory, RtspInputFactory, SessionBudgets, SupervisorCtx};
use anyhow::Context as _;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

/// Injectable dependencies (tests replace them with fakes).
pub struct Deps {
    pub source: Arc<dyn CameraSource>,
    pub inputs: Arc<dyn InputFactory>,
    pub bus: Option<Arc<dyn MessageBus>>,
    pub nats: Option<async_nats::Client>,
    pub store: Arc<dyn ObjectStore>,
    pub metrics: Arc<Metrics>,
}

impl Deps {
    /// Production dependencies from configuration.
    pub async fn from_config(cfg: &Config) -> anyhow::Result<Self> {
        let metrics = Arc::new(Metrics::new());
        let source: Arc<dyn CameraSource> = match cfg.camera_source {
            CameraSourceKind::Postgres => {
                let url = cfg.database_url.as_ref().context("WM_DATABASE_URL")?;
                Arc::new(
                    PgSource::connect(url, cfg.db_max_connections, cfg.secrets_kek.clone()).await?,
                )
            }
            CameraSourceKind::File => Arc::new(FileSource::new(
                cfg.cameras_file.clone().context("WM_CAMERAS_FILE")?,
            )),
        };
        let (bus, nats): (Option<Arc<dyn MessageBus>>, _) = match &cfg.nats_url {
            Some(_) => {
                let client = crate::nats::connect(cfg).await?;
                (Some(Arc::new(NatsBus::new(client.clone()))), Some(client))
            }
            None => {
                tracing::warn!(
                    "WM_NATS_URL not set: health/clip messages are spooled to disk only"
                );
                (None, None)
            }
        };
        let store: Arc<dyn ObjectStore> = match (&cfg.supabase_url, &cfg.supabase_service_role_key)
        {
            (Some(url), Some(key)) => {
                Arc::new(SupabaseStorage::new(url, key.clone(), metrics.clone())?)
            }
            _ => {
                tracing::warn!("Supabase not configured: clips are written to the local data dir");
                Arc::new(LocalStore::new(cfg.data_dir.join("objects")))
            }
        };
        Ok(Self {
            source,
            inputs: Arc::new(RtspInputFactory),
            bus,
            nats,
            store,
            metrics,
        })
    }
}

pub struct Running {
    pub addr: SocketAddr,
    pub registry: Arc<Registry>,
    pub clips: Arc<ClipService>,
    pub publisher: Arc<Publisher>,
    pub metrics: Arc<Metrics>,
    pub emergency: Arc<EmergencyState>,
    pub media: Arc<crate::media_http::MediaServices>,
    cancel: CancellationToken,
    shutting_down: Arc<AtomicBool>,
    tasks: JoinSet<()>,
    server: tokio::task::JoinHandle<()>,
    server_stop: CancellationToken,
    grace: std::time::Duration,
}

impl Running {
    /// Graceful shutdown: stop accepting work, finalise segments (SIGINT to
    /// ffmpeg), flush, stop HTTP.
    pub async fn shutdown(mut self) {
        tracing::info!("shutting down");
        self.shutting_down.store(true, Ordering::Relaxed);
        self.registry.shutdown().await;
        self.cancel.cancel();
        let _ = tokio::time::timeout(self.grace, async {
            while self.tasks.join_next().await.is_some() {}
        })
        .await;
        // final attempt to drain the spool
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            self.publisher.replay_once(),
        )
        .await;
        self.server_stop.cancel();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), &mut self.server).await;
        tracing::info!(spooled = self.publisher.spooled(), "shutdown complete");
    }
}

pub async fn start(cfg: Config, deps: Deps) -> anyhow::Result<Running> {
    let cfg = Arc::new(cfg);
    std::fs::create_dir_all(&cfg.data_dir)
        .with_context(|| format!("create data dir {}", cfg.data_dir.display()))?;
    let tmp = cfg.data_dir.join("tmp");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp)?;

    let metrics = deps.metrics.clone();
    let spool = Spool::open(&cfg.spool_dir, cfg.spool_max_bytes).context("open spool")?;
    let publisher = Arc::new(Publisher::new(deps.bus.clone(), spool, metrics.clone()));
    let cancel = CancellationToken::new();
    let ctx = Arc::new(SupervisorCtx {
        cfg: cfg.clone(),
        metrics: metrics.clone(),
        publisher: publisher.clone(),
        inputs: deps.inputs.clone(),
        sessions: SessionBudgets::default(),
    });
    let registry = Arc::new(Registry::new(ctx, deps.source.clone(), cancel.clone()));
    let clips = Arc::new(ClipService::new(
        cfg.clone(),
        registry.clone(),
        deps.store.clone(),
        publisher.clone(),
        metrics.clone(),
    ));

    // Initial load (P03: if the DB is down we start empty and retry).
    match registry.reload(None).await {
        Ok(r) => {
            tracing::info!(
                cameras = r.added,
                invalid = r.invalid,
                "camera registry loaded"
            );
            registry.purge_orphans().await;
        }
        Err(e) => tracing::error!(error = %e, "initial camera registry load failed; will retry"),
    }

    let mut tasks = JoinSet::new();
    tasks.spawn(publisher.clone().run_replay(cancel.clone()));
    tasks.spawn(
        registry
            .clone()
            .run_periodic(cfg.registry_refresh, cancel.clone()),
    );
    let disk = Arc::new(DiskState::default());
    tasks.spawn(run_disk_monitor(
        cfg.clone(),
        registry.clone(),
        metrics.clone(),
        disk.clone(),
        cancel.clone(),
    ));
    let instance = std::env::var("HOSTNAME").unwrap_or_else(|_| "local".into());
    tasks.spawn(run_health_publisher(
        cfg.clone(),
        registry.clone(),
        publisher.clone(),
        disk,
        instance,
        cancel.clone(),
    ));
    let emergency = Arc::new(EmergencyState::default());
    if let Some(client) = deps.nats.clone() {
        let (tx, rx) = tokio::sync::mpsc::channel(256);
        tasks.spawn(crate::nats::run_ctrl_listener(
            client.clone(),
            tx,
            emergency.clone(),
            metrics.clone(),
            cancel.clone(),
        ));
        tasks.spawn(crate::nats::run_reloader(
            registry.clone(),
            rx,
            cancel.clone(),
        ));
        tasks.spawn(crate::nats::run_clip_consumer(
            client,
            cfg.clone(),
            clips.clone(),
            publisher.clone(),
            emergency.clone(),
            metrics.clone(),
            cancel.clone(),
        ));
    }

    // --- live / playback / recorder health / escrow / bandwidth -------------
    let cache = Arc::new(crate::hls::FragmentCache::new(cfg.live.cache_bytes));
    let live = Arc::new(crate::live::LiveManager::new(
        cfg.clone(),
        registry.clone(),
        metrics.clone(),
        emergency.clone(),
        cache.clone(),
    ));
    let recorders = Arc::new(crate::recorder::health::RecorderHub::new(
        cfg.clone(),
        registry.clone(),
        publisher.clone(),
        metrics.clone(),
        deps.inputs.dials_network(),
    ));
    let bandwidth = Arc::new(crate::bandwidth::BandwidthManager::new(
        cfg.clone(),
        registry.clone(),
        publisher.clone(),
        metrics.clone(),
        emergency.clone(),
    ));
    let playback = Arc::new(crate::playback::PlaybackManager::new(
        cfg.clone(),
        registry.clone(),
        recorders.clone(),
        metrics.clone(),
        cache.clone(),
        deps.inputs.clone(),
        Some(bandwidth.clone()),
    ));
    let escrow = Arc::new(crate::escrow::EscrowManager::new(
        cfg.clone(),
        registry.clone(),
        deps.store.clone(),
        publisher.clone(),
        metrics.clone(),
        emergency.clone(),
        clips.clone(),
    ));
    // v1.2.1: deterrence driver (WM_CMD durable stream-gateway-deterrence)
    if let Some(client) = deps.nats.clone() {
        let driver = Arc::new(crate::deterrence::DeterrenceDriver::new(
            cfg.clone(),
            recorders.clone(),
            publisher.clone(),
            metrics.clone(),
        ));
        tasks.spawn(crate::deterrence::run_consumer(
            client,
            cfg.clone(),
            driver,
            cancel.clone(),
        ));
    }
    // v1.2.1: pull arm overrides and bandwidth budgets from the gateway on start
    if let Some(base) = cfg.gateway_internal_url.clone() {
        tasks.spawn(crate::stream_state::sync_on_start(
            base,
            cfg.internal_token.expose().to_owned(),
            escrow.clone(),
            bandwidth.clone(),
            cancel.clone(),
        ));
    }
    tasks.spawn(live.clone().run_reaper(cancel.clone()));
    tasks.spawn(playback.clone().run_reaper(cancel.clone()));
    tasks.spawn(recorders.clone().run(cancel.clone()));
    tasks.spawn(bandwidth.clone().run(cancel.clone()));
    tasks.spawn(escrow.clone().run(cancel.clone()));
    let media = Arc::new(crate::media_http::MediaServices {
        live,
        playback,
        recorders,
        escrow: escrow.clone(),
        bandwidth: bandwidth.clone(),
        cache,
    });

    let shutting_down = Arc::new(AtomicBool::new(false));
    let state = AppState {
        cfg: cfg.clone(),
        registry: registry.clone(),
        clips: clips.clone(),
        metrics: metrics.clone(),
        publisher: publisher.clone(),
        mjpeg_total: Arc::new(Semaphore::new(cfg.mjpeg_max_clients_total)),
        emergency: emergency.clone(),
        shutting_down: shutting_down.clone(),
        media: media.clone(),
    };
    let listener = tokio::net::TcpListener::bind(cfg.http_addr)
        .await
        .with_context(|| format!("bind {}", cfg.http_addr))?;
    let addr = listener.local_addr()?;
    let server_stop = CancellationToken::new();
    let stop = server_stop.clone();
    let app = router(state);
    let server = tokio::spawn(async move {
        let res = axum::serve(listener, app)
            .with_graceful_shutdown(async move { stop.cancelled().await })
            .await;
        if let Err(e) = res {
            tracing::error!(error = %e, "http server error");
        }
    });
    tracing::info!(%addr, "stream-gateway listening");

    Ok(Running {
        addr,
        registry,
        clips,
        publisher,
        metrics,
        emergency,
        media,
        cancel,
        shutting_down,
        tasks,
        server,
        server_stop,
        grace: cfg.shutdown_grace,
    })
}
