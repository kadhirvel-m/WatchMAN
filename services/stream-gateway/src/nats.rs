//! NATS ingest (contract v1.1 R1/R2/R9):
//! - clip requests from the `WM_CMD` work-queue via this shard's bootstrap-created
//!   durable `stream-gateway-clip-request-<n>` (the stream's subject transform
//!   appends `fnv1a(camera_id) % N`, so each shard only sees its own cameras);
//! - config changes and emergencies from the `WM_CTRL` fan-out stream via an
//!   ephemeral ordered consumer (DeliverNew), so every replica sees every message.

use crate::bus::{OutboundMessage, Publisher};
use crate::clips::{ClipError, ClipReason, ClipRequest, ClipService};
use crate::config::{Config, SERVICE_NAME};
use crate::emergency::EmergencyState;
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::shard::{Shard, parse_clip_subject};
use async_nats::jetstream::{self, AckKind, consumer::pull};
use bytes::Bytes;
use futures::StreamExt;
use serde::Deserialize;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Semaphore, mpsc};
use tokio_util::sync::CancellationToken;
use tracing::Instrument;
use uuid::Uuid;

pub const CLIP_REQUEST_PREFIX: &str = "wm.cmd.clip.request";
pub const CMD_STREAM: &str = "WM_CMD";
pub const CTRL_STREAM: &str = "WM_CTRL";
pub const CONFIG_SUBJECTS: &str = "wm.cmd.config.changed.>";
pub const EMERGENCY_SUBJECTS: &str = "wm.cmd.emergency.>";
pub const MAX_DELIVER: i64 = 8;
/// R1: consumer `ack_wait` (the server normalises it to `backoff[0]`).
pub const ACK_WAIT: Duration = Duration::from_secs(30);
/// R1 redelivery backoff: 5s, 15s, 30s, 60s, 120s, 300s, 600s.
pub const REDELIVERY_BACKOFF: [u64; 7] = [5, 15, 30, 60, 120, 300, 600];
/// In-progress ack cadence: below `backoff[0]` (the effective ack_wait).
pub const PROGRESS_INTERVAL: Duration = Duration::from_secs(2);

pub async fn connect(cfg: &Config) -> anyhow::Result<async_nats::Client> {
    let url = cfg
        .nats_url
        .clone()
        .ok_or_else(|| anyhow::anyhow!("WM_NATS_URL not set"))?;
    let mut opts = async_nats::ConnectOptions::new()
        .name(SERVICE_NAME)
        .retry_on_initial_connect()
        .connection_timeout(Duration::from_secs(5))
        .event_callback(|ev| async move {
            match ev {
                async_nats::Event::Connected => tracing::info!("nats connected"),
                async_nats::Event::Disconnected => {
                    tracing::warn!("nats disconnected; spooling outbound messages (P04)")
                }
                other => tracing::debug!(event = %other, "nats event"),
            }
        });
    if let Some(creds) = &cfg.nats_creds_file {
        opts = opts.credentials_file(creds).await?;
    }
    if let Some(tok) = &cfg.nats_token {
        opts = opts.token(tok.expose().to_owned());
    }
    Ok(opts.connect(url.as_str()).await?)
}

pub fn headers_vec(h: Option<&async_nats::HeaderMap>) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Some(h) = h {
        for (k, vs) in h.iter() {
            for v in vs {
                out.push((k.to_string(), v.as_str().to_owned()));
            }
        }
    }
    out
}

pub fn redelivery_delay(delivered: i64) -> Duration {
    let idx = usize::try_from(delivered.saturating_sub(1)).unwrap_or(0);
    Duration::from_secs(*REDELIVERY_BACKOFF.get(idx).unwrap_or(&600))
}

/// This shard's durable name (`<prefix>-<index>`), created by infra/nats bootstrap.
pub fn clip_durable(cfg: &Config) -> String {
    format!("{}-{}", cfg.nats_clip_consumer, cfg.shard.index)
}

