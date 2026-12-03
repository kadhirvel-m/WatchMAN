//! Per-camera supervisor task: owns the (single) upstream connection per
//! stream, drives the state machine, restarts ffmpeg with backoff, runs the
//! watchdogs and adaptive degradation. One task per camera; a panic in one
//! camera's task is caught and the task restarted (isolation, V08).

use crate::backoff::{Backoff, BackoffPolicy};
use crate::bus::{OutboundMessage, Publisher};
use crate::camera::{CameraConfig, StreamQuality};
use crate::config::Config;
use crate::media::ffmpeg::{DecodeSpec, InputSource, PipelineSpec, RecordSpec};
use crate::media::pipeline::{PipelineExit, run_pipeline};
use crate::metrics::Metrics;
use crate::rtsp_url::build_rtsp_url;
use crate::runtime::{CameraRuntime, DegradeController, QualitySink, WatchdogConfig};
use crate::state::{Decision, Event, FailureKind, Policy, StateMachine};
use bytes::Bytes;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, watch};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::Instrument;
use uuid::Uuid;

/// Maps a camera to an ffmpeg input. Production builds RTSP URLs; tests
/// substitute local files through the same pipeline.
pub trait InputFactory: Send + Sync {
    fn input(
        &self,
        cam: &CameraConfig,
        q: StreamQuality,
        cfg: &Config,
    ) -> Result<InputSource, String>;

    /// Whether inputs dial tenant-supplied network destinations and must pass
    /// the SSRF guard (`dest_guard`). Test factories reading local files do not.
    fn dials_network(&self) -> bool {
        false
    }

    /// Input for recorded playback of `[from, to)` from the recorder archive.
    /// `Ok(None)`: the vendor has no known playback URL. The default builds
    /// the vendor RTSP playback URL (`recorder::playback_url`).
    fn playback_input(
        &self,
        cam: &CameraConfig,
        q: StreamQuality,
        from: chrono::DateTime<chrono::Utc>,
        to: chrono::DateTime<chrono::Utc>,
        clock: &crate::recorder::DvrClock,
        cfg: &Config,
    ) -> Result<Option<InputSource>, String> {
        Ok(crate::recorder::playback_url(
            cam,
            q,
            from,
            to,
            clock,
            cfg.playback.xmeye_playback,
            cfg.playback.hikvision_times_are_local,
        )
        .map(|url| InputSource::Rtsp {
            url,
            transport: cam.transport,
            timeout: cfg.rtsp_timeout,
        }))
    }
}

pub struct RtspInputFactory;

impl InputFactory for RtspInputFactory {
    fn input(
        &self,
        cam: &CameraConfig,
        q: StreamQuality,
        cfg: &Config,
    ) -> Result<InputSource, String> {
        let url = build_rtsp_url(cam, q).map_err(|e| e.to_string())?;
        Ok(InputSource::Rtsp {
            url,
            transport: cam.transport,
            timeout: cfg.rtsp_timeout,
        })
    }

    fn dials_network(&self) -> bool {
        true
    }
}

#[derive(Debug, thiserror::Error)]
#[error("recorder session budget exhausted")]
pub struct BudgetExhausted;

/// Per-recorder RTSP session budget (cheap DVRs allow 2–4 sessions, V03).
#[derive(Default)]
pub struct SessionBudgets {
    map: Mutex<HashMap<Uuid, (u32, Arc<Semaphore>)>>,
}

impl SessionBudgets {
    pub fn semaphore(&self, recorder: Uuid, max: u32) -> Arc<Semaphore> {
        let Ok(mut m) = self.map.lock() else {
            return Arc::new(Semaphore::new(max as usize));
        };
        match m.get(&recorder) {
            Some((n, s)) if *n == max => s.clone(),
            _ => {
                let s = Arc::new(Semaphore::new(max.max(1) as usize));
                m.insert(recorder, (max, s.clone()));
                s
            }
        }
    }

    pub fn try_acquire(
        &self,
        cam: &CameraConfig,
    ) -> Result<Option<OwnedSemaphorePermit>, BudgetExhausted> {
        match (cam.recorder_id, cam.recorder_max_sessions) {
            (Some(r), Some(max)) => self
                .semaphore(r, max)
                .try_acquire_owned()
                .map(Some)
                .map_err(|_| BudgetExhausted),
            _ => Ok(None),
        }
    }
}

