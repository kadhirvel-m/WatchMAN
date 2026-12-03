//! Internal HTTP API (contracts §2). Cluster-only: protected by a shared
//! bearer token, designed to sit behind a NetworkPolicy / mTLS mesh.

use crate::bus::Publisher;
use crate::camera::StreamQuality;
use crate::clips::{ClipError, ClipRequest, ClipService};
use crate::config::Config;
use crate::media::frames::{FpsThrottle, Frame, resize_jpeg};
use crate::media::tools::grab_frame;
use crate::metrics::Metrics;
use crate::registry::Registry;
use crate::runtime::{CameraRuntime, rfc3339_ms};
use crate::supervisor::Command;
use axum::body::Body;
use axum::extract::{MatchedPath, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use bytes::{BufMut, Bytes, BytesMut};
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, broadcast};
use uuid::Uuid;

pub const TENANT_HEADER: &str = "x-wm-tenant-id";
pub(crate) const BOUNDARY: &str = "wmframe";

#[derive(Clone)]
pub struct AppState {
    pub cfg: Arc<Config>,
    pub registry: Arc<Registry>,
    pub clips: Arc<ClipService>,
    pub metrics: Arc<Metrics>,
    pub publisher: Arc<Publisher>,
    pub mjpeg_total: Arc<Semaphore>,
    pub emergency: Arc<crate::emergency::EmergencyState>,
    pub shutting_down: Arc<std::sync::atomic::AtomicBool>,
    pub media: Arc<crate::media_http::MediaServices>,
}

/// RFC 9457 problem+json error.
pub struct Problem {
    status: StatusCode,
    title: &'static str,
    detail: String,
    retry_after: Option<u64>,
}

impl Problem {
    pub(crate) fn new(status: StatusCode, title: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status,
            title,
            detail: detail.into(),
            retry_after: None,
        }
    }
    pub(crate) fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "Not Found", "camera not found")
    }
    pub(crate) fn retry(mut self, secs: u64) -> Self {
        self.retry_after = Some(secs);
        self
    }
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let body = json!({
            "type": "about:blank",
            "title": self.title,
            "status": self.status.as_u16(),
            "detail": self.detail,
        });
        let mut resp = (self.status, Json(body)).into_response();
        resp.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/problem+json"),
        );
        if let Some(s) = self.retry_after
            && let Ok(v) = HeaderValue::from_str(&s.to_string())
        {
            resp.headers_mut().insert(header::RETRY_AFTER, v);
        }
        resp
    }
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/v1/cameras", get(list_cameras))
        .route("/v1/cameras/{camera_id}/snapshot.jpg", get(snapshot))
        .route("/v1/cameras/{camera_id}/mjpeg", get(mjpeg))
        .route("/v1/cameras/{camera_id}/reconnect", post(reconnect))
        .route("/v1/clips", post(create_clip))
        .route("/v1/emergency", get(list_emergencies))
        .merge(crate::media_http::api_routes())
        .route_layer(middleware::from_fn_with_state(state.clone(), require_token));

    let metrics_route = if state.cfg.metrics_require_auth {
        Router::new()
            .route("/metrics", get(metrics))
            .route_layer(middleware::from_fn_with_state(state.clone(), require_token))
    } else {
        Router::new().route("/metrics", get(metrics))
    };

    Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .merge(metrics_route)
        .merge(api)
        .merge(crate::media_http::media_routes())
        .fallback(|| async { Problem::new(StatusCode::NOT_FOUND, "Not Found", "no such route") })
        .layer(middleware::from_fn_with_state(state.clone(), observe))
        .layer(tower_http::limit::RequestBodyLimitLayer::new(64 * 1024))
        .layer(
            tower_http::sensitive_headers::SetSensitiveRequestHeadersLayer::new([
                header::AUTHORIZATION,
            ]),
        )
        .with_state(state)
}