/// Consumer definition identical to `infra/nats/consumers/WM_CMD__stream-gateway-clip-request.json.tmpl`.
pub fn clip_consumer_config(cfg: &Config) -> pull::Config {
    let idx = cfg.shard.index;
    pull::Config {
        durable_name: Some(clip_durable(cfg)),
        description: Some(format!(
            "stream-gateway shard {idx} clip requests (work-queue partition fnv1a(camera_id) % {})",
            cfg.shard.count
        )),
        filter_subject: format!("{CLIP_REQUEST_PREFIX}.*.*.{idx}"),
        ack_policy: jetstream::consumer::AckPolicy::Explicit,
        ack_wait: ACK_WAIT,
        max_deliver: MAX_DELIVER,
        backoff: REDELIVERY_BACKOFF
            .iter()
            .map(|s| Duration::from_secs(*s))
            .collect(),
        max_ack_pending: 1000,
        max_waiting: 512,
        ..Default::default()
    }
}

/// Dev only (`WM_NATS_AUTO_CREATE=true`): streams identical to infra/nats/streams.
async fn ensure_streams(js: &jetstream::Context, shards: u32) -> Result<(), async_nats::Error> {
    use jetstream::stream::{
        Config as SC, DiscardPolicy, RetentionPolicy, StorageType, SubjectTransform,
    };
    let cmd = SC {
        name: CMD_STREAM.into(),
        subjects: vec![format!("{CLIP_REQUEST_PREFIX}.>")],
        retention: RetentionPolicy::WorkQueue,
        max_bytes: 2_147_483_648,
        max_age: Duration::from_secs(7 * 86_400),
        max_message_size: 1_048_576,
        storage: StorageType::File,
        discard: DiscardPolicy::Old,
        duplicate_window: Duration::from_secs(120),
        deny_delete: true,
        allow_direct: true,
        subject_transform: Some(SubjectTransform {
            source: format!("{CLIP_REQUEST_PREFIX}.*.*"),
            destination: format!(
                "{CLIP_REQUEST_PREFIX}.{{{{wildcard(1)}}}}.{{{{wildcard(2)}}}}.{{{{partition({shards},2)}}}}"
            ),
        }),
        ..Default::default()
    };
    let ctrl = SC {
        name: CTRL_STREAM.into(),
        subjects: vec![
            CONFIG_SUBJECTS.into(),
            EMERGENCY_SUBJECTS.into(),
            "wm.cmd.clip.ready.>".into(),
        ],
        retention: RetentionPolicy::Limits,
        max_bytes: 1_073_741_824,
        max_age: Duration::from_secs(86_400),
        max_message_size: 1_048_576,
        storage: StorageType::File,
        discard: DiscardPolicy::Old,
        duplicate_window: Duration::from_secs(120),
        deny_delete: true,
        allow_direct: true,
        ..Default::default()
    };
    js.get_or_create_stream(cmd).await?;
    js.get_or_create_stream(ctrl).await?;
    Ok(())
}

async fn dead_letter(
    publisher: &Publisher,
    origin: &str,
    payload: &[u8],
    error: &str,
    attempts: i64,
    tenant_id: Option<Uuid>,
) {
    let original = serde_json::from_slice::<serde_json::Value>(payload)
        .unwrap_or_else(|_| serde_json::Value::from(String::from_utf8_lossy(payload).into_owned()));
    let body = serde_json::json!({
        "schema_version": 1,
        "tenant_id": tenant_id,
        "origin_subject": origin,
        "msg_id": null,
        "consumer": SERVICE_NAME,
        "error": error,
        "attempts": attempts,
        "payload": original,
        "at": crate::runtime::rfc3339_ms(chrono::Utc::now()),
    });
    publisher
        .publish(OutboundMessage {
            subject: format!("wm.dlq.{origin}"),
            payload: Bytes::from(body.to_string()),
            msg_id: Some(Uuid::now_v7().to_string()),
            headers: vec![],
        })
        .await;
}

