//! Integration tests for live sessions (HLS/MJPEG/snapshot), recorded
//! playback, recorder health (BL-02, V02), evidence escrow (BL-01) and
//! bandwidth budget mode (BL-21). No real DVRs: synthetic video files, a mock
//! ISAPI recorder with digest auth, fake Supabase Storage and the memory bus.

#![allow(non_snake_case)]

mod common;

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use common::*;
use md5::{Digest, Md5};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use stream_gateway::camera::Vendor;
use uuid::Uuid;

const QUIET: [(&str, &str); 4] = [
    ("WM_RECORDER_POLL_ENABLED", "false"),
    ("WM_ESCROW_AFTER_HOURS", "off"),
    ("WM_BACKOFF_INITIAL_MS", "200"),
    ("WM_BACKOFF_MAX_MS", "1000"),
];

fn env(extra: &[(&'static str, &'static str)]) -> Vec<(&'static str, &'static str)> {
    let mut v: Vec<_> = QUIET.to_vec();
    v.extend_from_slice(extra);
    v
}

async fn json(r: reqwest::Response) -> serde_json::Value {
    r.json().await.unwrap()
}

async fn online_with_segments(app: &TestApp, id: Uuid, n: u64) {
    app.wait_status(id, Duration::from_secs(40), |s| {
        s["state"] == "online" && s["buffer_sub"]["segments"].as_u64().unwrap_or(0) >= n
    })
    .await;
}