async fn observe(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map_or_else(|| "unmatched".to_owned(), |m| m.as_str().to_owned());
    let method = req.method().as_str().to_owned();
    let start = Instant::now();
    let resp = next.run(req).await;
    st.metrics
        .http_latency
        .with_label_values(&[&route, &method])
        .observe(start.elapsed().as_secs_f64());
    st.metrics
        .http_requests
        .with_label_values(&[&route, &method, resp.status().as_str()])
        .inc();
    resp
}

/// Active emergency commands seen on `WM_CTRL` (R2), optionally tenant-scoped.
async fn list_emergencies(State(st): State<AppState>, headers: HeaderMap) -> Response {
    let tenant = match tenant_scope(&headers) {
        Ok(t) => t,
        Err(p) => return p.into_response(),
    };
    let active: Vec<_> = st
        .emergency
        .snapshot(Utc::now())
        .into_iter()
        .filter(|a| {
            tenant.is_none_or(|t| {
                matches!(a.scope, crate::emergency::Scope::Global) || a.tenant_id == Some(t)
            })
        })
        .collect();
    Json(json!({ "shard": st.cfg.shard.index, "shards": st.cfg.shard.count, "active": active }))
        .into_response()
}

/// Constant-time bearer token check.
pub fn token_matches(expected: &str, headers: &HeaderMap) -> bool {
    let Some(v) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    let Some(tok) = v
        .strip_prefix("Bearer ")
        .or_else(|| v.strip_prefix("bearer "))
    else {
        return false;
    };
    let a = tok.trim().as_bytes();
    let b = expected.as_bytes();
    a.len() == b.len() && bool::from(a.ct_eq(b))
}

async fn require_token(State(st): State<AppState>, req: Request, next: Next) -> Response {
    if !token_matches(st.cfg.internal_token.expose(), req.headers()) {
        let mut r = Problem::new(
            StatusCode::UNAUTHORIZED,
            "Unauthorized",
            "missing or invalid bearer token",
        )
        .into_response();
        r.headers_mut()
            .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        return r;
    }
    next.run(req).await
}

pub(crate) fn tenant_scope(headers: &HeaderMap) -> Result<Option<Uuid>, Problem> {
    match headers.get(TENANT_HEADER) {
        None => Ok(None),
        Some(v) => v
            .to_str()
            .ok()
            .and_then(|s| Uuid::parse_str(s.trim()).ok())
            .map(Some)
            .ok_or_else(|| {
                Problem::new(
                    StatusCode::BAD_REQUEST,
                    "Bad Request",
                    "invalid X-WM-Tenant-Id",
                )
            }),
    }
}

/// Resolve a camera, enforcing the optional tenant scope (404 on mismatch
/// so other tenants' camera ids are not disclosed).
pub(crate) fn camera(
    st: &AppState,
    id: &str,
    headers: &HeaderMap,
) -> Result<Arc<CameraRuntime>, Problem> {
    let id = Uuid::parse_str(id).map_err(|_| Problem::not_found())?;
    let scope = tenant_scope(headers)?;
    let h = st.registry.get(id).ok_or_else(Problem::not_found)?;
    if scope.is_some_and(|t| t != h.runtime.tenant_id) {
        return Err(Problem::not_found());
    }
    Ok(h.runtime.clone())
}

async fn healthz() -> impl IntoResponse {
    Json(json!({"status": "ok"}))
}

async fn readyz(State(st): State<AppState>) -> Response {
    let loaded = st.registry.is_loaded();
    let disk_ok = tokio::fs::metadata(&st.cfg.data_dir).await.is_ok();
    let shutting = st.shutting_down.load(Ordering::Relaxed);
    let ready = loaded && disk_ok && !shutting;
    let body = json!({
        "ready": ready,
        "registry_loaded": loaded,
        "cameras": st.registry.len(),
        "data_dir_ok": disk_ok,
        "nats_connected": st.publisher.bus_connected(),
        "spooled_messages": st.publisher.spooled(),
        "shutting_down": shutting,
    });
    let code = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (code, Json(body)).into_response()
}