/// Why a clip request cannot be handled by this shard.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum Routing {
    /// Subject tenant/camera disagree with the payload: never retried (tenant isolation).
    #[error("subject does not match payload tenant/camera")]
    Mismatch,
    /// Another shard owns the camera (shard-count drift during resharding): retried.
    #[error("camera owned by shard {owner}, this is shard {me}")]
    NotOwned { owner: u32, me: u32 },
}

/// R1/R9 routing check for `wm.cmd.clip.request.<tenant>.<camera>[.<partition>]`.
pub fn check_clip_routing(subject: &str, req: &ClipRequest, shard: Shard) -> Result<(), Routing> {
    let Some((tenant, camera, _part)) = parse_clip_subject(subject) else {
        return Err(Routing::Mismatch);
    };
    if tenant != req.tenant_id || camera != req.camera_id {
        return Err(Routing::Mismatch);
    }
    if !shard.owns(&camera) {
        return Err(Routing::NotOwned {
            owner: crate::shard::owner_of(&camera, shard.count),
            me: shard.index,
        });
    }
    Ok(())
}

/// Origin subject without the shard partition token (for DLQ / logs).
fn origin_subject(subject: &str) -> String {
    match parse_clip_subject(subject) {
        Some((t, c, _)) => format!("{CLIP_REQUEST_PREFIX}.{t}.{c}"),
        None => CLIP_REQUEST_PREFIX.to_owned(),
    }
}

async fn handle_clip_message(
    msg: Arc<jetstream::Message>,
    req: ClipRequest,
    clips: Arc<ClipService>,
) {
    let delivered = msg.info().map(|i| i.delivered).unwrap_or(1);
    let headers = headers_vec(msg.headers.as_ref());
    let span = tracing::info_span!(
        "clip_request",
        request_id = %req.request_id,
        tenant_id = %req.tenant_id,
        camera_id = %req.camera_id,
        trace_id = tracing::field::Empty
    );
    crate::telemetry::set_remote_parent(&span, &headers);
    if let Some(tid) = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("traceparent"))
        .and_then(|(_, v)| crate::telemetry::trace_id_from_traceparent(v))
    {
        span.record("trace_id", tid.as_str());
    }
    async move {
        // keep the message alive while we work (post-roll wait + cut)
        let keepalive = {
            let token = CancellationToken::new();
            let t2 = token.clone();
            let m2 = msg.clone();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        () = t2.cancelled() => return,
                        () = tokio::time::sleep(PROGRESS_INTERVAL) => {
                            let _ = m2.ack_with(AckKind::Progress).await;
                        }
                    }
                }
            });
            token
        };
        let last = delivered >= MAX_DELIVER;
        let res = clips.process(req, last).await;
        keepalive.cancel();
        match res {
            Ok(_) => {
                if let Err(e) = msg.ack().await {
                    // SF-06: the clip is uploaded; a lost ack only means one idempotent redelivery.
                    tracing::warn!(error = %e, "clip request ack failed; expect an idempotent redelivery");
                }
            }
            Err(ClipError::InProgress) => {
                // another delivery is being processed by us; drop this copy
                let _ = msg.ack_with(AckKind::Term).await;
            }
            Err(e) => {
                let delay = redelivery_delay(delivered);
                tracing::warn!(error = %e, delivered, retry_in_s = delay.as_secs(), "clip request will be redelivered");
                let _ = msg.ack_with(AckKind::Nak(Some(delay))).await;
            }
        }
    }
    .instrument(span)
    .await;
}

