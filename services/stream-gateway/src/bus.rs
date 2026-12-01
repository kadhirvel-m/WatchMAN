//! Outbound messaging: JetStream publish with ack, falling back to the
//! bounded disk spool when NATS is unavailable (P04).

use crate::metrics::Metrics;
use crate::spool::{Spool, SpooledMessage};
use async_trait::async_trait;
use bytes::Bytes;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

#[derive(Debug, thiserror::Error)]
pub enum BusError {
    #[error("bus not connected")]
    NotConnected,
    #[error("publish failed: {0}")]
    Publish(String),
    #[error("publish timed out")]
    Timeout,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OutboundMessage {
    pub subject: String,
    pub payload: Bytes,
    /// JetStream de-duplication id (`Nats-Msg-Id`).
    pub msg_id: Option<String>,
    pub headers: Vec<(String, String)>,
}

#[async_trait]
pub trait MessageBus: Send + Sync {
    /// Publish and wait for the JetStream ack.
    async fn publish(&self, msg: &OutboundMessage) -> Result<(), BusError>;
    fn is_connected(&self) -> bool;
}

/// JetStream-backed bus.
pub struct NatsBus {
    client: async_nats::Client,
    js: async_nats::jetstream::Context,
}

impl NatsBus {
    pub fn new(client: async_nats::Client) -> Self {
        let js = async_nats::jetstream::new(client.clone());
        Self { client, js }
    }

    pub fn client(&self) -> &async_nats::Client {
        &self.client
    }

    pub fn jetstream(&self) -> &async_nats::jetstream::Context {
        &self.js
    }
}

#[async_trait]
impl MessageBus for NatsBus {
    async fn publish(&self, msg: &OutboundMessage) -> Result<(), BusError> {
        if !self.is_connected() {
            return Err(BusError::NotConnected);
        }
        let mut headers = async_nats::HeaderMap::new();
        if let Some(id) = &msg.msg_id {
            headers.insert("Nats-Msg-Id", id.as_str());
        }
        for (k, v) in &msg.headers {
            headers.insert(k.as_str(), v.as_str());
        }
        let ack = self
            .js
            .publish_with_headers(msg.subject.clone(), headers, msg.payload.clone())
            .await
            .map_err(|e| BusError::Publish(e.to_string()))?;
        ack.await.map_err(|e| BusError::Publish(e.to_string()))?;
        Ok(())
    }

    fn is_connected(&self) -> bool {
        matches!(
            self.client.connection_state(),
            async_nats::connection::State::Connected
        )
    }
}

/// In-memory bus for tests and for running without NATS.
#[derive(Default)]
pub struct MemoryBus {
    pub sent: Mutex<Vec<OutboundMessage>>,
    pub down: std::sync::atomic::AtomicBool,
}

impl MemoryBus {
    pub fn messages(&self) -> Vec<OutboundMessage> {
        self.sent.lock().map(|v| v.clone()).unwrap_or_default()
    }
    pub fn set_down(&self, down: bool) {
        self.down.store(down, std::sync::atomic::Ordering::SeqCst);
    }
}

#[async_trait]
impl MessageBus for MemoryBus {
    async fn publish(&self, msg: &OutboundMessage) -> Result<(), BusError> {
        if !self.is_connected() {
            return Err(BusError::NotConnected);
        }
        if let Ok(mut v) = self.sent.lock() {
            v.push(msg.clone());
        }
        Ok(())
    }
    fn is_connected(&self) -> bool {
        !self.down.load(std::sync::atomic::Ordering::SeqCst)
    }
}

/// Publisher with store-and-forward semantics.
pub struct Publisher {
    bus: Option<Arc<dyn MessageBus>>,
    spool: Mutex<Spool>,
    metrics: Arc<Metrics>,
    wake: Notify,
    publish_timeout: Duration,
}

impl Publisher {
    pub fn new(bus: Option<Arc<dyn MessageBus>>, spool: Spool, metrics: Arc<Metrics>) -> Self {
        let p = Self {
            bus,
            spool: Mutex::new(spool),
            metrics,
            wake: Notify::new(),
            publish_timeout: Duration::from_secs(5),
        };
        p.update_gauges();
        p
    }

    pub fn bus_connected(&self) -> bool {
        self.bus.as_ref().is_some_and(|b| b.is_connected())
    }

    pub fn spooled(&self) -> usize {
        self.spool.lock().map(|s| s.len()).unwrap_or(0)
    }

    fn update_gauges(&self) {
        if let Ok(s) = self.spool.lock() {
            self.metrics.spool_messages.set(s.len() as i64);
            self.metrics.spool_bytes.set(s.bytes() as i64);
        }
    }