async fn metrics(State(st): State<AppState>) -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/plain; version=0.0.4")],
        st.metrics.render(),
    )
}

#[derive(Deserialize)]
struct ListQuery {
    tenant_id: Option<Uuid>,
}

async fn list_cameras(
    State(st): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ListQuery>,
) -> Result<Response, Problem> {
    let scope = tenant_scope(&headers)?;
    if let (Some(a), Some(b)) = (scope, q.tenant_id)
        && a != b
    {
        return Ok(Json(json!({"cameras": []})).into_response());
    }
    let filter = scope.or(q.tenant_id);
    let mut cams: Vec<_> = st
        .registry
        .all()
        .into_iter()
        .filter(|h| filter.is_none_or(|t| h.runtime.tenant_id == t))
        .map(|h| h.runtime.status())
        .collect();
    cams.sort_by(|a, b| (a.tenant_id, &a.name).cmp(&(b.tenant_id, &b.name)));
    Ok(Json(json!({"cameras": cams})).into_response())
}

#[derive(Deserialize)]
struct SnapshotQuery {
    quality: Option<String>,
    max_age_s: Option<u64>,
}

pub(crate) fn jpeg_response(
    jpeg: Bytes,
    ts: chrono::DateTime<Utc>,
    quality: StreamQuality,
) -> Response {
    let mut r = Response::new(Body::from(jpeg));
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(v) = HeaderValue::from_str(&rfc3339_ms(ts)) {
        h.insert("x-wm-frame-ts", v);
    }
    h.insert("x-wm-quality", HeaderValue::from_static(quality.as_str()));
    r
}

async fn snapshot(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<SnapshotQuery>,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let quality = match q.quality.as_deref() {
        None => StreamQuality::Sub,
        Some(s) => s
            .parse()
            .map_err(|e: String| Problem::new(StatusCode::BAD_REQUEST, "Bad Request", e))?,
    };
    let max_age = Duration::from_secs(q.max_age_s.unwrap_or(10).clamp(1, 300));

    if quality == StreamQuality::Main {
        // Grab from the newest main segment: no extra DVR session.
        let newest = rt
            .main_store
            .lock()
            .ok()
            .and_then(|s| s.index.newest().cloned());
        if let Some(seg) = newest
            && (Utc::now() - seg.end).to_std().unwrap_or_default()
                <= max_age + Duration::from_secs(5)
        {
            match grab_frame(&st.cfg.ffmpeg_path, &seg.path, 3).await {
                Ok(jpeg) if !jpeg.is_empty() => {
                    return Ok(jpeg_response(
                        Bytes::from(jpeg),
                        seg.start,
                        StreamQuality::Main,
                    ));
                }
                Ok(_) | Err(_) => tracing::debug!("main snapshot grab failed; falling back to sub"),
            }
        }
    }
    let frame = rt.frames.latest().ok_or_else(|| {
        Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service Unavailable",
            "no frame available yet",
        )
        .retry(2)
    })?;
    let age = (Utc::now() - frame.received_at)
        .to_std()
        .unwrap_or_default();
    if age > max_age {
        return Err(Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service Unavailable",
            format!(
                "latest frame is {}s old (camera {})",
                age.as_secs(),
                rt.status().state
            ),
        )
        .retry(5));
    }
    Ok(jpeg_response(
        frame.jpeg,
        frame.received_at,
        StreamQuality::Sub,
    ))
}

#[derive(Deserialize)]
struct MjpegQuery {
    fps: Option<u32>,
    width: Option<u32>,
}

struct MjpegState {
    rx: broadcast::Receiver<Frame>,
    first: Option<Frame>,
    throttle: FpsThrottle,
    width: Option<u32>,
    hook: Option<FrameHook>,
    rt: Arc<CameraRuntime>,
    _global: OwnedSemaphorePermit,
    idle_timeout: Duration,
}

