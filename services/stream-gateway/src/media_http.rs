//! HTTP surface for live sessions, recorded playback, recorder health,
//! evidence escrow and bandwidth budgets.
//!
//! * `api_routes()` – bearer-protected internal API (called by the Go gateway).
//! * `media_routes()` – `/v1/media/{camera_id}/{token}/…`, authorised only by
//!   the signed media token in the path (browser/mobile fetches proxied by the
//!   gateway / Cloudflare). No bearer token: the media token is short-lived,
//!   HMAC-signed, bound to tenant + camera + session, and the session must
//!   still be open on this shard.

use crate::bandwidth::{BandwidthManager, BudgetRequest};
use crate::camera::StreamQuality;
use crate::escrow::{ArmRequest, EscrowManager, HintRequest};
use crate::hls::{self, FragmentCache, PlaylistKind, PlaylistSeg, SegmentSource, Variant};
use crate::http::{
    AppState, FrameHook, Problem, camera, jpeg_response, mjpeg_response, tenant_scope,
};
use crate::live::{CreateLiveRequest, LiveError, LiveManager, LiveMode, LiveSession};
use crate::media_token::TokenError;
use crate::playback::{CreatePlaybackRequest, PlaybackError, PlaybackManager, PlaybackSession};
use crate::recorder::health::RecorderHub;
use crate::runtime::CameraRuntime;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Everything the media/ops routes need.
pub struct MediaServices {
    pub live: Arc<LiveManager>,
    pub playback: Arc<PlaybackManager>,
    pub recorders: Arc<RecorderHub>,
    pub escrow: Arc<EscrowManager>,
    pub bandwidth: Arc<BandwidthManager>,
    pub cache: Arc<FragmentCache>,
}

pub fn api_routes() -> Router<AppState> {
    Router::new()
        .route(
            "/v1/cameras/{camera_id}/live-sessions",
            post(create_live).get(list_live),
        )
        .route(
            "/v1/cameras/{camera_id}/live-sessions/{session_id}",
            get(get_live).delete(delete_live),
        )
        .route(
            "/v1/cameras/{camera_id}/live-sessions/{session_id}/renew",
            post(renew_live),
        )
        .route("/v1/cameras/{camera_id}/recordings", get(recordings))
        .route("/v1/cameras/{camera_id}/playback", post(create_playback))
        .route(
            "/v1/cameras/{camera_id}/playback/{playback_id}",
            get(get_playback).delete(delete_playback),
        )
        .route("/v1/cameras/{camera_id}/escrow/hints", post(escrow_hint))
        .route("/v1/sites/{site_id}/arm-state", get(get_arm).put(put_arm))
        .route(
            "/v1/sites/{site_id}/bandwidth-budget",
            get(get_budget).put(put_budget),
        )
        .route("/v1/bandwidth", get(list_bandwidth))
        .route("/v1/recorders", get(list_recorders))
        .route("/v1/recorders/{recorder_id}/health", get(recorder_health))
}

pub fn media_routes() -> Router<AppState> {
    Router::new()
        .route("/v1/media/{camera_id}/{token}/index.m3u8", get(master))
        .route(
            "/v1/media/{camera_id}/{token}/live/{file}",
            get(live_playlist),
        )
        .route(
            "/v1/media/{camera_id}/{token}/live/{q}/{file}",
            get(live_file),
        )
        .route("/v1/media/{camera_id}/{token}/mjpeg", get(media_mjpeg))
        .route(
            "/v1/media/{camera_id}/{token}/snapshot.jpg",
            get(media_snapshot),
        )
        .route("/v1/media/{camera_id}/{token}/vod.m3u8", get(vod_playlist))
        .route("/v1/media/{camera_id}/{token}/pb/{file}", get(vod_file))
        .route("/v1/media/{camera_id}/{token}/playback.mp4", get(vod_mp4))
}