/// Validate one delivery; returns the request when this shard should cut it.
async fn admit_clip_message(
    msg: &jetstream::Message,
    shard: Shard,
    publisher: &Publisher,
    metrics: &Metrics,
) -> Option<ClipRequest> {
    let delivered = msg.info().map(|i| i.delivered).unwrap_or(1);
    let origin = origin_subject(msg.subject.as_str());
    let req: ClipRequest = match serde_json::from_slice(&msg.payload) {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = %e, "malformed clip request; dead-lettered");
            metrics.clip_routing.with_label_values(&["malformed"]).inc();
            dead_letter(
                publisher,
                &origin,
                &msg.payload,
                &format!("malformed: {e}"),
                delivered,
                None,
            )
            .await;
            let _ = msg.ack_with(AckKind::Term).await;
            return None;
        }
    };
    match check_clip_routing(msg.subject.as_str(), &req, shard) {
        Ok(()) => {
            metrics.clip_routing.with_label_values(&["owned"]).inc();
            Some(req)
        }
        Err(Routing::Mismatch) => {
            tracing::error!(subject = %msg.subject, tenant_id = %req.tenant_id, camera_id = %req.camera_id, "clip request subject/payload mismatch; dead-lettered");
            metrics.clip_routing.with_label_values(&["mismatch"]).inc();
            dead_letter(
                publisher,
                &origin,
                &msg.payload,
                "subject does not match payload",
                delivered,
                Some(req.tenant_id),
            )
            .await;
            let _ = msg.ack_with(AckKind::Term).await;
            None
        }
        Err(e @ Routing::NotOwned { .. }) => {
            metrics.clip_routing.with_label_values(&["not_owned"]).inc();
            if delivered >= MAX_DELIVER {
                tracing::error!(error = %e, "clip request never reached its owning shard; dead-lettered");
                dead_letter(
                    publisher,
                    &origin,
                    &msg.payload,
                    &e.to_string(),
                    delivered,
                    Some(req.tenant_id),
                )
                .await;
                let _ = msg.ack_with(AckKind::Term).await;
            } else {
                // WM_WORKER_COUNT and WM_STREAM_GATEWAY_SHARDS disagree (resharding in progress).
                tracing::error!(error = %e, "clip request for a camera this shard does not own; check WM_WORKER_COUNT == WM_STREAM_GATEWAY_SHARDS");
                let _ = msg
                    .ack_with(AckKind::Nak(Some(redelivery_delay(delivered))))
                    .await;
            }
            None
        }
    }
}