impl Drop for MjpegState {
    fn drop(&mut self) {
        self.rt.mjpeg_clients.fetch_sub(1, Ordering::Relaxed);
    }
}

pub(crate) fn mjpeg_part(jpeg: &[u8], ts: chrono::DateTime<Utc>) -> Bytes {
    let mut b = BytesMut::with_capacity(jpeg.len() + 160);
    b.put_slice(format!(
        "--{BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nX-WM-Frame-Ts: {}\r\n\r\n",
        jpeg.len(),
        rfc3339_ms(ts)
    ).as_bytes());
    b.put_slice(jpeg);
    b.put_slice(b"\r\n");
    b.freeze()
}

async fn mjpeg(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<MjpegQuery>,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let fps = q.fps.unwrap_or(5);
    if !(1..=15).contains(&fps) {
        return Err(Problem::new(
            StatusCode::BAD_REQUEST,
            "Bad Request",
            "fps must be 1..15",
        ));
    }
    if let Some(w) = q.width
        && !(64..=3840).contains(&w)
    {
        return Err(Problem::new(
            StatusCode::BAD_REQUEST,
            "Bad Request",
            "width must be 64..3840",
        ));
    }
    mjpeg_response(&st, rt, fps, q.width, None)
}

/// Per-frame hook (live session activity / byte accounting).
pub(crate) type FrameHook = Arc<dyn Fn(usize) + Send + Sync>;

/// MJPEG stream from the shared frame hub (no extra DVR session, V03).
pub(crate) fn mjpeg_response(
    st: &AppState,
    rt: Arc<CameraRuntime>,
    fps: u32,
    width: Option<u32>,
    hook: Option<FrameHook>,
) -> Result<Response, Problem> {
    let global = st.mjpeg_total.clone().try_acquire_owned().map_err(|_| {
        Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service Unavailable",
            "too many MJPEG streams",
        )
        .retry(5)
    })?;
    let prev = rt.mjpeg_clients.fetch_add(1, Ordering::Relaxed);
    if prev >= st.cfg.mjpeg_max_clients_per_camera {
        rt.mjpeg_clients.fetch_sub(1, Ordering::Relaxed);
        return Err(Problem::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too Many Requests",
            "too many MJPEG subscribers for this camera",
        )
        .retry(5));
    }
    let state = MjpegState {
        rx: rt.frames.subscribe(),
        first: rt
            .frames
            .latest()
            .filter(|f| (Utc::now() - f.received_at).num_seconds() < 5),
        throttle: FpsThrottle::new(fps),
        width,
        hook,
        rt: rt.clone(),
        _global: global,
        idle_timeout: Duration::from_secs(60),
    };
    let stream = futures::stream::unfold(state, |mut s| async move {
        loop {
            let frame = match s.first.take() {
                Some(f) => f,
                None => match tokio::time::timeout(s.idle_timeout, s.rx.recv()).await {
                    Ok(Ok(f)) => f,
                    Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
                    // camera removed or no frames for a minute: end the stream
                    Ok(Err(broadcast::error::RecvError::Closed)) | Err(_) => return None,
                },
            };
            if !s.throttle.accept(frame.received_at) {
                continue;
            }
            let jpeg = match s.width {
                Some(w) if frame.width > w => {
                    let src = frame.jpeg.clone();
                    match tokio::task::spawn_blocking(move || resize_jpeg(&src, w, 80)).await {
                        Ok(Ok(b)) => b,
                        _ => frame.jpeg.clone(),
                    }
                }
                _ => frame.jpeg.clone(),
            };
            let part = mjpeg_part(&jpeg, frame.received_at);
            if let Some(h) = &s.hook {
                h(part.len());
            }
            return Some((Ok::<Bytes, std::io::Error>(part), s));
        }
    });
    let mut resp = Response::new(Body::from_stream(stream));
    let h = resp.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&format!("multipart/x-mixed-replace; boundary={BOUNDARY}"))
    {
        h.insert(header::CONTENT_TYPE, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(resp)
}

async fn reconnect(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let h = st.registry.get(rt.id).ok_or_else(Problem::not_found)?;
    if !h.try_send(Command::Reconnect) {
        return Err(Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service Unavailable",
            "supervisor busy",
        )
        .retry(1));
    }
    tracing::info!(camera_id = %rt.id, tenant_id = %rt.tenant_id, "reconnect requested via API");
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({"camera_id": rt.id, "status": "reconnecting"})),
    )
        .into_response())
}

