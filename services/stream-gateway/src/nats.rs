//! NATS ingest: clip requests (JetStream work queue) and config-change
//! notifications (hot reload).

use crate::bus::{OutboundMessage, Publisher};
use crate::clips::{ClipError, ClipRequest, ClipService};
use crate::config::{Config, SERVICE_NAME};
use crate::registry::Registry;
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

pub const CLIP_REQUEST_SUBJECT: &str = "wm.cmd.clip.request";
pub const CMD_STREAM: &str = "WM_CMD";
pub const MAX_DELIVER: i64 = 8;
/// Contract backoff: 1s, 5s, 15s, 30s, 60s…
pub const REDELIVERY_BACKOFF: [u64; 5] = [1, 5, 15, 30, 60];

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
    Duration::from_secs(*REDELIVERY_BACKOFF.get(idx).unwrap_or(&60))
}

async fn dead_letter(publisher: &Publisher, payload: &[u8], error: &str, attempts: i64) {
    let original = serde_json::from_slice::<serde_json::Value>(payload)
        .unwrap_or_else(|_| serde_json::Value::from(String::from_utf8_lossy(payload).into_owned()));
    let body = serde_json::json!({
        "schema_version": 1,
        "origin_subject": CLIP_REQUEST_SUBJECT,
        "msg_id": null,
        "consumer": SERVICE_NAME,
        "error": error,
        "attempts": attempts,
        "payload": original,
        "at": crate::runtime::rfc3339_ms(chrono::Utc::now()),
    });
    publisher
        .publish(OutboundMessage {
            subject: format!("wm.dlq.{CLIP_REQUEST_SUBJECT}"),
            payload: Bytes::from(body.to_string()),
            msg_id: Some(Uuid::now_v7().to_string()),
            headers: vec![],
        })
        .await;
}

async fn handle_clip_message(
    msg: Arc<jetstream::Message>,
    clips: Arc<ClipService>,
    publisher: Arc<Publisher>,
) {
    let delivered = msg.info().map(|i| i.delivered).unwrap_or(1);
    let headers = headers_vec(msg.headers.as_ref());
    let req: ClipRequest = match serde_json::from_slice(&msg.payload) {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = %e, "malformed clip request; dead-lettered");
            dead_letter(
                &publisher,
                &msg.payload,
                &format!("malformed: {e}"),
                delivered,
            )
            .await;
            let _ = msg.ack_with(AckKind::Term).await;
            return;
        }
    };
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
                        () = tokio::time::sleep(Duration::from_secs(20)) => {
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
                let _ = msg.ack().await;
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

/// Durable pull consumer on `WM_CMD` filtered to clip requests.
pub async fn run_clip_consumer(
    client: async_nats::Client,
    cfg: Arc<Config>,
    clips: Arc<ClipService>,
    publisher: Arc<Publisher>,
    cancel: CancellationToken,
) {
    let js = jetstream::new(client);
    let sem = Arc::new(Semaphore::new(cfg.clip_concurrency * 2));
    loop {
        if cancel.is_cancelled() {
            return;
        }
        let consumer = async {
            let stream = js.get_stream(CMD_STREAM).await?;
            let consumer: pull::Stream = stream
                .get_or_create_consumer(
                    &cfg.nats_clip_consumer,
                    pull::Config {
                        durable_name: Some(cfg.nats_clip_consumer.clone()),
                        filter_subject: CLIP_REQUEST_SUBJECT.into(),
                        ack_policy: jetstream::consumer::AckPolicy::Explicit,
                        ack_wait: Duration::from_secs(60),
                        max_deliver: MAX_DELIVER,
                        max_ack_pending: i64::try_from(cfg.clip_concurrency * 2).unwrap_or(4),
                        ..Default::default()
                    },
                )
                .await?
                .messages()
                .await?;
            Ok::<_, async_nats::Error>(consumer)
        }
        .await;
        let mut messages = match consumer {
            Ok(m) => m,
            Err(e) => {
                tracing::warn!(error = %e, "clip consumer unavailable; retrying in 5s");
                tokio::select! {
                    () = cancel.cancelled() => return,
                    () = tokio::time::sleep(Duration::from_secs(5)) => continue,
                }
            }
        };
        tracing::info!(consumer = %cfg.nats_clip_consumer, "clip request consumer started");
        loop {
            let next = tokio::select! {
                () = cancel.cancelled() => return,
                n = messages.next() => n,
            };
            match next {
                Some(Ok(msg)) => {
                    let Ok(permit) = sem.clone().acquire_owned().await else {
                        return;
                    };
                    let clips = clips.clone();
                    let publisher = publisher.clone();
                    tokio::spawn(async move {
                        handle_clip_message(Arc::new(msg), clips, publisher).await;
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

/// Subscribe (core NATS: fan-out to every replica) to config changes and
/// forward affected tenants to the reloader.
pub async fn run_config_listener(
    client: async_nats::Client,
    tx: mpsc::Sender<Uuid>,
    cancel: CancellationToken,
) {
    loop {
        let mut sub = match client.subscribe("wm.cmd.config.changed.>").await {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!(error = %e, "config subscription failed; retrying");
                tokio::select! {
                    () = cancel.cancelled() => return,
                    () = tokio::time::sleep(Duration::from_secs(5)) => continue,
                }
            }
        };
        loop {
            let msg = tokio::select! {
                () = cancel.cancelled() => return,
                m = sub.next() => m,
            };
            let Some(msg) = msg else { break };
            match serde_json::from_slice::<ConfigChanged>(&msg.payload) {
                Ok(ev) => {
                    // subject tenant must match payload tenant
                    let subj_ok = msg.subject.as_str().ends_with(&ev.tenant_id.to_string());
                    if subj_ok && affects_cameras(&ev.kind) {
                        tracing::info!(tenant_id = %ev.tenant_id, kind = %ev.kind, version = ?ev.version, "config changed; scheduling reload");
                        let _ = tx.try_send(ev.tenant_id);
                    }
                }
                Err(e) => tracing::warn!(error = %e, "ignoring malformed config.changed"),
            }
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
        assert_eq!(v, vec![1, 5, 15, 30, 60, 60, 60, 60]);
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