    /// Publish now if possible, otherwise spool. Never fails the caller:
    /// losing a message is only possible when the spool overflows
    /// (counted in `wm_sg_spool_dropped_total`).
    pub async fn publish(&self, msg: OutboundMessage) {
        let backlog = self.spooled() > 0;
        if !backlog && let Some(bus) = &self.bus {
            match tokio::time::timeout(self.publish_timeout, bus.publish(&msg)).await {
                Ok(Ok(())) => {
                    self.metrics.bus_publish.with_label_values(&["ok"]).inc();
                    return;
                }
                Ok(Err(e)) => {
                    tracing::warn!(subject = %msg.subject, error = %e, "publish failed; spooling");
                }
                Err(_) => {
                    tracing::warn!(subject = %msg.subject, "publish timed out; spooling");
                }
            }
        }
        self.spool_msg(&msg);
        self.wake.notify_one();
    }

    fn spool_msg(&self, msg: &OutboundMessage) {
        let sm = SpooledMessage {
            subject: msg.subject.clone(),
            msg_id: msg.msg_id.clone(),
            headers: msg.headers.clone(),
            payload: String::from_utf8_lossy(&msg.payload).into_owned(),
        };
        let res = self.spool.lock().map(|mut s| s.push(&sm));
        match res {
            Ok(Ok(dropped)) => {
                self.metrics
                    .bus_publish
                    .with_label_values(&["spooled"])
                    .inc();
                if dropped > 0 {
                    self.metrics.spool_dropped.inc_by(dropped);
                    tracing::error!(dropped, "spool full: dropped oldest messages");
                }
            }
            Ok(Err(e)) => {
                self.metrics.bus_publish.with_label_values(&["lost"]).inc();
                tracing::error!(subject = %msg.subject, error = %e, "failed to spool message");
            }
            Err(_) => tracing::error!("spool mutex poisoned"),
        }
        self.update_gauges();
    }

    /// Replay spooled messages in order. Returns how many were delivered.
    pub async fn replay_once(&self) -> usize {
        let Some(bus) = &self.bus else { return 0 };
        let mut delivered = 0;
        loop {
            if !bus.is_connected() {
                return delivered;
            }
            let batch = self.spool.lock().map(|s| s.peek(64)).unwrap_or_default();
            if batch.is_empty() {
                return delivered;
            }
            for (seq, m) in batch {
                if m.subject.is_empty() {
                    if let Ok(mut s) = self.spool.lock() {
                        s.ack(seq);
                    }
                    continue;
                }
                let out = OutboundMessage {
                    subject: m.subject,
                    payload: Bytes::from(m.payload),
                    msg_id: m.msg_id,
                    headers: m.headers,
                };
                match tokio::time::timeout(self.publish_timeout, bus.publish(&out)).await {
                    Ok(Ok(())) => {
                        if let Ok(mut s) = self.spool.lock() {
                            s.ack(seq);
                        }
                        delivered += 1;
                        self.metrics
                            .bus_publish
                            .with_label_values(&["replayed"])
                            .inc();
                    }
                    _ => {
                        self.update_gauges();
                        return delivered;
                    }
                }
            }
            self.update_gauges();
        }
    }

    /// Background replay loop.
    pub async fn run_replay(self: Arc<Self>, cancel: CancellationToken) {
        loop {
            tokio::select! {
                () = cancel.cancelled() => return,
                () = self.wake.notified() => {},
                () = tokio::time::sleep(Duration::from_secs(2)) => {},
            }
            if self.spooled() > 0 {
                let n = self.replay_once().await;
                if n > 0 {
                    tracing::info!(replayed = n, remaining = self.spooled(), "spool replayed");
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn out(i: u32) -> OutboundMessage {
        OutboundMessage {
            subject: "wm.health.camera.t".into(),
            payload: Bytes::from(format!("{{\"i\":{i}}}")),
            msg_id: Some(format!("m{i}")),
            headers: vec![],
        }
    }

    #[tokio::test]
    async fn test_P04_publish_spools_when_nats_down_and_replays_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let bus = Arc::new(MemoryBus::default());
        let p = Publisher::new(
            Some(bus.clone() as Arc<dyn MessageBus>),
            Spool::open(dir.path(), 1 << 20).unwrap(),
            Arc::new(Metrics::new()),
        );
        p.publish(out(0)).await;
        assert_eq!(bus.messages().len(), 1);
        bus.set_down(true);
        p.publish(out(1)).await;
        p.publish(out(2)).await;
        assert_eq!(p.spooled(), 2);
        assert_eq!(p.replay_once().await, 0, "still down");
        bus.set_down(false);
        // a new message while backlog exists is queued behind it (FIFO)
        p.publish(out(3)).await;
        assert_eq!(p.spooled(), 3);
        assert_eq!(p.replay_once().await, 3);
        let ids: Vec<_> = bus
            .messages()
            .into_iter()
            .map(|m| m.msg_id.unwrap())
            .collect();
        assert_eq!(ids, vec!["m0", "m1", "m2", "m3"]);
        assert_eq!(p.spooled(), 0);
    }

    #[tokio::test]
    async fn test_P04_no_bus_configured_spools() {
        let dir = tempfile::tempdir().unwrap();
        let p = Publisher::new(
            None,
            Spool::open(dir.path(), 1 << 20).unwrap(),
            Arc::new(Metrics::new()),
        );
        p.publish(out(0)).await;
        assert_eq!(p.spooled(), 1);
    }
}