fn bad(detail: impl Into<String>) -> Problem {
    Problem::new(StatusCode::BAD_REQUEST, "Bad Request", detail)
}

fn parse_id(s: &str) -> Result<Uuid, Problem> {
    Uuid::parse_str(s).map_err(|_| Problem::not_found())
}

fn live_err(e: LiveError) -> Problem {
    match e {
        LiveError::CameraNotFound => Problem::not_found(),
        LiveError::SessionNotFound => {
            Problem::new(StatusCode::NOT_FOUND, "Not Found", "live session not found")
        }
        LiveError::TooManySessions => Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service Unavailable",
            e.to_string(),
        )
        .retry(10),
        LiveError::Invalid(d) => bad(d),
    }
}

fn pb_err(e: PlaybackError) -> Problem {
    match e {
        PlaybackError::Invalid(d) => bad(d),
        PlaybackError::CameraNotFound => Problem::not_found(),
        PlaybackError::NotFound => {
            Problem::new(StatusCode::NOT_FOUND, "Not Found", "playback not found")
        }
        PlaybackError::NoRecording => Problem::new(
            StatusCode::NOT_FOUND,
            "No Recording",
            "no recording in the requested range",
        ),
        PlaybackError::Unavailable(d) => {
            Problem::new(StatusCode::SERVICE_UNAVAILABLE, "Service Unavailable", d).retry(10)
        }
    }
}

fn json_body<T: serde::de::DeserializeOwned>(body: &Bytes) -> Result<T, Problem> {
    if body.is_empty() {
        return serde_json::from_slice(b"{}").map_err(|e| bad(format!("invalid JSON body: {e}")));
    }
    serde_json::from_slice(body).map_err(|e| bad(format!("invalid JSON body: {e}")))
}

// ------------------------------------------------------------ live sessions

async fn create_live(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let req: CreateLiveRequest = json_body(&body)?;
    let v = st.media.live.create(&rt, &req).map_err(live_err)?;
    Ok((StatusCode::CREATED, Json(v)).into_response())
}

async fn list_live(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let list: Vec<_> = st
        .media
        .live
        .list(Some(rt.id))
        .iter()
        .map(|s| {
            json!({
                "session_id": s.id,
                "mode": s.mode,
                "quality": s.quality,
                "purpose": s.purpose,
                "viewer_ref": s.viewer_ref,
                "started_at": crate::runtime::rfc3339_ms(s.started_at),
                "expires_at": crate::runtime::rfc3339_ms(s.expires_at),
                "idle_seconds": s.idle_for().as_secs(),
                "bytes_served": s.bytes_served.load(Ordering::Relaxed),
            })
        })
        .collect();
    Ok(
        Json(
            json!({"camera_id": rt.id, "viewers": st.media.live.viewers(rt.id), "sessions": list}),
        )
        .into_response(),
    )
}