fn ffprobe_codec(url: &str) -> String {
    let out = std::process::Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "csv=p=0",
            url,
        ])
        .output()
        .expect("run ffprobe");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn live_hls_session_tokens_limits_and_close() {
    assert!(ffmpeg_available(), "ffmpeg is required");
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "live.mp4", false, 12);
    let cam = camera("Live 1");
    let app = start_app(
        vec![cam.clone()],
        vec![(cam.id, video)],
        &env(&[
            ("WM_LIVE_MAX_VIEWERS_PER_CAMERA", "1"),
            ("WM_LIVE_IDLE_SECS", "5"),
        ]),
        false,
    )
    .await;
    online_with_segments(&app, cam.id, 4).await;

    // bearer required for session API
    let r = app
        .http
        .post(format!("{}/v1/cameras/{}/live-sessions", app.base, cam.id))
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
    // unknown fields are rejected
    let r = app
        .post(&format!("/v1/cameras/{}/live-sessions", cam.id))
        .json(&serde_json::json!({"bogus": 1}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400);

    let r = app
        .post(&format!("/v1/cameras/{}/live-sessions", cam.id))
        .json(&serde_json::json!({"mode": "auto", "max_seconds": 600, "viewer_ref": "user-1"}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 201);
    let s = json(r).await;
    assert_eq!(s["mode"], "hls", "{s}");
    assert!(s["ttl_seconds"].as_u64().unwrap() > 0);
    assert_eq!(s["viewers"], 1);
    let url = s["url"].as_str().unwrap().to_owned();
    assert!(url.starts_with(&format!("/v1/media/{}/", cam.id)) && url.ends_with("/index.m3u8"));
    let base = url.trim_end_matches("/index.m3u8").to_owned();

    // master + media playlist (no bearer: token in path)
    let master = app.raw_get(&url).send().await.unwrap();
    assert_eq!(master.status(), 200);
    assert_eq!(
        master.headers()["content-type"],
        "application/vnd.apple.mpegurl"
    );
    let master = master.text().await.unwrap();
    assert!(
        master.contains("#EXT-X-STREAM-INF") && master.contains("live/sub.m3u8"),
        "{master}"
    );
    let pl = app
        .raw_get(&format!("{base}/live/sub.m3u8"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(
        pl.contains("#EXT-X-MAP:URI=\"sub/init-h264_640x360.mp4\""),
        "{pl}"
    );
    assert!(pl.contains("#EXT-X-PROGRAM-DATE-TIME:"));
    assert!(pl.contains("CAN-BLOCK-RELOAD=YES"));
    let seg = pl
        .lines()
        .rfind(|l| l.ends_with(".m4s"))
        .unwrap()
        .to_owned();
    let init = app
        .raw_get(&format!("{base}/live/sub/init-h264_640x360.mp4"))
        .send()
        .await
        .unwrap();
    assert_eq!(init.status(), 200);
    let init = init.bytes().await.unwrap();
    assert_eq!(&init[4..8], b"ftyp");
    let media = app
        .raw_get(&format!("{base}/live/{seg}"))
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert!(media.windows(4).any(|w| w == b"moof") && media.windows(4).any(|w| w == b"mdat"));

    // blocking reload for the next segment returns once it exists
    let next: u64 = seg
        .trim_start_matches("sub/")
        .trim_end_matches(".m4s")
        .parse()
        .unwrap();
    let t0 = std::time::Instant::now();
    let pl2 = app
        .raw_get(&format!("{base}/live/sub.m3u8?_HLS_msn={}", next + 1))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(pl2.contains(&format!("sub/{}.m4s", next + 1)), "{pl2}");
    assert!(t0.elapsed() < Duration::from_secs(9));

    // a real player can decode it
    assert_eq!(ffprobe_codec(&format!("{}{url}", app.base)), "h264");

    // snapshot + mjpeg through the same token
    let snap = app
        .raw_get(&format!("{base}/snapshot.jpg"))
        .send()
        .await
        .unwrap();
    assert_eq!(snap.status(), 200);
    assert_eq!(snap.headers()["content-type"], "image/jpeg");
    let mut mj = app
        .raw_get(&format!("{base}/mjpeg?fps=2"))
        .send()
        .await
        .unwrap();
    assert_eq!(mj.status(), 200);
    let chunk = mj.chunk().await.unwrap().unwrap();
    assert!(chunk.starts_with(b"--wmframe"));
    drop(mj);

    // tampered / wrong-camera tokens
    let token = s["token"].as_str().unwrap();
    let bad = format!("/v1/media/{}/{}x/index.m3u8", cam.id, token);
    assert_eq!(app.raw_get(&bad).send().await.unwrap().status(), 403);
    let other = format!("/v1/media/{}/{}/index.m3u8", Uuid::new_v4(), token);
    assert!(matches!(
        app.raw_get(&other).send().await.unwrap().status().as_u16(),
        403 | 404 | 410
    ));

    // viewer limit (1 per camera) → snapshot-only session
    let s2 = json(
        app.post(&format!("/v1/cameras/{}/live-sessions", cam.id))
            .json(&serde_json::json!({"mode": "hls"}))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(s2["mode"], "snapshot", "{s2}");
    assert_eq!(s2["fallback"]["reason"], "max_viewers");
    let s2_base = s2["url"]
        .as_str()
        .unwrap()
        .trim_end_matches("/snapshot.jpg")
        .to_owned();
    assert_eq!(
        app.raw_get(&format!("{s2_base}/mjpeg"))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );

    // list + renew
    let l = json(
        app.get(&format!("/v1/cameras/{}/live-sessions", cam.id))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(l["sessions"].as_array().unwrap().len(), 2);
    let sid = s["session_id"].as_str().unwrap();
    let rn = app
        .post(&format!("/v1/cameras/{}/live-sessions/{sid}/renew", cam.id))
        .send()
        .await
        .unwrap();
    assert_eq!(rn.status(), 200);

    // close → media 410
    let d = app
        .delete(&format!("/v1/cameras/{}/live-sessions/{sid}", cam.id))
        .send()
        .await
        .unwrap();
    assert_eq!(d.status(), 204);
    assert_eq!(app.raw_get(&url).send().await.unwrap().status(), 410);
    assert_eq!(
        app.delete(&format!("/v1/cameras/{}/live-sessions/{sid}", cam.id))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );

    // idle teardown of the snapshot session (idle 5 s, reaper every 2 s)
    tokio::time::sleep(Duration::from_secs(8)).await;
    let l = json(
        app.get(&format!("/v1/cameras/{}/live-sessions", cam.id))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert!(l["sessions"].as_array().unwrap().is_empty(), "{l}");

    let m = app
        .get("/metrics")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(m.contains("wm_sg_live_sessions_created_total"));
    assert!(m.contains("wm_sg_media_requests_total"));
    assert!(m.contains("wm_sg_live_sessions_closed_total{kind=\"live\",reason=\"idle\"}"));
    app.running.unwrap().shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn recordings_and_playback_from_buffer_and_dvr() {
    assert!(ffmpeg_available(), "ffmpeg is required");
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "pb.mp4", false, 12);
    let mut cam = camera("Playback 1");
    cam.recorder_id = Some(Uuid::new_v4());
    cam.recorder_max_sessions = Some(2);
    let app = start_app(vec![cam.clone()], vec![(cam.id, video)], &env(&[]), false).await;
    online_with_segments(&app, cam.id, 5).await;

    let now = chrono::Utc::now();
    let from = (now - chrono::Duration::seconds(120)).to_rfc3339();
    let to = now.to_rfc3339();
    let r = app
        .get(&format!("/v1/cameras/{}/recordings", cam.id))
        .query(&[
            ("from", from.as_str()),
            ("to", to.as_str()),
            ("source", "buffer"),
        ])
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let rec = json(r).await;
    assert!(!rec["segments"].as_array().unwrap().is_empty(), "{rec}");
    assert_eq!(rec["segments"][0]["source"], "buffer");
    let gaps = rec["gaps"].as_array().unwrap();
    assert!(
        !gaps.is_empty(),
        "the minutes before startup are a gap: {rec}"
    );
    let cov = rec["coverage_ratio"].as_f64().unwrap();
    assert!(cov > 0.0 && cov < 0.5, "{cov}");
    // missing params → 400
    let r = app
        .get(&format!("/v1/cameras/{}/recordings", cam.id))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400);

    // buffer playback as VOD
    let oldest = rec["segments"][0]["start"].as_str().unwrap().to_owned();
    let pfrom =
        chrono::DateTime::parse_from_rfc3339(&oldest).unwrap() + chrono::Duration::seconds(1);
    let pto = pfrom + chrono::Duration::seconds(5);
    let r = app
        .post(&format!("/v1/cameras/{}/playback", cam.id))
        .json(&serde_json::json!({"from": pfrom.to_rfc3339(), "to": pto.to_rfc3339(), "source": "buffer", "quality": "low"}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 201);
    let pb = json(r).await;
    assert_eq!(pb["source"], "buffer");
    assert_eq!(pb["state"], "complete");
    assert!(pb["coverage_ratio"].as_f64().unwrap() > 0.8, "{pb}");
    let url = pb["url"].as_str().unwrap().to_owned();
    assert!(url.ends_with("/vod.m3u8"));
    let vod = app
        .raw_get(&url)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(
        vod.contains("#EXT-X-PLAYLIST-TYPE:VOD") && vod.contains("#EXT-X-ENDLIST"),
        "{vod}"
    );
    assert_eq!(ffprobe_codec(&format!("{}{url}", app.base)), "h264");
    let mp4 = app
        .raw_get(pb["mp4_url"].as_str().unwrap())
        .send()
        .await
        .unwrap();
    assert_eq!(mp4.status(), 200);
    let body = mp4.bytes().await.unwrap();
    assert_eq!(&body[4..8], b"ftyp");
    // live token cannot open playback and vice versa
    let live_tok_url = url.replace("/vod.m3u8", "/index.m3u8");
    assert_eq!(
        app.raw_get(&live_tok_url).send().await.unwrap().status(),
        403
    );

    // range limits
    let r = app
        .post(&format!("/v1/cameras/{}/playback", cam.id))
        .json(&serde_json::json!({"from": (now - chrono::Duration::hours(5)).to_rfc3339(), "to": now.to_rfc3339()}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400);

    // DVR playback (test input factory serves the file as the "archive")
    let dfrom = now - chrono::Duration::seconds(600);
    let dto = dfrom + chrono::Duration::seconds(8);
    let r = app
        .post(&format!("/v1/cameras/{}/playback", cam.id))
        .json(&serde_json::json!({"from": dfrom.to_rfc3339(), "to": dto.to_rfc3339(), "source": "dvr", "format": "hls"}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 201);
    let dp = json(r).await;
    assert_eq!(dp["source"], "dvr");
    let durl = dp["url"].as_str().unwrap().to_owned();
    let pid = dp["playback_id"].as_str().unwrap().to_owned();
    let mut done = String::new();
    for _ in 0..60 {
        let r = app.raw_get(&durl).send().await.unwrap();
        if r.status() == 200 {
            let t = r.text().await.unwrap();
            if t.contains("#EXT-X-ENDLIST") {
                done = t;
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert!(done.contains("#EXT-X-PLAYLIST-TYPE:EVENT"), "{done}");
    assert!(done.contains("pb/0.m4s"));
    assert_eq!(ffprobe_codec(&format!("{}{durl}", app.base)), "h264");
    let st = json(
        app.get(&format!("/v1/cameras/{}/playback/{pid}", cam.id))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st["state"], "complete");
    let d = app
        .delete(&format!("/v1/cameras/{}/playback/{pid}", cam.id))
        .send()
        .await
        .unwrap();
    assert_eq!(d.status(), 204);
    assert_eq!(app.raw_get(&durl).send().await.unwrap().status(), 410);
    let m = app
        .get("/metrics")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(m.contains("wm_sg_playback_created_total{format=\"hls\",source=\"dvr\"}"));
    assert!(m.contains("wm_sg_recordings_queries_total"));
    app.running.unwrap().shutdown().await;
}

// ------------------------------------------------------------ mock recorder

#[derive(Default)]
struct MockRecorder {
    password: Mutex<String>,
    requests: AtomicUsize,
    auth_failures: AtomicUsize,
    searches: AtomicUsize,
    nonce_n: AtomicUsize,
    lock_after_failures: AtomicBool,
}

fn md5hex(s: &str) -> String {
    hex::encode(Md5::digest(s.as_bytes()))
}

fn digest_params(h: &str) -> std::collections::HashMap<String, String> {
    let mut m = std::collections::HashMap::new();
    for part in h.trim_start_matches("Digest ").split(',') {
        if let Some((k, v)) = part.trim().split_once('=') {
            m.insert(k.trim().to_owned(), v.trim().trim_matches('"').to_owned());
        }
    }
    m
}

async fn mock_handler(
    State(st): State<Arc<MockRecorder>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    st.requests.fetch_add(1, Ordering::SeqCst);
    let challenge = || {
        let n = st.nonce_n.fetch_add(1, Ordering::SeqCst);
        (
            StatusCode::UNAUTHORIZED,
            [(
                "www-authenticate",
                format!(
                    "Digest realm=\"DS-TEST\", qop=\"auth\", nonce=\"n{n:08}\", algorithm=\"MD5\""
                ),
            )],
            "",
        )
            .into_response()
    };
    let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) else {
        return challenge();
    };
    let p = digest_params(auth);
    let pass = st.password.lock().unwrap().clone();
    let ha1 = md5hex(&format!(
        "{}:DS-TEST:{pass}",
        p.get("username").cloned().unwrap_or_default()
    ));
    let ha2 = md5hex(&format!(
        "{}:{}",
        method,
        p.get("uri").cloned().unwrap_or_default()
    ));
    let expect = md5hex(&format!(
        "{ha1}:{}:{}:{}:{}:{ha2}",
        p.get("nonce").cloned().unwrap_or_default(),
        p.get("nc").cloned().unwrap_or_default(),
        p.get("cnonce").cloned().unwrap_or_default(),
        p.get("qop").cloned().unwrap_or_default(),
    ));
    if p.get("response") != Some(&expect)
        || p.get("uri").map(String::as_str) != Some(&uri.to_string())
    {
        st.auth_failures.fetch_add(1, Ordering::SeqCst);
        if st.lock_after_failures.load(Ordering::SeqCst) {
            return (StatusCode::UNAUTHORIZED, "<userCheck><statusValue>401</statusValue><lockStatus>lock</lockStatus><unlockTime>1800</unlockTime></userCheck>").into_response();
        }
        return challenge();
    }
    let xml = |b: String| ([("content-type", "application/xml")], b).into_response();
    match uri.path() {
        "/ISAPI/System/deviceInfo" => xml("<DeviceInfo><model>DS-7608NI-K2</model><firmwareVersion>V4.30.085</firmwareVersion></DeviceInfo>".into()),
        "/ISAPI/System/time" => {
            // DVR runs 200 s fast (IST wall clock)
            let t = chrono::Utc::now() + chrono::Duration::seconds(200) + chrono::Duration::minutes(330);
            xml(format!("<Time><timeMode>manual</timeMode><localTime>{}+05:30</localTime></Time>", t.format("%Y-%m-%dT%H:%M:%S")))
        }
        "/ISAPI/ContentMgmt/Storage" => xml("<storage><hddList><hdd><id>1</id><status>ok</status><capacity>1000000</capacity><freeSpace>10000</freeSpace></hdd></hddList></storage>".into()),
        "/ISAPI/ContentMgmt/search" => {
            st.searches.fetch_add(1, Ordering::SeqCst);
            let l = |d: chrono::Duration| (chrono::Utc::now() + chrono::Duration::minutes(330) + chrono::Duration::seconds(200) + d).format("%Y-%m-%dT%H:%M:%SZ").to_string();
            xml(format!(
                "<CMSearchResult><responseStatusStrg>OK</responseStatusStrg><matchList>\
<searchMatchItem><trackID>101</trackID><timeSpan><startTime>{}</startTime><endTime>{}</endTime></timeSpan></searchMatchItem>\
</matchList></CMSearchResult>",
                l(chrono::Duration::hours(-25)),
                l(chrono::Duration::seconds(-30))
            ))
        }
        _ => (StatusCode::NOT_FOUND, "").into_response(),
    }
}

async fn mock_recorder(password: &str) -> (u16, Arc<MockRecorder>) {
    let st = Arc::new(MockRecorder::default());
    *st.password.lock().unwrap() = password.into();
    let app = Router::new().fallback(mock_handler).with_state(st.clone());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(l, app).await;
    });
    (port, st)
}

fn recorder_cam(port: u16, rtsp_port: u16) -> stream_gateway::camera::CameraConfig {
    let mut c = camera("NVR ch1");
    c.vendor = Vendor::Hikvision;
    c.port = rtsp_port;
    c.recorder_id = Some(Uuid::new_v4());
    c.ext.recorder_http_port = Some(port);
    c.ext.site_timezone = Some("Asia/Kolkata".into());
    c
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_BL02_recorder_health_digest_clock_and_V02_stop() {
    let (port, mock) = mock_recorder("Sup3r$ecret!").await;
    // camera RTSP points at a closed port; it is never online, which is fine
    let cam = recorder_cam(port, 1);
    let rid = cam.recorder_id.unwrap();
    let app = start_app(vec![cam.clone()], vec![], &env(&[]), false).await;
    let running = app.running.as_ref().unwrap();
    let hub = running.media.recorders.clone();
    let info = running.registry.recorder(rid).expect("recorder indexed");

    let h = hub.poll(&info, true).await;
    let v = serde_json::to_value(&h).unwrap();
    // only the (deliberate) clock drift is reported
    let codes: Vec<&str> = v["issues"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["code"].as_str().unwrap())
        .collect();
    assert_eq!(codes, vec!["clock_drift"], "{v:#}");
    assert_eq!(v["status"], "degraded");
    assert_eq!(v["model"], "DS-7608NI-K2");
    assert_eq!(v["api"], "hikvision_isapi");
    let off = v["clock"]["offset_ms"].as_i64().unwrap();
    assert!((195_000..=205_000).contains(&off), "clock offset {off}");
    assert!(
        v["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["code"] == "clock_drift"),
        "{v:#}"
    );
    assert!(mock.searches.load(Ordering::SeqCst) >= 1);
    assert_eq!(mock.auth_failures.load(Ordering::SeqCst), 0);
    // V07: with the measured offset the recording ends ~30 s ago in true time
    let ch = &v["channels"][0];
    assert_eq!(ch["recording"], true, "{v:#}");

    // publishes wm.health.recorder.<tenant>
    hub.publish(&h).await;
    let subj = format!("wm.health.recorder.{}", cam.tenant_id);
    assert!(app.bus.messages().iter().any(|m| m.subject == subj));

    // the GET endpoint serves the last poll
    let r = app
        .get(&format!("/v1/recorders/{rid}/health"))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);

    // recorder search used by the recordings API (DVR source, clock-corrected)
    let now = chrono::Utc::now();
    let rec = json(
        app.get(&format!("/v1/cameras/{}/recordings", cam.id))
            .query(&[
                ("from", (now - chrono::Duration::hours(1)).to_rfc3339()),
                ("to", now.to_rfc3339()),
                ("source", "dvr".into()),
            ])
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(rec["sources"]["dvr"]["status"], "ok", "{rec:#}");
    assert!((195_000..=205_000).contains(&rec["clock_offset_ms"].as_i64().unwrap()));
    let cov = rec["coverage_ratio"].as_f64().unwrap();
    assert!(cov > 0.95, "{rec:#}");

    // password changed on the DVR: at most two bad logins, then polling stops
    *mock.password.lock().unwrap() = "changed-on-dvr".into();
    let h = hub.poll(&info, false).await;
    let v = serde_json::to_value(&h).unwrap();
    assert!(
        v["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["code"] == "api_auth_failed"),
        "{v:#}"
    );
    let fails = mock.auth_failures.load(Ordering::SeqCst);
    assert!((1..=2).contains(&fails), "bad logins sent: {fails}");
    let before = mock.requests.load(Ordering::SeqCst);
    for _ in 0..3 {
        hub.poll(&info, true).await;
    }
    assert_eq!(
        mock.requests.load(Ordering::SeqCst),
        before,
        "V02: no more requests"
    );
    let m = app
        .get("/metrics")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(m.contains("wm_sg_recorder_poll_stopped"));
    assert!(m.contains("wm_sg_recorder_polls_total"));
    app.running.unwrap().shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_V02_recorder_locked_account_backs_off() {
    let (port, mock) = mock_recorder("right").await;
    mock.lock_after_failures.store(true, Ordering::SeqCst);
    let mut cam = recorder_cam(port, 1);
    cam.password = stream_gateway::secret::Secret::new("wrong");
    let rid = cam.recorder_id.unwrap();
    let app = start_app(vec![cam], vec![], &env(&[]), false).await;
    let running = app.running.as_ref().unwrap();
    let info = running.registry.recorder(rid).unwrap();
    let h = running.media.recorders.poll(&info, false).await;
    let v = serde_json::to_value(&h).unwrap();
    assert!(
        v["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["code"] == "account_locked" || i["code"] == "api_auth_failed"),
        "{v:#}"
    );
    let before = mock.requests.load(Ordering::SeqCst);
    running.media.recorders.poll(&info, false).await;
    assert_eq!(mock.requests.load(Ordering::SeqCst), before);
    app.running.unwrap().shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_V02_no_api_logins_while_rtsp_is_auth_failed() {
    assert!(ffmpeg_available(), "ffmpeg is required");
    let (rtsp_port, _rtsp) = fake_rtsp(RtspBehaviour::Unauthorized).await;
    let (port, mock) = mock_recorder("Sup3r$ecret!").await;
    let cam = recorder_cam(port, rtsp_port);
    let rid = cam.recorder_id.unwrap();
    let app = start_app(vec![cam.clone()], vec![], &env(&[]), false).await;
    app.wait_status(cam.id, Duration::from_secs(30), |s| {
        s["state"] == "auth_failed"
    })
    .await;
    let running = app.running.as_ref().unwrap();
    let info = running.registry.recorder(rid).unwrap();
    let h = running.media.recorders.poll(&info, true).await;
    assert_eq!(mock.requests.load(Ordering::SeqCst), 0);
    let v = serde_json::to_value(&h).unwrap();
    assert!(
        v["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["code"] == "api_auth_failed"),
        "{v:#}"
    );
    app.running.unwrap().shutdown().await;
}

// ------------------------------------------------------------------ escrow

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn test_BL01_escrow_trail_manifest_and_offline_alarm() {
    assert!(ffmpeg_available(), "ffmpeg is required");
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "esc.mp4", false, 12);
    let mut cam = camera("Vault");
    cam.recorder_id = Some(Uuid::new_v4());
    let app = start_app(
        vec![cam.clone()],
        vec![(cam.id, video)],
        &env(&[
            ("WM_ESCROW_KEYFRAME_INTERVAL_SECS", "1"),
            ("WM_ESCROW_OFFLINE_ALARM_SECS", "3"),
            ("WM_ESCROW_MANIFEST_FLUSH_SECS", "1"),
        ]),
        true,
    )
    .await;
    online_with_segments(&app, cam.id, 1).await;
    let storage = app.storage.clone().unwrap();

    // not armed: nothing escrowed
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(
        storage
            .objects
            .lock()
            .unwrap()
            .keys()
            .all(|k| !k.starts_with("evidence/"))
    );

    // arm the site (gateway broadcasts this to every shard)
    let r = app
        .put(&format!("/v1/sites/{}/arm-state", cam.site_id))
        .json(&serde_json::json!({"tenant_id": cam.tenant_id, "armed": true, "reason": "night", "actor": "user-9"}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    // wrong tenant → 404
    let r = app
        .put(&format!("/v1/sites/{}/arm-state", cam.site_id))
        .json(&serde_json::json!({"tenant_id": Uuid::new_v4(), "armed": false}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 404);
    let a = json(
        app.get(&format!("/v1/sites/{}/arm-state", cam.site_id))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(a["armed"], true);
    assert_eq!(a["source"], "override");

    let prefix = format!(
        "evidence/{}/{}/{}/escrow/",
        cam.tenant_id, cam.site_id, cam.id
    );
    let mut got = Vec::new();
    for _ in 0..40 {
        got = storage
            .objects
            .lock()
            .unwrap()
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
            .map(|(k, v)| (k.clone(), v.1.clone()))
            .collect();
        if got.len() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert!(got.len() >= 2, "keyframes uploaded: {}", got.len());
    assert!(got.iter().all(|(_, b)| b.starts_with(&[0xFF, 0xD8])));

    // manifest with sha256 of the uploaded bytes
    let subj = format!("wm.event.escrow.{}", cam.tenant_id);
    let mut manifest_ok = false;
    for _ in 0..20 {
        for m in app.bus.messages().iter().filter(|m| m.subject == subj) {
            let v: serde_json::Value = serde_json::from_slice(&m.payload).unwrap();
            for o in v["objects"].as_array().unwrap() {
                let key = format!(
                    "{}/{}",
                    o["bucket"].as_str().unwrap(),
                    o["key"].as_str().unwrap()
                );
                if let Some((_, bytes)) = got.iter().find(|(k, _)| *k == key) {
                    let sha = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(bytes));
                    assert_eq!(o["sha256"], sha);
                    manifest_ok = true;
                }
            }
        }
        if manifest_ok {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert!(manifest_ok, "escrow manifest with matching sha256");

    // hint outside armed hours still works and can ask for a clip
    let r = app
        .post(&format!("/v1/cameras/{}/escrow/hints", cam.id))
        .json(&serde_json::json!({"kind": "person_after_hours", "ttl_secs": 60}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 202);
    let r = app
        .post(&format!("/v1/cameras/{}/escrow/hints", cam.id))
        .json(&serde_json::json!({"kind": "bad kind!"}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400);

    // the recorder goes dark while armed → one critical alarm
    app.inputs
        .files
        .lock()
        .unwrap()
        .insert(cam.id, vids.path().join("gone.mp4"));
    app.post(&format!("/v1/cameras/{}/reconnect", cam.id))
        .send()
        .await
        .unwrap();
    let ev_subj = format!("wm.event.detected.{}", cam.tenant_id);
    let mut alarm = None;
    for _ in 0..60 {
        alarm = app
            .bus
            .messages()
            .into_iter()
            .filter(|m| m.subject == ev_subj)
            .map(|m| serde_json::from_slice::<serde_json::Value>(&m.payload).unwrap())
            .find(|v| v["rule_id"] == "platform.health.recorder_offline_armed");
        if alarm.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let alarm = alarm.expect("recorder_offline_armed event");
    assert_eq!(alarm["severity"], "critical");
    assert_eq!(alarm["pack"], "platform.health");
    assert_eq!(alarm["camera_id"], cam.id.to_string());
    assert_eq!(
        alarm["attributes"]["recorder_id"],
        cam.recorder_id.unwrap().to_string()
    );
    assert!(
        !alarm["attributes"]["escrow_keys"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let snap = alarm["snapshot_key"].as_str().expect("snapshot uploaded");
    assert!(
        storage
            .objects
            .lock()
            .unwrap()
            .contains_key(&format!("snapshots/{snap}"))
    );
    // de-duplicated per outage
    tokio::time::sleep(Duration::from_secs(3)).await;
    let n = app
        .bus
        .messages()
        .iter()
        .filter(|m| m.subject == ev_subj)
        .count();
    assert_eq!(n, 1);
    let m = app
        .get("/metrics")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(m.contains("wm_sg_escrow_offline_alarms_total 1"));
    assert!(m.contains("wm_sg_escrow_objects_total{kind=\"keyframe\",outcome=\"uploaded\"}"));
    app.running.unwrap().shutdown().await;
}

// --------------------------------------------------------------- bandwidth

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn test_BL21_budget_modes_degrade_to_snapshot_polling_and_back() {
    assert!(ffmpeg_available(), "ffmpeg is required");
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "bw.mp4", false, 12);
    let cam = camera("Gate");
    let app = start_app(
        vec![cam.clone()],
        vec![(cam.id, video)],
        &env(&[("WM_BUDGET_SNAPSHOT_INTERVAL_SECS", "5")]),
        false,
    )
    .await;
    online_with_segments(&app, cam.id, 2).await;

    let r = app
        .put(&format!("/v1/sites/{}/bandwidth-budget", cam.site_id))
        .json(&serde_json::json!({"tenant_id": cam.tenant_id, "monthly_mb": 1, "mode": "auto"}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let b = json(r).await;
    assert_eq!(b["report"]["budget"]["monthly_bytes"], 1024 * 1024);

    // auto mode: 1 MiB/month is exhausted quickly → level 3, budget events
    let st = app
        .wait_status(cam.id, Duration::from_secs(40), |s| {
            s["degrade_level"].as_u64() == Some(3)
        })
        .await;
    assert!(
        st["reason"]
            .as_str()
            .unwrap_or("")
            .contains("bandwidth_budget"),
        "{st}"
    );
    let subj = format!("wm.health.bandwidth.{}", cam.tenant_id);
    let events: Vec<serde_json::Value> = app
        .bus
        .messages()
        .iter()
        .filter(|m| m.subject == subj)
        .map(|m| serde_json::from_slice(&m.payload).unwrap())
        .collect();
    let all: Vec<String> = events
        .iter()
        .flat_map(|e| {
            e["events"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_str().unwrap().to_owned())
        })
        .collect();
    assert!(all.iter().any(|e| e == "budget_exceeded"), "{all:?}");
    assert!(all.iter().any(|e| e == "step_down"), "{all:?}");

    // snapshot polling still delivers frames (connect, grab, disconnect)
    let first = app.camera_status(cam.id).await["last_frame_at"].clone();
    let st = app
        .wait_status(cam.id, Duration::from_secs(30), |s| {
            s["last_frame_at"] != first && s["degrade_level"].as_u64() == Some(3)
        })
        .await;
    assert_eq!(st["status"], "degraded");

    // panic overrides the budget? (covered by unit tests); back to normal
    let r = app
        .put(&format!("/v1/sites/{}/bandwidth-budget", cam.site_id))
        .json(&serde_json::json!({"tenant_id": cam.tenant_id, "mode": "normal"}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    app.wait_status(cam.id, Duration::from_secs(40), |s| {
        s["state"] == "online" && s["degrade_level"].as_u64() == Some(0)
    })
    .await;
    let g = json(
        app.get(&format!("/v1/sites/{}/bandwidth-budget", cam.site_id))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(g["budget"]["mode"], "normal");
    assert!(g["month_bytes"].as_u64().unwrap() > 0);
    let m = app
        .get("/metrics")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(m.contains("wm_sg_bandwidth_site_bytes_total"));
    assert!(m.contains("wm_sg_bandwidth_events_total{event=\"budget_exceeded\"}"));
    app.running.unwrap().shutdown().await;
}