/// Durable pull consumer on `WM_CMD` for this shard's partition.
pub async fn run_clip_consumer(
    client: async_nats::Client,
    cfg: Arc<Config>,
    clips: Arc<ClipService>,
    publisher: Arc<Publisher>,
    emergency: Arc<EmergencyState>,
    metrics: Arc<Metrics>,
    cancel: CancellationToken,
) {
    let js = jetstream::new(client);
    let durable = clip_durable(&cfg);
    // Routine clips share `clip_concurrency`; panic/evidence clips and clips for
    // cameras under an active panic/lockdown use a separate lane so they never
    // queue behind routine work.
    let routine = Arc::new(Semaphore::new(cfg.clip_concurrency * 2));
    let priority = Arc::new(Semaphore::new(cfg.clip_concurrency.max(2)));
    loop {
        if cancel.is_cancelled() {
            return;
        }
        let consumer = async {
            if cfg.nats_auto_create {
                ensure_streams(&js, cfg.shard.count).await?;
            }
            let stream = js.get_stream(CMD_STREAM).await?;
            let consumer: jetstream::consumer::PullConsumer = if cfg.nats_auto_create {
                stream
                    .get_or_create_consumer(&durable, clip_consumer_config(&cfg))
                    .await?
            } else {
                // R1: durables are defined only by the infra bootstrap.
                stream.get_consumer(&durable).await?
            };
            Ok::<_, async_nats::Error>(consumer.messages().await?)
        }
        .await;
        let mut messages = match consumer {
            Ok(m) => m,
            Err(e) => {
                tracing::warn!(error = %e, consumer = %durable, "clip consumer unavailable (run infra/nats bootstrap); retrying in 5s");
                tokio::select! {
                    () = cancel.cancelled() => return,
                    () = tokio::time::sleep(Duration::from_secs(5)) => continue,
                }
            }
        };
        tracing::info!(consumer = %durable, shard = cfg.shard.index, shards = cfg.shard.count, "clip request consumer started");
        loop {
            let next = tokio::select! {
                () = cancel.cancelled() => return,
                n = messages.next() => n,
            };
            match next {
                Some(Ok(msg)) => {
                    let Some(req) = admit_clip_message(&msg, cfg.shard, &publisher, &metrics).await
                    else {
                        continue;
                    };
                    let urgent = matches!(req.reason, ClipReason::Panic | ClipReason::Evidence)
                        || emergency.is_critical(
                            req.tenant_id,
                            req.site_id,
                            req.camera_id,
                            chrono::Utc::now(),
                        );
                    let lane = if urgent { &priority } else { &routine };
                    let Ok(permit) = lane.clone().acquire_owned().await else {
                        return;
                    };
                    let clips = clips.clone();
                    tokio::spawn(async move {
                        handle_clip_message(Arc::new(msg), req, clips).await;
                        drop(permit);
                    });
                }
                Some(Err(e)) => {
                    tracing::warn!(error = %e, "clip consumer error");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                None => break,
            }
        }
    }
}

/// `wm.cmd.config.changed.<tenant_id>` payload.
#[derive(Debug, Deserialize)]
pub struct ConfigChanged {
    pub tenant_id: Uuid,
    #[serde(default)]
    pub site_id: Option<Uuid>,
    #[serde(default)]
    pub camera_id: Option<Uuid>,
    pub kind: String,
    #[serde(default)]
    pub version: Option<i64>,
}

/// Which config kinds require a camera registry reload.
pub fn affects_cameras(kind: &str) -> bool {
    matches!(kind, "camera" | "subscription" | "flags")
}

/// Handle one `WM_CTRL` message (config change or emergency).
pub fn handle_ctrl_message(
    subject: &str,
    payload: &[u8],
    tx: &mpsc::Sender<Uuid>,
    emergency: &EmergencyState,
    metrics: &Metrics,
) {
    if subject.starts_with("wm.cmd.emergency.") {
        match crate::emergency::parse(subject, payload) {
            Ok(cmd) => {
                tracing::warn!(
                    emergency_id = ?cmd.emergency_id,
                    action = cmd.kind.as_str(),
                    activate = cmd.activate,
                    scope = ?cmd.scope,
                    reason = ?cmd.reason,
                    "emergency command applied"
                );
                let now = chrono::Utc::now();
                emergency.apply(&cmd, now);
                for k in crate::emergency::Kind::ALL {
                    metrics
                        .emergency_active
                        .with_label_values(&[k.as_str()])
                        .set(i64::try_from(emergency.count(k, now)).unwrap_or(i64::MAX));
                }
            }
            Err(e) => tracing::warn!(error = %e, subject, "ignoring invalid emergency command"),
        }
        return;
    }
    match serde_json::from_slice::<ConfigChanged>(payload) {
        Ok(ev) => {
            // subject tenant must match payload tenant
            let subj_ok = subject.rsplit('.').next() == Some(ev.tenant_id.to_string().as_str());
            if subj_ok && affects_cameras(&ev.kind) {
                tracing::info!(tenant_id = %ev.tenant_id, kind = %ev.kind, version = ?ev.version, "config changed; scheduling reload");
                let _ = tx.try_send(ev.tenant_id);
            }
        }
        Err(e) => tracing::warn!(error = %e, "ignoring malformed config.changed"),
    }
}

/// Per-replica fan-out of config changes and emergencies: an ephemeral ordered
/// consumer on `WM_CTRL` (DeliverNew), recreated automatically on gaps.
pub async fn run_ctrl_listener(
    client: async_nats::Client,
    tx: mpsc::Sender<Uuid>,
    emergency: Arc<EmergencyState>,
    metrics: Arc<Metrics>,
    cancel: CancellationToken,
) {
    let js = jetstream::new(client);
    loop {
        let messages = async {
            let stream = js.get_stream(CTRL_STREAM).await?;
            let consumer = stream
                .create_consumer(pull::OrderedConfig {
                    description: Some(format!("{SERVICE_NAME} ctrl fan-out")),
                    filter_subjects: vec![CONFIG_SUBJECTS.into(), EMERGENCY_SUBJECTS.into()],
                    deliver_policy: jetstream::consumer::DeliverPolicy::New,
                    ..Default::default()
                })
                .await?;
            Ok::<_, async_nats::Error>(consumer.messages().await?)
        }
        .await;
        let mut messages = match messages {
            Ok(m) => m,
            Err(e) => {
                tracing::warn!(error = %e, "WM_CTRL consumer unavailable; retrying in 5s");
                tokio::select! {
                    () = cancel.cancelled() => return,
                    () = tokio::time::sleep(Duration::from_secs(5)) => continue,
                }
            }
        };
        tracing::info!("WM_CTRL ordered consumer started (config.changed, emergency)");
        loop {
            let next = tokio::select! {
                () = cancel.cancelled() => return,
                m = messages.next() => m,
            };
            match next {
                Some(Ok(msg)) => {
                    handle_ctrl_message(
                        msg.subject.as_str(),
                        &msg.payload,
                        &tx,
                        &emergency,
                        &metrics,
                    );
                }
                Some(Err(e)) => {
                    tracing::warn!(error = %e, "WM_CTRL consumer error; recreating");
                    break;
                }
                None => break,
            }
        }
        tokio::select! {
            () = cancel.cancelled() => return,
            () = tokio::time::sleep(Duration::from_secs(1)) => {}
        }
    }
}

/// Debounced reloader: coalesces bursts of changes per tenant.
pub async fn run_reloader(
    registry: Arc<Registry>,
    mut rx: mpsc::Receiver<Uuid>,
    cancel: CancellationToken,
) {
    loop {
        let first = tokio::select! {
            () = cancel.cancelled() => return,
            t = rx.recv() => t,
        };
        let Some(first) = first else { return };
        let mut tenants = HashSet::from([first]);
        let deadline = tokio::time::sleep(Duration::from_millis(500));
        tokio::pin!(deadline);
        loop {
            tokio::select! {
                () = &mut deadline => break,
                t = rx.recv() => match t {
                    Some(t) => { tenants.insert(t); }
                    None => break,
                },
            }
        }
        for t in tenants {
            if let Err(e) = registry.reload(Some(t)).await {
                tracing::warn!(tenant_id = %t, error = %e, "tenant reload failed; periodic refresh will retry");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redelivery_backoff_follows_contract() {
        let v: Vec<u64> = (1..=8).map(|d| redelivery_delay(d).as_secs()).collect();
        assert_eq!(v, vec![5, 15, 30, 60, 120, 300, 600, 600]);
    }

    fn req(tenant: &str, camera: &str) -> ClipRequest {
        serde_json::from_value(serde_json::json!({
            "schema_version": 1,
            "request_id": "00000000-0000-0000-0000-0000000000f1",
            "tenant_id": tenant,
            "site_id": "00000000-0000-0000-0000-0000000000b1",
            "camera_id": camera,
            "from": "2026-01-01T00:00:00Z",
            "to": "2026-01-01T00:00:30Z",
            "quality": "main",
            "reason": "event",
            "requested_by": "vision-worker"
        }))
        .unwrap()
    }

    const T: &str = "00000000-0000-0000-0000-0000000000a1";
    const C: &str = "3f2b8c1e-9a4d-4e6b-8f00-0123456789ab";

    #[test]
    fn test_R9_clip_routing_owned_and_not_owned() {
        let r = req(T, C);
        let subj = format!("wm.cmd.clip.request.{T}.{C}.0");
        // fnv1a(C) % 4 == 0 (see shard.rs reference vector)
        assert_eq!(
            check_clip_routing(&subj, &r, Shard { index: 0, count: 4 }),
            Ok(())
        );
        assert_eq!(
            check_clip_routing(&subj, &r, Shard { index: 1, count: 4 }),
            Err(Routing::NotOwned { owner: 0, me: 1 })
        );
        assert_eq!(check_clip_routing(&subj, &r, Shard::SINGLE), Ok(()));
    }

    #[test]
    fn test_R1_clip_subject_must_match_payload_tenant_and_camera() {
        let r = req(T, C);
        let other = "00000000-0000-0000-0000-0000000000a2";
        for subj in [
            format!("wm.cmd.clip.request.{other}.{C}.0"),
            format!("wm.cmd.clip.request.{T}.{other}.0"),
            "wm.cmd.clip.request".to_owned(),
        ] {
            assert_eq!(
                check_clip_routing(&subj, &r, Shard::SINGLE),
                Err(Routing::Mismatch)
            );
        }
        assert_eq!(
            origin_subject(&format!("wm.cmd.clip.request.{T}.{C}.3")),
            format!("wm.cmd.clip.request.{T}.{C}")
        );
    }

    #[test]
    fn test_R1_shard_durable_matches_bootstrap_template() {
        let cfg = Config::from_pairs([
            ("WM_INTERNAL_TOKEN", "0123456789abcdef0123456789abcdef"),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/x"),
            ("WM_WORKER_COUNT", "3"),
            ("WM_WORKER_INDEX", "1"),
        ])
        .unwrap();
        let c = clip_consumer_config(&cfg);
        let tmpl: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../infra/nats/consumers/WM_CMD__stream-gateway-clip-request.json.tmpl"
            ))
            .unwrap()
            .replace("@SHARD@", "1")
            .replace("@SHARDS@", "3"),
        )
        .unwrap();
        assert_eq!(c.durable_name.as_deref(), tmpl["durable_name"].as_str());
        assert_eq!(c.filter_subject, tmpl["filter_subject"].as_str().unwrap());
        assert_eq!(c.max_deliver, tmpl["max_deliver"].as_i64().unwrap());
        assert_eq!(
            u128::from(c.ack_wait.as_secs()) * 1_000_000_000,
            u128::from(tmpl["ack_wait"].as_u64().unwrap())
        );
        let backoff: Vec<u64> = tmpl["backoff"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() / 1_000_000_000)
            .collect();
        assert_eq!(
            c.backoff.iter().map(Duration::as_secs).collect::<Vec<_>>(),
            backoff
        );
        assert_eq!(c.description.as_deref(), tmpl["description"].as_str());
    }

    #[test]
    fn test_R2_ctrl_emergency_and_config_dispatch() {
        let (tx, mut rx) = mpsc::channel(4);
        let em = EmergencyState::default();
        let m = Metrics::new();
        let body = format!(
            r#"{{"schema_version":1,"emergency_id":"00000000-0000-0000-0000-0000000000e1","tenant_id":"{T}","scope":{{"type":"tenant","tenant_id":"{T}"}},"action":"panic","reason":"SOS","actor_id":"u","source":"whatsapp","at":"2026-01-01T00:00:00Z"}}"#
        );
        handle_ctrl_message(
            &format!("wm.cmd.emergency.{T}"),
            body.as_bytes(),
            &tx,
            &em,
            &m,
        );
        let t = Uuid::parse_str(T).unwrap();
        assert!(em.is_critical(t, Uuid::nil(), Uuid::nil(), chrono::Utc::now()));
        assert_eq!(m.emergency_active.with_label_values(&["panic"]).get(), 1);
        let cfg =
            format!(r#"{{"schema_version":1,"tenant_id":"{T}","kind":"camera","version":4}}"#);
        handle_ctrl_message(
            &format!("wm.cmd.config.changed.{T}"),
            cfg.as_bytes(),
            &tx,
            &em,
            &m,
        );
        assert_eq!(rx.try_recv().unwrap(), t);
        // subject/payload tenant mismatch is ignored
        handle_ctrl_message(
            "wm.cmd.config.changed.00000000-0000-0000-0000-000000000009",
            cfg.as_bytes(),
            &tx,
            &em,
            &m,
        );
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn config_kinds() {
        assert!(affects_cameras("camera"));
        assert!(!affects_cameras("zone"));
        assert!(!affects_cameras("notify_policy"));
        let ev: ConfigChanged = serde_json::from_str(
            r#"{"tenant_id":"00000000-0000-0000-0000-000000000001","kind":"camera","version":3}"#,
        )
        .unwrap();
        assert_eq!(ev.version, Some(3));
    }
}