pub struct SupervisorCtx {
    pub cfg: Arc<Config>,
    pub metrics: Arc<Metrics>,
    pub publisher: Arc<Publisher>,
    pub inputs: Arc<dyn InputFactory>,
    pub sessions: SessionBudgets,
}

impl SupervisorCtx {
    /// Build the ffmpeg input for `q` and, for network inputs, enforce the
    /// destination policy (SSRF guard, security audit SA-02) and pin the
    /// resolved address.
    async fn guarded_input(
        &self,
        cam: &CameraConfig,
        q: StreamQuality,
        cfg: &Config,
    ) -> Result<InputSource, String> {
        let input = self.inputs.input(cam, q, cfg)?;
        if !self.inputs.dials_network() {
            return Ok(input);
        }
        cfg.dest_policy.guard_input(input).await.inspect_err(|e| {
            self.metrics.dest_blocked.inc();
            tracing::warn!(error = %e, "camera destination refused by SSRF policy");
        })
    }

    fn decode_spec(&self, cam: &CameraConfig, level: u8) -> DecodeSpec {
        let fps = cam.analysis_fps.clamp(5, 15);
        DecodeSpec {
            fps: if level >= 1 { 1 } else { fps },
            max_width: self.cfg.frame_max_width,
            jpeg_qscale: self.cfg.jpeg_quality,
            keyframes_only: level >= 2,
        }
    }
}

#[derive(Debug, Clone)]
pub enum Command {
    Reconnect,
    Update(Arc<CameraConfig>),
}

/// Publish `wm.health.camera.<tenant>` for the runtime's current status.
pub async fn publish_health(publisher: &Publisher, rt: &CameraRuntime) {
    let status = rt.status();
    let (trace_id, headers) = crate::telemetry::trace_headers();
    let msg = status.health_message(trace_id);
    match serde_json::to_vec(&msg) {
        Ok(payload) => {
            publisher
                .publish(OutboundMessage {
                    subject: format!("wm.health.camera.{}", status.tenant_id),
                    payload: Bytes::from(payload),
                    msg_id: Some(Uuid::now_v7().to_string()),
                    headers,
                })
                .await;
        }
        Err(e) => tracing::error!(error = %e, "failed to encode health message"),
    }
}

enum AttemptOutcome {
    Cancelled,
    Command(Command),
    Failed {
        kind: FailureKind,
        detail: String,
        uptime: Duration,
    },
    /// Restart without counting a failure (degrade level / media change).
    Restart(String),
    /// BL-21 snapshot poll finished (budget level 3): one frame was fetched.
    Polled,
}

struct Supervisor {
    ctx: Arc<SupervisorCtx>,
    rt: Arc<CameraRuntime>,
    cfg: Arc<CameraConfig>,
    sm: StateMachine,
    backoff: Backoff,
    degrade: DegradeController,
    cancel: CancellationToken,
}

impl Supervisor {
    /// V09 adaptive level raised to the BL-21 budget floor.
    fn effective_level(&self) -> u8 {
        self.degrade.level().max(self.rt.budget_level().min(2))
    }

    fn sync_status(&self) -> bool {
        let level = if self.rt.budget_level() >= 3 {
            3
        } else {
            self.effective_level()
        };
        self.rt.update_status(
            &self.cfg.name,
            self.sm.state(),
            self.sm.reason(),
            self.sm.consecutive_failures(),
            level,
            self.sm.substream_only(),
        )
    }

    async fn apply(&mut self, ev: Event) -> Decision {
        let t = self.sm.on_event(ev, &mut self.backoff);
        if t.changed() {
            tracing::info!(
                from = t.from.as_str(),
                to = t.to.as_str(),
                reason = self.sm.reason().unwrap_or(""),
                "camera state changed"
            );
        }
        if self.sync_status() || t.changed() {
            publish_health(&self.ctx.publisher, &self.rt).await;
        }
        t.decision
    }

    /// Returns the state-machine event for a command, or `None` when the
    /// command only updated metadata (no reconnect needed).
    fn on_command(&mut self, cmd: &Command) -> Option<Event> {
        match cmd {
            Command::Reconnect => {
                tracing::info!("manual reconnect requested");
                Some(Event::ManualReconnect)
            }
            Command::Update(new) => {
                let restart = needs_restart(&self.cfg, new);
                self.cfg = new.clone();
                if let Some(mb) = new.buffer_quota_mb {
                    self.rt.set_quota(mb * 1024 * 1024);
                }
                if restart {
                    tracing::info!("camera config changed; reconnecting");
                    self.degrade.reset();
                    Some(Event::ConfigChanged)
                } else {
                    None
                }
            }
        }
    }

