//! Start-up resync of gateway-owned state (contract v1.2.1, §6 "arm state
//! storage"): arm overrides and bandwidth budgets live in the gateway database
//! (`sites.armed*`, `site_configs` kind `bandwidth`); a shard keeps them in
//! memory, so on start it pulls `GET {WM_GATEWAY_INTERNAL_URL}/internal/v1/stream-state`
//! (Bearer `WM_INTERNAL_API_TOKEN`) instead of waiting for the gateway's
//! 5-minute push. Retries with backoff until it succeeds once.

use crate::bandwidth::{BandwidthManager, BudgetRequest};
use crate::escrow::{ArmRequest, EscrowManager};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct StreamState {
    #[serde(default)]
    pub arm_states: Vec<Value>,
    #[serde(default)]
    pub bandwidth_budgets: Vec<Value>,
}

/// Split `{site_id, ...body}` into the site and the PUT body.
fn split(v: &Value) -> Option<(Uuid, Value)> {
    let mut m = v.as_object()?.clone();
    let site = m.remove("site_id")?.as_str()?.parse().ok()?;
    Some((site, Value::Object(m)))
}

/// Apply a snapshot; returns (arm states, budgets) applied.
pub fn apply(
    state: &StreamState,
    escrow: &EscrowManager,
    bandwidth: &BandwidthManager,
) -> (usize, usize) {
    let mut arms = 0;
    for v in &state.arm_states {
        let Some((site, body)) = split(v) else {
            continue;
        };
        match serde_json::from_value::<ArmRequest>(body) {
            Ok(req) => match escrow.set_arm(site, req) {
                Ok(_) => arms += 1,
                Err(e) => {
                    tracing::warn!(site_id = %site, error = %e, "stream-state arm entry rejected")
                }
            },
            Err(e) => {
                tracing::warn!(site_id = %site, error = %e, "stream-state arm entry malformed")
            }
        }
    }
    let mut budgets = 0;
    for v in &state.bandwidth_budgets {
        let Some((site, body)) = split(v) else {
            continue;
        };
        match serde_json::from_value::<BudgetRequest>(body) {
            Ok(req) => match bandwidth.set_budget(site, &req) {
                Ok(()) => budgets += 1,
                Err(e) => {
                    tracing::warn!(site_id = %site, error = %e, "stream-state budget rejected")
                }
            },
            Err(e) => tracing::warn!(site_id = %site, error = %e, "stream-state budget malformed"),
        }
    }
    (arms, budgets)
}

/// Fetch the snapshot once.
pub async fn fetch(
    client: &reqwest::Client,
    base: &str,
    token: &str,
) -> Result<StreamState, String> {
    let resp = client
        .get(format!("{base}/internal/v1/stream-state"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    resp.json::<StreamState>()
        .await
        .map_err(|e| e.without_url().to_string())
}

/// Pull until one snapshot is applied (backoff 2 s → 60 s), then return.
pub async fn sync_on_start(
    base: String,
    token: String,
    escrow: Arc<EscrowManager>,
    bandwidth: Arc<BandwidthManager>,
    cancel: CancellationToken,
) {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap_or_default();
    let mut delay = Duration::from_secs(2);
    loop {
        match fetch(&client, &base, &token).await {
            Ok(st) => {
                let (a, b) = apply(&st, &escrow, &bandwidth);
                bandwidth.tick().await;
                tracing::info!(
                    arm_states = a,
                    bandwidth_budgets = b,
                    "stream state pulled from the gateway"
                );
                return;
            }
            Err(e) => {
                tracing::warn!(error = %e, retry_in_s = delay.as_secs(), "stream state pull failed")
            }
        }
        tokio::select! {
            () = cancel.cancelled() => return,
            () = tokio::time::sleep(delay) => {}
        }
        delay = (delay * 2).min(Duration::from_secs(60));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderMap;

    #[test]
    fn splits_site_from_body() {
        let site = Uuid::new_v4();
        let v = serde_json::json!({"site_id": site, "tenant_id": Uuid::new_v4(), "armed": true, "until": null, "reason": "r", "actor": "gateway-snapshot"});
        let (s, body) = split(&v).unwrap();
        assert_eq!(s, site);
        assert!(body.get("site_id").is_none());
        let req: ArmRequest = serde_json::from_value(body).unwrap();
        assert_eq!(req.armed, Some(true));
        let b = serde_json::json!({"site_id": site, "tenant_id": Uuid::new_v4(), "mode": "auto", "monthly_mb": 5000, "total_cameras": 4});
        let (_, body) = split(&b).unwrap();
        let req: BudgetRequest = serde_json::from_value(body).unwrap();
        assert_eq!(req.total_cameras, Some(4));
        assert!(split(&serde_json::json!({"tenant_id": "x"})).is_none());
    }

    #[tokio::test]
    async fn fetch_sends_the_internal_token() {
        async fn h(headers: HeaderMap) -> (axum::http::StatusCode, String) {
            if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer tok") {
                return (axum::http::StatusCode::FORBIDDEN, String::new());
            }
            (axum::http::StatusCode::OK, r#"{"arm_states":[{"site_id":"6f1b8c2e-1111-4a2b-9c3d-000000000001"}],"bandwidth_budgets":[],"generated_at":"2026-12-04T10:00:00Z"}"#.into())
        }
        let app = axum::Router::new().route("/internal/v1/stream-state", axum::routing::get(h));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        tokio::spawn(async move {
            let _ = axum::serve(l, app).await;
        });
        let c = reqwest::Client::new();
        let st = fetch(&c, &base, "tok").await.unwrap();
        assert_eq!(st.arm_states.len(), 1);
        assert!(fetch(&c, &base, "wrong").await.unwrap_err().contains("403"));
    }
}