async fn get_live(
    State(st): State<AppState>,
    Path((id, sid)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let sid = parse_id(&sid)?;
    let s = st
        .media
        .live
        .get(sid)
        .filter(|s| s.camera_id == rt.id)
        .ok_or_else(|| live_err(LiveError::SessionNotFound))?;
    Ok(Json(st.media.live.view(&s, &rt)).into_response())
}

async fn renew_live(
    State(st): State<AppState>,
    Path((id, sid)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let v = st
        .media
        .live
        .renew(rt.id, parse_id(&sid)?)
        .map_err(live_err)?;
    Ok(Json(v).into_response())
}

async fn delete_live(
    State(st): State<AppState>,
    Path((id, sid)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    st.media
        .live
        .close(rt.id, parse_id(&sid)?, "closed")
        .map_err(live_err)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ------------------------------------------------------- recordings/playback

#[derive(Deserialize)]
struct RecQuery {
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    source: Option<String>,
}

async fn recordings(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    q: Result<Query<RecQuery>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let Query(q) = q.map_err(|e| bad(format!("from/to (RFC 3339) required: {e}")))?;
    let cfg = st
        .registry
        .get(rt.id)
        .ok_or_else(Problem::not_found)?
        .config();
    let v = st
        .media
        .playback
        .recordings(&rt, &cfg, q.from, q.to, q.source.as_deref())
        .await
        .map_err(pb_err)?;
    Ok(Json(v).into_response())
}

async fn create_playback(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let req: CreatePlaybackRequest = json_body(&body)?;
    let cfg = st
        .registry
        .get(rt.id)
        .ok_or_else(Problem::not_found)?
        .config();
    let v = st
        .media
        .playback
        .create(&rt, &cfg, &req)
        .await
        .map_err(pb_err)?;
    Ok((StatusCode::CREATED, Json(v)).into_response())
}

async fn get_playback(
    State(st): State<AppState>,
    Path((id, pid)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let s = st
        .media
        .playback
        .get(parse_id(&pid)?)
        .filter(|s| s.camera_id == rt.id)
        .ok_or_else(|| pb_err(PlaybackError::NotFound))?;
    s.touch();
    Ok(Json(st.media.playback.view(&s)).into_response())
}

async fn delete_playback(
    State(st): State<AppState>,
    Path((id, pid)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    st.media
        .playback
        .close(rt.id, parse_id(&pid)?, "closed")
        .map_err(pb_err)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ------------------------------------------------------------- escrow / arm

async fn escrow_hint(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Problem> {
    let rt = camera(&st, &id, &headers)?;
    let req: HintRequest = json_body(&body)?;
    let v = st.media.escrow.hint(&rt, &req).map_err(bad)?;
    Ok((StatusCode::ACCEPTED, Json(v)).into_response())
}

/// Site-level writes: body tenant must match this shard's cameras of the
/// site (if any) and the optional tenant scope header.
fn check_site_tenant(
    st: &AppState,
    headers: &HeaderMap,
    site: Uuid,
    tenant: Uuid,
) -> Result<usize, Problem> {
    if tenant_scope(headers)?.is_some_and(|t| t != tenant) {
        return Err(Problem::not_found());
    }
    let cams: Vec<_> = st
        .registry
        .all()
        .into_iter()
        .filter(|h| h.runtime.site_id == site)
        .collect();
    if cams.iter().any(|h| h.runtime.tenant_id != tenant) {
        return Err(Problem::new(
            StatusCode::NOT_FOUND,
            "Not Found",
            "site not found",
        ));
    }
    Ok(cams.len())
}

fn site_visible(st: &AppState, headers: &HeaderMap, site: Uuid) -> Result<(), Problem> {
    let scope = tenant_scope(headers)?;
    let any = st
        .registry
        .all()
        .into_iter()
        .find(|h| h.runtime.site_id == site);
    match any {
        Some(h) if scope.is_none_or(|t| t == h.runtime.tenant_id) => Ok(()),
        _ => Err(Problem::new(
            StatusCode::NOT_FOUND,
            "Not Found",
            "site has no cameras on this shard",
        )),
    }
}

async fn put_arm(
    State(st): State<AppState>,
    Path(site): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Problem> {
    let site = parse_id(&site)?;
    let req: ArmRequest = json_body(&body)?;
    let n = check_site_tenant(&st, &headers, site, req.tenant_id)?;
    let ov = st.media.escrow.set_arm(site, req).map_err(bad)?;
    Ok(Json(json!({
        "site_id": site,
        "override": ov,
        "cameras_on_shard": n,
        "status": st.media.escrow.site_status(site),
    }))
    .into_response())
}

async fn get_arm(
    State(st): State<AppState>,
    Path(site): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let site = parse_id(&site)?;
    site_visible(&st, &headers, site)?;
    let s = st
        .media
        .escrow
        .site_status(site)
        .ok_or_else(Problem::not_found)?;
    Ok(Json(json!({
        "site_id": s.site_id,
        "tenant_id": s.tenant_id,
        "armed": s.armed,
        "source": s.source,
        "override": s.override_,
        "schedule": s.schedule,
        "cameras": s.cameras,
        "cameras_armed": s.cameras_armed,
        "spool_items": st.media.escrow.spool_len(),
    }))
    .into_response())
}

// ---------------------------------------------------------------- bandwidth

async fn put_budget(
    State(st): State<AppState>,
    Path(site): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Problem> {
    let site = parse_id(&site)?;
    let req: BudgetRequest = json_body(&body)?;
    let n = check_site_tenant(&st, &headers, site, req.tenant_id)?;
    st.media.bandwidth.set_budget(site, &req).map_err(bad)?;
    // apply right away
    st.media.bandwidth.tick().await;
    Ok(Json(json!({
        "site_id": site,
        "cameras_on_shard": n,
        "report": st.media.bandwidth.report(site),
    }))
    .into_response())
}

async fn get_budget(
    State(st): State<AppState>,
    Path(site): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let site = parse_id(&site)?;
    site_visible(&st, &headers, site)?;
    let r = st
        .media
        .bandwidth
        .report(site)
        .ok_or_else(Problem::not_found)?;
    Ok(Json(r).into_response())
}

async fn list_bandwidth(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let scope = tenant_scope(&headers)?;
    let v: Vec<_> = st
        .media
        .bandwidth
        .sample_view()
        .into_iter()
        .filter(|r| scope.is_none_or(|t| t == r.tenant_id))
        .collect();
    Ok(Json(json!({"sites": v})).into_response())
}

// ----------------------------------------------------------------- recorders

async fn list_recorders(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let scope = tenant_scope(&headers)?;
    let v: Vec<_> = st
        .media
        .recorders
        .owned()
        .into_iter()
        .filter(|r| scope.is_none_or(|t| t == r.tenant_id))
        .map(|r| {
            json!({
                "recorder_id": r.recorder_id,
                "tenant_id": r.tenant_id,
                "site_id": r.site_id,
                "vendor": r.vendor,
                "api": r.api().as_str(),
                "channels": r.channels.len(),
                "health": st.media.recorders.last_health(r.recorder_id),
            })
        })
        .collect();
    Ok(Json(json!({"recorders": v})).into_response())
}

async fn recorder_health(
    State(st): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let id = parse_id(&id)?;
    let scope = tenant_scope(&headers)?;
    let info = st
        .registry
        .recorder(id)
        .filter(|r| scope.is_none_or(|t| t == r.tenant_id))
        .ok_or_else(|| Problem::new(StatusCode::NOT_FOUND, "Not Found", "recorder not found"))?;
    if !st.cfg.shard.owns(&info.recorder_id) {
        return Err(Problem::new(
            StatusCode::MISDIRECTED_REQUEST,
            "Misdirected Request",
            format!(
                "recorder is polled by shard {}",
                crate::shard::owner_of(&info.recorder_id, st.cfg.shard.count)
            ),
        ));
    }
    match st.media.recorders.last_health(id) {
        Some(h) => Ok(Json(h).into_response()),
        None => Err(Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service Unavailable",
            "recorder not polled yet",
        )
        .retry(30)),
    }
}

// --------------------------------------------------------------- media (token)

fn token_problem(st: &AppState, kind: &str, e: TokenError) -> Problem {
    let (code, title, reason) = match e {
        TokenError::Malformed => (StatusCode::FORBIDDEN, "Forbidden", "malformed"),
        TokenError::BadSignature => (StatusCode::FORBIDDEN, "Forbidden", "bad_signature"),
        TokenError::Expired => (StatusCode::UNAUTHORIZED, "Unauthorized", "expired"),
        TokenError::Mismatch => (StatusCode::FORBIDDEN, "Forbidden", "wrong_resource"),
        TokenError::Revoked => (StatusCode::GONE, "Gone", "session_closed"),
    };
    st.metrics
        .ext
        .media_token_rejected
        .with_label_values(&[reason])
        .inc();
    st.metrics
        .ext
        .media_requests
        .with_label_values(&[kind, code.as_str()])
        .inc();
    Problem::new(code, title, e.to_string())
}

fn live_auth(
    st: &AppState,
    cam: &str,
    token: &str,
    kind: &str,
) -> Result<(Arc<LiveSession>, Arc<CameraRuntime>), Problem> {
    let id = parse_id(cam)?;
    let s = st
        .media
        .live
        .authorize(id, token)
        .map_err(|e| token_problem(st, kind, e))?;
    let h = st.registry.get(id).ok_or_else(Problem::not_found)?;
    Ok((s, h.runtime.clone()))
}

fn pb_auth(
    st: &AppState,
    cam: &str,
    token: &str,
    kind: &str,
) -> Result<Arc<PlaybackSession>, Problem> {
    let id = parse_id(cam)?;
    st.media
        .playback
        .authorize(id, token)
        .map_err(|e| token_problem(st, kind, e))
}

fn served(st: &AppState, kind: &str, n: usize) {
    st.metrics
        .ext
        .media_requests
        .with_label_values(&[kind, "200"])
        .inc();
    st.metrics
        .ext
        .media_bytes_served
        .with_label_values(&[kind])
        .inc_by(n as u64);
}

fn bytes_response(body: Bytes, ct: &'static str, cache: &'static str) -> Response {
    let mut r = Response::new(Body::from(body));
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    h.insert("access-control-allow-origin", HeaderValue::from_static("*"));
    r
}

const M3U8: &str = "application/vnd.apple.mpegurl";

fn allowed_quality(s: &LiveSession, q: StreamQuality) -> bool {
    s.mode == LiveMode::Hls
        && match q {
            StreamQuality::Sub => s.include_sub,
            StreamQuality::Main => s.include_main,
        }
}

async fn master(
    State(st): State<AppState>,
    Path((cam, token)): Path<(String, String)>,
) -> Result<Response, Problem> {
    let (s, rt) = live_auth(&st, &cam, &token, "playlist")?;
    if s.mode != LiveMode::Hls {
        return Err(Problem::new(
            StatusCode::NOT_FOUND,
            "Not Found",
            "session is not HLS",
        ));
    }
    let mut variants = Vec::new();
    for (q, inc, name) in [
        (StreamQuality::Sub, s.include_sub, "sub"),
        (StreamQuality::Main, s.include_main, "main"),
    ] {
        if !inc {
            continue;
        }
        let (kbps, w, hgt) = rt
            .store(q)
            .lock()
            .map(|st| {
                let m = st.index.newest().map(|n| n.media.clone());
                (
                    st.bitrate_kbps(),
                    m.as_ref().map_or(0, |m| m.width),
                    m.as_ref().map_or(0, |m| m.height),
                )
            })
            .unwrap_or((0, 0, 0));
        let default_kbps = if q == StreamQuality::Main { 2048 } else { 512 };
        variants.push(Variant {
            uri: format!("live/{name}.m3u8"),
            bandwidth_bps: u64::from(if kbps > 0 { kbps } else { default_kbps }) * 1100,
            width: w,
            height: hgt,
            name,
        });
    }
    let body = hls::master_playlist(&variants);
    served(&st, "playlist", body.len());
    Ok(bytes_response(Bytes::from(body), M3U8, "no-cache"))
}

#[derive(Deserialize)]
struct BlockQuery {
    #[serde(rename = "_HLS_msn")]
    msn: Option<u64>,
    #[serde(rename = "_HLS_part")]
    _part: Option<u64>,
}

fn parse_q(s: &str) -> Option<StreamQuality> {
    match s {
        "sub" => Some(StreamQuality::Sub),
        "main" => Some(StreamQuality::Main),
        _ => None,
    }
}

fn newest_seq(rt: &CameraRuntime, q: StreamQuality) -> Option<u64> {
    rt.store(q).lock().ok()?.index.newest().map(|m| m.seq)
}

async fn live_playlist(
    State(st): State<AppState>,
    Path((cam, token, file)): Path<(String, String, String)>,
    Query(bq): Query<BlockQuery>,
) -> Result<Response, Problem> {
    let (s, rt) = live_auth(&st, &cam, &token, "playlist")?;
    let q = file
        .strip_suffix(".m3u8")
        .and_then(parse_q)
        .filter(|q| allowed_quality(&s, *q))
        .ok_or_else(|| Problem::new(StatusCode::NOT_FOUND, "Not Found", "no such rendition"))?;
    // LL-HLS blocking playlist reload (`_HLS_msn`)
    if let Some(msn) = bq.msn {
        let newest = newest_seq(&rt, q).unwrap_or(0);
        if msn > newest + 3 {
            return Err(bad("_HLS_msn too far in the future"));
        }
        let deadline =
            Instant::now() + Duration::from_secs(u64::from(st.cfg.segment_seconds) * 3 + 2);
        while newest_seq(&rt, q).is_none_or(|n| n < msn) && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(150)).await;
            s.touch();
        }
    }
    let n = st.cfg.live.playlist_segments;
    let mut segs: Vec<PlaylistSeg> = rt
        .store(q)
        .lock()
        .map(|st| {
            let v: Vec<_> = st.index.iter().collect();
            v[v.len().saturating_sub(n)..]
                .iter()
                .map(|m| PlaylistSeg::from_meta(m))
                .collect()
        })
        .unwrap_or_default();
    segs.retain(|p| hls::valid_sig(&p.sig));
    if segs.is_empty() {
        return Err(Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service Unavailable",
            "no live segments yet",
        )
        .retry(2));
    }
    let (disc0, discs): (u64, Vec<bool>) = st
        .media
        .live
        .timeline_mut(rt.id, q, |t| {
            t.observe(&segs);
            (
                t.sequence_before(segs[0].seq),
                segs.iter().map(|p| t.is_disc(p.seq)).collect(),
            )
        })
        .unwrap_or((0, vec![false; segs.len()]));
    let body = hls::media_playlist(
        &segs,
        &PlaylistKind::Live { blocking: true },
        disc0,
        |i, _| discs.get(i).copied().unwrap_or(false),
        |p| format!("{}/{}.m4s", q.as_str(), p.seq),
        |sig| format!("{}/init-{sig}.mp4", q.as_str()),
    );
    served(&st, "playlist", body.len());
    s.bytes_served
        .fetch_add(body.len() as u64, Ordering::Relaxed);
    Ok(bytes_response(Bytes::from(body), M3U8, "no-cache"))
}

enum MediaFile {
    Init(String),
    Seg(u64),
}

fn parse_media_file(f: &str) -> Option<MediaFile> {
    if let Some(sig) = f.strip_prefix("init-").and_then(|r| r.strip_suffix(".mp4")) {
        return hls::valid_sig(sig).then(|| MediaFile::Init(sig.to_owned()));
    }
    f.strip_suffix(".m4s")?.parse().ok().map(MediaFile::Seg)
}

async fn live_file(
    State(st): State<AppState>,
    Path((cam, token, q, file)): Path<(String, String, String, String)>,
) -> Result<Response, Problem> {
    let kind = if file.starts_with("init-") {
        "init"
    } else {
        "segment"
    };
    let (s, rt) = live_auth(&st, &cam, &token, kind)?;
    let q = parse_q(&q)
        .filter(|q| allowed_quality(&s, *q))
        .ok_or_else(|| Problem::new(StatusCode::NOT_FOUND, "Not Found", "no such rendition"))?;
    let f = parse_media_file(&file).ok_or_else(Problem::not_found)?;
    let ns = q.as_str();
    let (src, seq) = match &f {
        MediaFile::Seg(seq) => {
            let m = rt
                .store(q)
                .lock()
                .ok()
                .and_then(|st| st.index.iter().find(|m| m.seq == *seq).cloned());
            let m = m.ok_or_else(|| {
                Problem::new(
                    StatusCode::NOT_FOUND,
                    "Not Found",
                    "segment no longer buffered",
                )
            })?;
            (SegmentSource::from_meta(&m), *seq)
        }
        MediaFile::Init(sig) => {
            if let Some(b) = st.media.cache.init(rt.id, ns, sig) {
                served(&st, "init", b.len());
                return Ok(bytes_response(b, "video/mp4", "private, max-age=3600"));
            }
            let m = rt.store(q).lock().ok().and_then(|st| {
                st.index
                    .iter()
                    .filter(|m| hls::media_sig(&m.media) == *sig)
                    .last()
                    .cloned()
            });
            let m = m.ok_or_else(Problem::not_found)?;
            (SegmentSource::from_meta(&m), m.seq)
        }
    };
    let t0 = Instant::now();
    let (frag, cached) = st
        .media
        .cache
        .get_or_package(&st.cfg.ffmpeg_path, (rt.id, ns, seq), &src)
        .await
        .map_err(|e| {
            st.metrics
                .ext
                .media_requests
                .with_label_values(&[kind, "502"])
                .inc();
            Problem::new(StatusCode::BAD_GATEWAY, "Bad Gateway", e.to_string())
        })?;
    if !cached {
        st.metrics
            .ext
            .media_package_seconds
            .with_label_values(&["live"])
            .observe(t0.elapsed().as_secs_f64());
        st.metrics
            .ext
            .media_cache_bytes
            .set(st.media.cache.bytes() as i64);
    }
    let body = match f {
        MediaFile::Init(_) => frag.init,
        MediaFile::Seg(_) => frag.media,
    };
    served(&st, kind, body.len());
    s.bytes_served
        .fetch_add(body.len() as u64, Ordering::Relaxed);
    Ok(bytes_response(body, "video/mp4", "private, max-age=60"))
}

#[derive(Deserialize)]
struct MjpegQ {
    fps: Option<u32>,
    width: Option<u32>,
}

async fn media_mjpeg(
    State(st): State<AppState>,
    Path((cam, token)): Path<(String, String)>,
    Query(q): Query<MjpegQ>,
) -> Result<Response, Problem> {
    let (s, rt) = live_auth(&st, &cam, &token, "mjpeg")?;
    if s.mode == LiveMode::Snapshot {
        return Err(Problem::new(
            StatusCode::FORBIDDEN,
            "Forbidden",
            "snapshot-only session (viewer limit / camera offline)",
        ));
    }
    let fps = q.fps.unwrap_or(5).clamp(1, 15);
    let metrics = st.metrics.clone();
    let sess = s.clone();
    let hook: FrameHook = Arc::new(move |n| {
        sess.touch();
        sess.bytes_served.fetch_add(n as u64, Ordering::Relaxed);
        metrics
            .ext
            .media_bytes_served
            .with_label_values(&["mjpeg"])
            .inc_by(n as u64);
    });
    let r = mjpeg_response(&st, rt, fps, q.width, Some(hook))?;
    st.metrics
        .ext
        .media_requests
        .with_label_values(&["mjpeg", "200"])
        .inc();
    Ok(r)
}

async fn media_snapshot(
    State(st): State<AppState>,
    Path((cam, token)): Path<(String, String)>,
) -> Result<Response, Problem> {
    let (s, rt) = live_auth(&st, &cam, &token, "snapshot")?;
    let f = rt.frames.latest().ok_or_else(|| {
        Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service Unavailable",
            "no frame available yet",
        )
        .retry(5)
    })?;
    let age = (Utc::now() - f.received_at).to_std().unwrap_or_default();
    let n = f.jpeg.len();
    let mut r = jpeg_response(f.jpeg, f.received_at, StreamQuality::Sub);
    if age > crate::live::LIVE_FRAME_FRESH {
        r.headers_mut()
            .insert("x-wm-stale", HeaderValue::from_static("true"));
    }
    r.headers_mut()
        .insert("access-control-allow-origin", HeaderValue::from_static("*"));
    served(&st, "snapshot", n);
    s.bytes_served.fetch_add(n as u64, Ordering::Relaxed);
    Ok(r)
}

async fn vod_playlist(
    State(st): State<AppState>,
    Path((cam, token)): Path<(String, String)>,
) -> Result<Response, Problem> {
    let s = pb_auth(&st, &cam, &token, "playlist")?;
    if s.segments().is_empty() {
        let failed = s.failed.lock().ok().and_then(|f| f.clone());
        return Err(match failed {
            Some(e) => Problem::new(StatusCode::BAD_GATEWAY, "Bad Gateway", e),
            None => Problem::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "Service Unavailable",
                "playback is starting",
            )
            .retry(2),
        });
    }
    let body = st.media.playback.playlist(&s);
    served(&st, "playlist", body.len());
    let cache = if s.is_done() {
        "private, max-age=60"
    } else {
        "no-cache"
    };
    Ok(bytes_response(Bytes::from(body), M3U8, cache))
}

async fn vod_file(
    State(st): State<AppState>,
    Path((cam, token, file)): Path<(String, String, String)>,
) -> Result<Response, Problem> {
    let kind = if file.starts_with("init-") {
        "init"
    } else {
        "segment"
    };
    let s = pb_auth(&st, &cam, &token, kind)?;
    let f = parse_media_file(&file).ok_or_else(Problem::not_found)?;
    let t0 = Instant::now();
    let body = match f {
        MediaFile::Init(sig) => st.media.playback.init(&s, &sig).await.map_err(pb_err)?,
        MediaFile::Seg(i) => {
            let (frag, cached) = st.media.playback.fragment(&s, i).await.map_err(pb_err)?;
            if !cached {
                st.metrics
                    .ext
                    .media_package_seconds
                    .with_label_values(&["playback"])
                    .observe(t0.elapsed().as_secs_f64());
            }
            frag.media
        }
    };
    served(&st, kind, body.len());
    s.bytes_served
        .fetch_add(body.len() as u64, Ordering::Relaxed);
    Ok(bytes_response(body, "video/mp4", "private, max-age=600"))
}

async fn vod_mp4(
    State(st): State<AppState>,
    Path((cam, token)): Path<(String, String)>,
) -> Result<Response, Problem> {
    let s = pb_auth(&st, &cam, &token, "mp4")?;
    let path = st.media.playback.mp4(&s).await.map_err(pb_err)?;
    let file = tokio::fs::File::open(&path).await.map_err(|e| {
        Problem::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Internal Server Error",
            e.to_string(),
        )
    })?;
    let len = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    let stream = tokio_util::io::ReaderStream::new(file);
    let mut r = Response::new(Body::from_stream(stream));
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=600"),
    );
    if let Ok(v) = HeaderValue::from_str(&len.to_string()) {
        h.insert(header::CONTENT_LENGTH, v);
    }
    if let Ok(v) = HeaderValue::from_str(&format!(
        "attachment; filename=\"{}-{}.mp4\"",
        s.camera_id,
        s.from.format("%Y%m%dT%H%M%SZ")
    )) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    served(&st, "mp4", len as usize);
    s.bytes_served.fetch_add(len, Ordering::Relaxed);
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_file_names() {
        assert!(
            matches!(parse_media_file("init-h264_640x360.mp4"), Some(MediaFile::Init(s)) if s == "h264_640x360")
        );
        assert!(matches!(
            parse_media_file("42.m4s"),
            Some(MediaFile::Seg(42))
        ));
        assert!(parse_media_file("init-../x.mp4").is_none());
        assert!(parse_media_file("x.m4s").is_none());
        assert!(parse_media_file("42.ts").is_none());
    }
}