    async fn run(mut self, mut cmd_rx: tokio::sync::MutexGuard<'_, mpsc::Receiver<Command>>) {
        let mut wait: Option<Duration> = Some(Duration::ZERO);
        loop {
            if !self.cfg.enabled {
                self.apply(Event::Disabled).await;
                wait = None;
            }
            // ---- waiting phase ----
            let sleep = async move {
                match wait {
                    Some(d) => tokio::time::sleep(d).await,
                    None => std::future::pending::<()>().await,
                }
            };
            let polling_level = self.rt.budget_level();
            let budget_change = wait_budget_change(&self.rt, polling_level);
            tokio::select! {
                () = self.cancel.cancelled() => return,
                () = sleep => {}
                () = budget_change, if polling_level >= 3 && wait.is_some() => {}
                cmd = cmd_rx.recv() => {
                    let Some(cmd) = cmd else { return };
                    match self.on_command(&cmd) {
                        Some(ev) => {
                            self.apply(ev).await;
                            wait = Some(Duration::ZERO);
                        }
                        None => {
                            self.sync_status();
                        }
                    }
                    continue;
                }
            }
            if !self.cfg.enabled {
                continue;
            }

            // ---- attempt ----
            self.apply(Event::ConnectStarted).await;
            let outcome = if self.rt.budget_level() >= 3 {
                self.snapshot_poll(&mut cmd_rx).await
            } else {
                self.attempt(&mut cmd_rx).await
            };
            self.rt.set_main_active(false);
            match outcome {
                AttemptOutcome::Cancelled => return,
                AttemptOutcome::Command(cmd) => match self.on_command(&cmd) {
                    Some(ev) => wait = decision_wait(self.apply(ev).await),
                    None => wait = Some(Duration::ZERO),
                },
                AttemptOutcome::Restart(reason) => {
                    tracing::info!(%reason, "restarting pipeline");
                    wait = Some(Duration::from_millis(200));
                }
                AttemptOutcome::Polled => {
                    self.apply(Event::StreamUp).await;
                    self.apply(Event::Degraded("bandwidth_budget: snapshot polling".into()))
                        .await;
                    wait = Some(self.ctx.cfg.bandwidth.snapshot_interval);
                }
                AttemptOutcome::Failed {
                    kind,
                    detail,
                    uptime,
                } => {
                    let [t, c] = self.rt.labels();
                    self.ctx
                        .metrics
                        .camera_failures
                        .with_label_values(&[t, c, kind.as_str()])
                        .inc();
                    self.ctx
                        .metrics
                        .camera_reconnects
                        .with_label_values(&[t, c])
                        .inc();
                    tracing::warn!(kind = kind.as_str(), %detail, uptime_s = uptime.as_secs(), "stream attempt failed");
                    let decision = self
                        .apply(Event::Failure {
                            kind,
                            detail,
                            uptime,
                        })
                        .await;
                    if decision == Decision::StopUntilConfigChange {
                        tracing::error!(
                            auth_failures = self.sm.auth_failures(),
                            "authentication failed repeatedly; stopped retrying to avoid DVR lockout until the config changes (V02)"
                        );
                    }
                    wait = decision_wait(decision);
                }
            }
        }
    }