async fn create_clip(
    State(st): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Problem> {
    let req: ClipRequest = serde_json::from_slice(&body).map_err(|e| {
        Problem::new(
            StatusCode::BAD_REQUEST,
            "Bad Request",
            format!("invalid clip request: {e}"),
        )
    })?;
    if let Some(t) = tenant_scope(&headers)?
        && t != req.tenant_id
    {
        return Err(Problem::not_found());
    }
    match st.clips.precheck(&req) {
        Ok(_) => {}
        Err(ClipError::CameraNotFound) => return Err(Problem::not_found()),
        Err(e) => {
            return Err(Problem::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Unprocessable Entity",
                e.to_string(),
            ));
        }
    }
    let request_id = req.request_id;
    if let Some(done) = st.clips.cached(request_id) {
        return Ok((StatusCode::OK, Json(done)).into_response());
    }
    let clips = st.clips.clone();
    tokio::spawn(async move {
        // HTTP-originated requests retry transient failures in-process.
        for attempt in 0..4u32 {
            let last = attempt == 3;
            match clips.process(req.clone(), last).await {
                Ok(_) | Err(ClipError::InProgress) => return,
                Err(e) => {
                    tracing::warn!(request_id = %request_id, attempt, error = %e, "clip attempt failed");
                    tokio::time::sleep(Duration::from_secs(5 * u64::from(attempt + 1))).await;
                }
            }
        }
    });
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({"request_id": request_id, "status": "accepted"})),
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bearer_token_check() {
        let mut h = HeaderMap::new();
        assert!(!token_matches("secret", &h));
        h.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer secret"),
        );
        assert!(token_matches("secret", &h));
        h.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer secreT"),
        );
        assert!(!token_matches("secret", &h));
        h.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Basic secret"),
        );
        assert!(!token_matches("secret", &h));
    }

    /// Contract §2: the gateway's snapshot proxy (services/gateway
    /// internal/adapters/streamgw) reads `X-WM-Frame-Ts` as RFC 3339 with
    /// milliseconds in UTC and expects `image/jpeg`.
    #[test]
    fn snapshot_response_contract() {
        let ts = chrono::DateTime::parse_from_rfc3339("2026-12-02T09:15:30.123456Z")
            .unwrap()
            .with_timezone(&Utc);
        let r = jpeg_response(
            Bytes::from_static(b"\xFF\xD8\xFF\xD9"),
            ts,
            StreamQuality::Sub,
        );
        let h = r.headers();
        assert_eq!(h.get(header::CONTENT_TYPE).unwrap(), "image/jpeg");
        assert_eq!(h.get("X-WM-Frame-Ts").unwrap(), "2026-12-02T09:15:30.123Z");
        assert_eq!(h.get("x-wm-quality").unwrap(), "sub");
        assert_eq!(h.get(header::CACHE_CONTROL).unwrap(), "no-store");
    }

    #[test]
    fn mjpeg_part_format() {
        let ts = Utc::now();
        let p = mjpeg_part(b"JPEG", ts);
        let s = String::from_utf8_lossy(&p);
        assert!(s.starts_with(
            "--wmframe\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\nX-WM-Frame-Ts: "
        ));
        assert!(s.ends_with("\r\n\r\nJPEG\r\n"));
    }
}