    async fn attempt(
        &mut self,
        cmd_rx: &mut tokio::sync::MutexGuard<'_, mpsc::Receiver<Command>>,
    ) -> AttemptOutcome {
        let cfg = self.cfg.clone();
        let app = self.ctx.cfg.clone();
        let sub_input = match self.ctx.guarded_input(&cfg, StreamQuality::Sub, &app).await {
            Ok(i) => i,
            Err(e) => {
                return AttemptOutcome::Failed {
                    kind: FailureKind::Internal,
                    detail: format!("invalid stream config: {e}"),
                    uptime: Duration::ZERO,
                };
            }
        };
        let Ok(sub_permit) = self.ctx.sessions.try_acquire(&cfg) else {
            return AttemptOutcome::Failed {
                kind: FailureKind::Overloaded,
                detail: "recorder session budget exhausted".into(),
                uptime: Duration::ZERO,
            };
        };

        self.rt.begin_attempt();
        let token = self.cancel.child_token();
        // If this task panics or is dropped, unwinding cancels the token so
        // ffmpeg children never outlive their supervisor (V03: one session).
        let _token_guard = token.clone().drop_guard();
        let level = self.effective_level();
        let sub_spec = PipelineSpec {
            input: sub_input,
            record: Some(RecordSpec {
                incoming_dir: self
                    .rt
                    .sub_store
                    .lock()
                    .map(|s| s.incoming.clone())
                    .unwrap_or_default(),
                segment_seconds: app.segment_seconds,
            }),
            decode: Some(self.ctx.decode_spec(&cfg, level)),
            stats_period: Duration::from_secs(2),
        };
        let mut sub_task = spawn_pipeline(
            &app,
            sub_spec,
            self.rt.clone(),
            StreamQuality::Sub,
            token.clone(),
        );
        let mut sub_done = false;

        // Main stream (optional second session) – never while substream-only
        // (V03) or degraded (V09 level ≥ 1).
        let want_main = cfg.record_main && !self.sm.substream_only() && level == 0;
        let mut main_task: Option<JoinHandle<PipelineExit>> = None;
        let mut main_permit: Option<OwnedSemaphorePermit> = None;
        let mut main_retry_at = Instant::now();
        let mut main_backoff = Backoff::new(BackoffPolicy {
            initial: app.backoff_initial,
            max: app.backoff_max,
            ..Default::default()
        });
        let mut main_degraded = false;

        let wd = WatchdogConfig {
            connect_grace: app.rtsp_timeout + Duration::from_secs(15),
            stall_timeout: app.stall_timeout,
            freeze_after: app.freeze_after,
        };
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut up = false;
        let mut last_degrade_reported = level;
        let stop = |token: &CancellationToken| token.cancel();

        let outcome = loop {
            tokio::select! {
                res = &mut sub_task => {
                    sub_done = true;
                    let exit = res.unwrap_or_else(|e| PipelineExit {
                        kind: FailureKind::Internal,
                        detail: format!("pipeline task failed: {e}"),
                        cancelled: false,
                    });
                    if self.cancel.is_cancelled() {
                        break AttemptOutcome::Cancelled;
                    }
                    let uptime = self.rt.uptime(Instant::now());
                    break AttemptOutcome::Failed { kind: exit.kind, detail: exit.detail, uptime };
                }
                res = async { main_task.as_mut().expect("guarded").await }, if main_task.is_some() => {
                    main_task = None;
                    main_permit = None;
                    self.rt.set_main_active(false);
                    let exit = res.unwrap_or_else(|e| PipelineExit {
                        kind: FailureKind::Internal,
                        detail: e.to_string(),
                        cancelled: false,
                    });
                    if self.cancel.is_cancelled() {
                        break AttemptOutcome::Cancelled;
                    }
                    let delay = match exit.kind {
                        FailureKind::Overloaded => app.substream_only_retry,
                        FailureKind::Auth => Duration::from_secs(3600),
                        _ => main_backoff.next_delay(),
                    };
                    main_retry_at = Instant::now() + delay;
                    tracing::warn!(kind = exit.kind.as_str(), detail = %exit.detail, retry_in_s = delay.as_secs(), "main stream recording stopped");
                    main_degraded = true;
                    self.apply(Event::Degraded(format!("main_stream_{}: substream only", exit.kind.as_str()))).await;
                }
                cmd = cmd_rx.recv() => {
                    match cmd {
                        // metadata-only change: no reconnect, keep the session
                        Some(Command::Update(new)) if !needs_restart(&self.cfg, &new) => {
                            let _ = self.on_command(&Command::Update(new));
                            self.sync_status();
                        }
                        Some(c) => {
                            stop(&token);
                            break AttemptOutcome::Command(c);
                        }
                        None => {
                            stop(&token);
                            break AttemptOutcome::Cancelled;
                        }
                    }
                }
                () = self.cancel.cancelled() => {
                    stop(&token);
                    break AttemptOutcome::Cancelled;
                }
                _ = tick.tick() => {
                    let now = Instant::now();
                    if !up && self.rt.has_data() {
                        up = true;
                        self.apply(Event::StreamUp).await;
                    }
                    if let Some((kind, detail)) = self.rt.check_watchdogs(now, &wd) {
                        stop(&token);
                        let uptime = self.rt.uptime(now);
                        break AttemptOutcome::Failed { kind, detail, uptime };
                    }
                    if let Some(change) = self.rt.take_media_change() {
                        stop(&token);
                        break AttemptOutcome::Restart(format!("{change} (V08 renegotiate)"));
                    }
                    if up && let Some(new_level) = self.degrade.tick(now, self.rt.inst_speed()) {
                        tracing::warn!(level = new_level, speed = ?self.rt.inst_speed(), "adaptive degrade level changed (V09)");
                        if new_level > 0 {
                            self.apply(Event::Degraded(format!("low_bandwidth_level_{new_level}"))).await;
                        }
                        stop(&token);
                        break AttemptOutcome::Restart(format!("degrade level {new_level}"));
                    }
                    if self.rt.budget_level() >= 3 || self.effective_level() != level {
                        let budget = self.rt.budget_level();
                        tracing::info!(budget_level = budget, "bandwidth budget level changed (BL-21)");
                        if budget > 0 {
                            self.apply(Event::Degraded(format!("bandwidth_budget_level_{budget}"))).await;
                        }
                        stop(&token);
                        break AttemptOutcome::Restart(format!("budget level {budget}"));
                    }
                    if up && last_degrade_reported > 0 && self.degrade.level() == 0 {
                        last_degrade_reported = 0;
                        self.apply(Event::Recovered).await;
                    }
                    if want_main && up && main_task.is_none() && now >= main_retry_at {
                        match self.ctx.sessions.try_acquire(&cfg) {
                            Ok(permit) => match self.ctx.guarded_input(&cfg, StreamQuality::Main, &app).await {
                                Ok(input) => {
                                    main_permit = permit;
                                    let spec = PipelineSpec {
                                        input,
                                        record: Some(RecordSpec {
                                            incoming_dir: self.rt.main_store.lock().map(|s| s.incoming.clone()).unwrap_or_default(),
                                            segment_seconds: app.segment_seconds,
                                        }),
                                        decode: None,
                                        stats_period: Duration::from_secs(5),
                                    };
                                    main_task = Some(spawn_pipeline(&app, spec, self.rt.clone(), StreamQuality::Main, token.clone()));
                                    self.rt.set_main_active(true);
                                }
                                Err(e) => {
                                    tracing::warn!(error = %e, "main stream config invalid");
                                    main_retry_at = now + Duration::from_secs(3600);
                                }
                            },
                            Err(BudgetExhausted) => {
                                main_retry_at = now + app.substream_only_retry;
                                if !main_degraded {
                                    main_degraded = true;
                                    self.apply(Event::Degraded("recorder_session_limit: main stream not recorded".into())).await;
                                }
                            }
                        }
                    }
                    if main_degraded && self.rt.main_active() && self.rt.uptime(now) > Duration::from_secs(30) {
                        main_degraded = false;
                        main_backoff.reset();
                        self.apply(Event::Recovered).await;
                    }
                    if self.sync_status() {
                        publish_health(&self.ctx.publisher, &self.rt).await;
                    }
                }
            }
        };

        // Wait for children to exit (ffmpeg gets SIGINT then SIGKILL).
        token.cancel();
        if !sub_done {
            let _ = tokio::time::timeout(Duration::from_secs(8), &mut sub_task).await;
        }
        if let Some(mut m) = main_task {
            let _ = tokio::time::timeout(Duration::from_secs(8), &mut m).await;
        }
        drop(sub_permit);
        drop(main_permit);
        outcome
    }
}

impl Supervisor {
    /// BL-21 level 3: connect, fetch one keyframe, disconnect. The DVR is not
    /// streamed between polls, which is the only mode that really saves the
    /// site's uplink. Auth failures still go through the V02 state machine.
    async fn snapshot_poll(
        &mut self,
        cmd_rx: &mut tokio::sync::MutexGuard<'_, mpsc::Receiver<Command>>,
    ) -> AttemptOutcome {
        let cfg = self.cfg.clone();
        let app = self.ctx.cfg.clone();
        let input = match self.ctx.guarded_input(&cfg, StreamQuality::Sub, &app).await {
            Ok(i) => i,
            Err(e) => {
                return AttemptOutcome::Failed {
                    kind: FailureKind::Internal,
                    detail: format!("invalid stream config: {e}"),
                    uptime: Duration::ZERO,
                };
            }
        };
        let Ok(permit) = self.ctx.sessions.try_acquire(&cfg) else {
            return AttemptOutcome::Failed {
                kind: FailureKind::Overloaded,
                detail: "recorder session budget exhausted".into(),
                uptime: Duration::ZERO,
            };
        };
        self.rt.begin_attempt();
        let token = self.cancel.child_token();
        let _token_guard = token.clone().drop_guard();
        let before = self.rt.frames.latest().map(|f| f.seq);
        let spec = PipelineSpec {
            input,
            record: None,
            decode: Some(DecodeSpec {
                fps: 1,
                max_width: app.frame_max_width,
                jpeg_qscale: app.jpeg_quality,
                keyframes_only: true,
            }),
            stats_period: Duration::from_secs(2),
        };
        let mut task = spawn_pipeline(
            &app,
            spec,
            self.rt.clone(),
            StreamQuality::Sub,
            token.clone(),
        );
        let mut done = false;
        let deadline = Instant::now() + app.rtsp_timeout + Duration::from_secs(10);
        let got_frame = |rt: &CameraRuntime| rt.frames.latest().map(|f| f.seq) != before;
        let outcome = loop {
            tokio::select! {
                res = &mut task => {
                    done = true;
                    if self.cancel.is_cancelled() {
                        break AttemptOutcome::Cancelled;
                    }
                    if got_frame(&self.rt) {
                        break AttemptOutcome::Polled;
                    }
                    let exit = res.unwrap_or_else(|e| PipelineExit {
                        kind: FailureKind::Internal,
                        detail: format!("pipeline task failed: {e}"),
                        cancelled: false,
                    });
                    break AttemptOutcome::Failed { kind: exit.kind, detail: exit.detail, uptime: Duration::ZERO };
                }
                cmd = cmd_rx.recv() => {
                    token.cancel();
                    break match cmd {
                        Some(c) => AttemptOutcome::Command(c),
                        None => AttemptOutcome::Cancelled,
                    };
                }
                () = self.cancel.cancelled() => {
                    token.cancel();
                    break AttemptOutcome::Cancelled;
                }
                () = tokio::time::sleep(Duration::from_millis(200)) => {
                    if got_frame(&self.rt) {
                        break AttemptOutcome::Polled;
                    }
                    if Instant::now() > deadline {
                        break AttemptOutcome::Failed {
                            kind: FailureKind::Stalled,
                            detail: "snapshot poll: no frame".into(),
                            uptime: Duration::ZERO,
                        };
                    }
                }
            }
        };
        token.cancel();
        if !done {
            let _ = tokio::time::timeout(Duration::from_secs(8), &mut task).await;
        }
        drop(permit);
        outcome
    }
}

async fn wait_budget_change(rt: &CameraRuntime, from: u8) {
    loop {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if rt.budget_level() != from {
            return;
        }
    }
}

/// Whether a config change affects the upstream connection.
pub fn needs_restart(old: &CameraConfig, new: &CameraConfig) -> bool {
    old.connection_fingerprint() != new.connection_fingerprint() || old.enabled != new.enabled
}

fn decision_wait(d: Decision) -> Option<Duration> {
    match d {
        Decision::Retry { after, .. } => Some(after),
        Decision::Continue => Some(Duration::ZERO),
        Decision::StopUntilConfigChange | Decision::Idle => None,
    }
}

fn spawn_pipeline(
    app: &Config,
    spec: PipelineSpec,
    rt: Arc<CameraRuntime>,
    quality: StreamQuality,
    token: CancellationToken,
) -> JoinHandle<PipelineExit> {
    let ffmpeg = app.ffmpeg_path.clone();
    let span = tracing::Span::current();
    tokio::spawn(
        async move {
            let sink = Arc::new(QualitySink { rt, quality });
            run_pipeline(&ffmpeg, &spec, sink, token).await
        }
        .instrument(span),
    )
}

/// Handle to a running camera supervisor.
pub struct CameraHandle {
    pub runtime: Arc<CameraRuntime>,
    config: watch::Sender<Arc<CameraConfig>>,
    cmd_tx: mpsc::Sender<Command>,
    cancel: CancellationToken,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl CameraHandle {
    pub fn config(&self) -> Arc<CameraConfig> {
        self.config.borrow().clone()
    }

    pub async fn send(&self, cmd: Command) -> bool {
        if let Command::Update(c) = &cmd {
            self.config.send_replace(c.clone());
        }
        self.cmd_tx.send(cmd).await.is_ok()
    }

    pub fn try_send(&self, cmd: Command) -> bool {
        if let Command::Update(c) = &cmd {
            self.config.send_replace(c.clone());
        }
        self.cmd_tx.try_send(cmd).is_ok()
    }

    /// Stop the supervisor and wait for ffmpeg to finalise.
    pub async fn shutdown(&self, grace: Duration) {
        self.cancel.cancel();
        let task = self.task.lock().ok().and_then(|mut t| t.take());
        if let Some(t) = task {
            let _ = tokio::time::timeout(grace, t).await;
        }
    }
}

/// Spawn a supervised camera task with panic isolation and restart.
pub fn spawn_camera(
    ctx: Arc<SupervisorCtx>,
    cfg: Arc<CameraConfig>,
    runtime: Arc<CameraRuntime>,
    parent_cancel: &CancellationToken,
) -> CameraHandle {
    let (cmd_tx, cmd_rx) = mpsc::channel(16);
    let cmd_rx = Arc::new(tokio::sync::Mutex::new(cmd_rx));
    let (cfg_tx, cfg_rx) = watch::channel(cfg.clone());
    let cancel = parent_cancel.child_token();
    let span = tracing::info_span!(
        "camera",
        tenant_id = %cfg.tenant_id,
        site_id = %cfg.site_id,
        camera_id = %cfg.id
    );
    let task = {
        let cancel = cancel.clone();
        let runtime = runtime.clone();
        tokio::spawn(
            async move {
                loop {
                    let cfg_now = cfg_rx.borrow().clone();
                    let policy = Policy {
                        auth_failure_limit: ctx.cfg.auth_failure_limit,
                        unreachable_after: ctx.cfg.unreachable_after,
                        substream_only_retry: ctx.cfg.substream_only_retry,
                        ..Policy::default()
                    };
                    let sup = Supervisor {
                        ctx: ctx.clone(),
                        rt: runtime.clone(),
                        cfg: cfg_now,
                        sm: StateMachine::new(policy),
                        backoff: Backoff::new(BackoffPolicy {
                            initial: ctx.cfg.backoff_initial,
                            max: ctx.cfg.backoff_max,
                            ..Default::default()
                        }),
                        degrade: DegradeController::default(),
                        cancel: cancel.clone(),
                    };
                    let rx = cmd_rx.clone();
                    let inner = tokio::spawn(
                        async move {
                            let guard = rx.lock().await;
                            sup.run(guard).await;
                        }
                        .in_current_span(),
                    );
                    match inner.await {
                        Ok(()) => return,
                        Err(e) if e.is_panic() => {
                            let [t, c] = runtime.labels();
                            ctx.metrics.supervisor_restarts.with_label_values(&[t, c]).inc();
                            tracing::error!("camera supervisor panicked; restarting in 5s (other cameras unaffected)");
                            tokio::select! {
                                () = cancel.cancelled() => return,
                                () = tokio::time::sleep(Duration::from_secs(5)) => {}
                            }
                        }
                        Err(_) => return,
                    }
                }
            }
            .instrument(span),
        )
    };
    CameraHandle {
        runtime,
        config: cfg_tx,
        cmd_tx,
        cancel,
        task: Mutex::new(Some(task)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_V03_session_budget_limits_sessions_per_recorder() {
        let b = SessionBudgets::default();
        let mut cam = crate::camera::test_camera(crate::camera::Vendor::Dahua);
        cam.recorder_id = Some(Uuid::new_v4());
        cam.recorder_max_sessions = Some(2);
        let p1 = b.try_acquire(&cam).unwrap();
        let p2 = b.try_acquire(&cam).unwrap();
        assert!(p1.is_some() && p2.is_some());
        assert!(b.try_acquire(&cam).is_err());
        drop(p1);
        assert!(b.try_acquire(&cam).is_ok());
        // cameras without recorder are unconstrained
        cam.recorder_id = None;
        assert!(matches!(b.try_acquire(&cam), Ok(None)));
    }
}
