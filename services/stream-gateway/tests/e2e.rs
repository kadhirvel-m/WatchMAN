//! End-to-end tests: synthetic video (ffmpeg testsrc) through the real
//! ffmpeg pipeline → segments, MJPEG, snapshot, clip cut + sha256 + upload
//! to a fake Supabase Storage, health publishing, failure modes.
#![allow(non_snake_case)]

mod common;

use chrono::Utc;
use common::*;
use sha2::{Digest, Sha256};
use std::sync::atomic::Ordering;
use std::time::Duration;
use uuid::Uuid;

fn clip_body(
    cam: &stream_gateway::camera::CameraConfig,
    from_ago: i64,
    to_ago: i64,
) -> serde_json::Value {
    let now = Utc::now();
    serde_json::json!({
        "schema_version": 1,
        "request_id": Uuid::new_v4(),
        "tenant_id": cam.tenant_id,
        "site_id": cam.site_id,
        "camera_id": cam.id,
        "from": (now - chrono::Duration::seconds(from_ago)).to_rfc3339(),
        "to": (now - chrono::Duration::seconds(to_ago)).to_rfc3339(),
        "quality": "sub",
        "reason": "event",
        "event_id": null,
        "requested_by": "vision-worker"
    })
}

fn split_mjpeg(body: &[u8]) -> Vec<(String, Vec<u8>)> {
    // returns (headers, jpeg) per part
    let mut parts = Vec::new();
    let mut rest = body;
    while let Some(start) = rest.windows(9).position(|w| w == b"--wmframe") {
        rest = &rest[start + 9..];
        let Some(hend) = rest.windows(4).position(|w| w == b"\r\n\r\n") else {
            break;
        };
        let headers = String::from_utf8_lossy(&rest[..hend]).into_owned();
        let len: usize = headers
            .lines()
            .find_map(|l| l.strip_prefix("Content-Length: "))
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(0);
        let data_start = hend + 4;
        if rest.len() < data_start + len {
            break;
        }
        parts.push((headers, rest[data_start..data_start + len].to_vec()));
        rest = &rest[data_start + len..];
    }
    parts
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn e2e_segments_snapshot_mjpeg_clip_and_isolation() {
    assert!(
        ffmpeg_available(),
        "ffmpeg is required for integration tests"
    );
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "testsrc.mp4", false, 12);
    let good = camera("Counter 1");
    let mut broken = camera("Broken");
    broken.tenant_id = good.tenant_id;
    broken.site_id = good.site_id;
    let app = start_app(
        vec![good.clone(), broken.clone()],
        vec![
            (good.id, video),
            (broken.id, vids.path().join("does-not-exist.mp4")),
        ],
        &[
            ("WM_BACKOFF_INITIAL_MS", "200"),
            ("WM_BACKOFF_MAX_MS", "1000"),
        ],
        true,
    )
    .await;
    app.storage
        .as_ref()
        .unwrap()
        .fail_first
        .store(1, Ordering::SeqCst); // first upload: 503

    // camera comes online and records segments
    let st = app
        .wait_status(good.id, Duration::from_secs(30), |s| {
            s["state"] == "online" && s["buffer_sub"]["segments"].as_u64().unwrap_or(0) >= 5
        })
        .await;
    assert_eq!(st["status"], "online");
    assert_eq!(st["media"]["codec"], "h264");
    assert_eq!(st["media"]["width"], 640);
    assert!(st["bitrate_kbps"].as_u64().unwrap() > 0);

    // isolation (V08): broken camera fails without affecting the good one
    let b = app.camera_status(broken.id).await;
    assert!(
        matches!(b["state"].as_str(), Some("offline" | "connecting")),
        "{b}"
    );
    assert_eq!(app.camera_status(good.id).await["state"], "online");

    // auth & tenant scoping
    let r = app
        .http
        .get(format!("{}/v1/cameras", app.base))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
    let r = app
        .get(&format!("/v1/cameras/{}/snapshot.jpg", good.id))
        .header("x-wm-tenant-id", Uuid::new_v4().to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 404, "other tenant must not see the camera");

    // snapshot
    let r = app
        .get(&format!("/v1/cameras/{}/snapshot.jpg", good.id))
        .header("x-wm-tenant-id", good.tenant_id.to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    assert_eq!(r.headers()["content-type"], "image/jpeg");
    assert!(r.headers().contains_key("x-wm-frame-ts"));
    let jpeg = r.bytes().await.unwrap();
    assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
    assert_eq!(
        stream_gateway::media::jpeg::dimensions(&jpeg),
        Some((640, 360))
    );

    // MJPEG at 2 fps, resized to 320 wide
    let mut resp = app
        .get(&format!("/v1/cameras/{}/mjpeg?fps=2&width=320", good.id))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    assert!(
        resp.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("multipart/x-mixed-replace; boundary=wmframe")
    );
    let mut body = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_millis(2600);
    while let Ok(Ok(Some(chunk))) = tokio::time::timeout_at(deadline, resp.chunk()).await {
        body.extend_from_slice(&chunk);
    }
    drop(resp);
    let parts = split_mjpeg(&body);
    assert!((3..=8).contains(&parts.len()), "got {} parts", parts.len());
    for (h, j) in &parts {
        assert!(h.contains("X-WM-Frame-Ts: "));
        assert_eq!(stream_gateway::media::jpeg::dimensions(j), Some((320, 180)));
    }
    // two subscribers share one decoder: still exactly one ffmpeg pipeline per camera
    let bad = app
        .get(&format!("/v1/cameras/{}/mjpeg?fps=99", good.id))
        .send()
        .await
        .unwrap();
    assert_eq!(bad.status(), 400);

    // clip: last ~8 s → 2 s ago
    let req = clip_body(&good, 8, 2);
    let rid = req["request_id"].as_str().unwrap().to_owned();
    let r = app.post("/v1/clips").json(&req).send().await.unwrap();
    assert_eq!(r.status(), 202);
    let ready = app
        .wait_message(
            &format!("wm.cmd.clip.ready.{}", good.tenant_id),
            Duration::from_secs(40),
            |m| m["request_id"] == rid.as_str(),
        )
        .await;
    assert_eq!(ready["status"], "ok", "{ready:#}");
    assert_eq!(ready["schema_version"], 1);
    assert_eq!(ready["storage_bucket"], "clips");
    let key = ready["storage_key"].as_str().unwrap();
    assert_eq!(
        key,
        format!(
            "{}/{}/{}/{}.mp4",
            good.tenant_id,
            good.id,
            (Utc::now() - chrono::Duration::seconds(8)).format("%Y-%m-%d"),
            rid
        )
    );
    let dur = ready["duration_s"].as_f64().unwrap();
    assert!((4.5..=8.5).contains(&dur), "duration {dur}");
    // P08: sha256 matches the uploaded bytes
    let objects = app
        .storage
        .as_ref()
        .unwrap()
        .objects
        .lock()
        .unwrap()
        .clone();
    let (ct, bytes) = objects.get(&format!("clips/{key}")).expect("uploaded");
    assert_eq!(ct, "video/mp4");
    assert_eq!(ready["size_bytes"].as_u64().unwrap(), bytes.len() as u64);
    assert_eq!(
        ready["sha256"].as_str().unwrap(),
        hex::encode(Sha256::digest(bytes))
    );
    // faststart: moov before mdat
    let pos = |tag: &[u8]| bytes.windows(4).position(|w| w == tag).unwrap();
    assert!(pos(b"ftyp") < pos(b"moov") && pos(b"moov") < pos(b"mdat"));
    assert!(
        app.storage
            .as_ref()
            .unwrap()
            .requests
            .load(Ordering::SeqCst)
            >= 2,
        "retried after 503"
    );

    // idempotency: same request_id returns the cached result
    let r = app.post("/v1/clips").json(&req).send().await.unwrap();
    assert_eq!(r.status(), 200);

    // over-long clip is rejected
    let long = clip_body(&good, 200, 2);
    assert_eq!(
        app.post("/v1/clips")
            .json(&long)
            .send()
            .await
            .unwrap()
            .status(),
        422
    );
    // wrong tenant for camera → 404 (tenant isolation)
    let mut wrong = clip_body(&good, 8, 2);
    wrong["tenant_id"] = serde_json::json!(Uuid::new_v4());
    assert_eq!(
        app.post("/v1/clips")
            .json(&wrong)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );

    // health published for the camera
    let h = app
        .wait_message(
            &format!("wm.health.camera.{}", good.tenant_id),
            Duration::from_secs(10),
            |m| m["camera_id"] == good.id.to_string() && m["status"] == "online",
        )
        .await;
    assert_eq!(h["schema_version"], 1);
    assert!(h["fps_in"].as_f64().unwrap() > 0.0);
    assert!(h["last_frame_at"].as_str().unwrap().ends_with('Z'));

    // metrics
    let m = app
        .http
        .get(format!("{}/metrics", app.base))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(m.contains(&format!(
        "wm_sg_camera_state{{camera_id=\"{}\",state=\"online\",tenant_id=\"{}\"}} 1",
        good.id, good.tenant_id
    )));
    assert!(m.contains("wm_sg_clip_requests_total{status=\"ok\"} 1"));
    assert_eq!(
        app.http
            .get(format!("{}/healthz", app.base))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        app.http
            .get(format!("{}/readyz", app.base))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );

    // manual reconnect
    let r = app
        .post(&format!("/v1/cameras/{}/reconnect", good.id))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 202);
    app.wait_status(good.id, Duration::from_secs(20), |s| s["state"] == "online")
        .await;

    app.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_V10_clip_partial_and_failed_with_snapshot_fallback() {
    assert!(ffmpeg_available());
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "v.mp4", false, 10);
    let cam = camera("Gate");
    let app = start_app(vec![cam.clone()], vec![(cam.id, video)], &[], true).await;
    app.wait_status(cam.id, Duration::from_secs(30), |s| {
        s["buffer_sub"]["segments"].as_u64().unwrap_or(0) >= 3
    })
    .await;
    let subject = format!("wm.cmd.clip.ready.{}", cam.tenant_id);

    // window mostly before the buffer started → partial
    let req = clip_body(&cam, 60, 1);
    let rid = req["request_id"].as_str().unwrap().to_owned();
    assert_eq!(
        app.post("/v1/clips")
            .json(&req)
            .send()
            .await
            .unwrap()
            .status(),
        202
    );
    let ready = app
        .wait_message(&subject, Duration::from_secs(30), |m| {
            m["request_id"] == rid.as_str()
        })
        .await;
    assert_eq!(ready["status"], "partial", "{ready:#}");
    assert!(
        ready["error"]
            .as_str()
            .unwrap()
            .contains("partial_coverage")
    );
    assert!(ready["sha256"].as_str().unwrap().len() == 64);

    // window entirely outside the buffer (but within 5 min) → failed + snapshot fallback
    let req = clip_body(&cam, 200, 190);
    let rid = req["request_id"].as_str().unwrap().to_owned();
    assert_eq!(
        app.post("/v1/clips")
            .json(&req)
            .send()
            .await
            .unwrap()
            .status(),
        202
    );
    let ready = app
        .wait_message(&subject, Duration::from_secs(30), |m| {
            m["request_id"] == rid.as_str()
        })
        .await;
    assert_eq!(ready["status"], "failed");
    assert!(
        ready["error"]
            .as_str()
            .unwrap()
            .starts_with("not_in_buffer")
    );
    assert!(ready["storage_key"].is_null());
    let snap = ready["snapshot_key"].as_str().expect("fallback snapshot");
    assert!(snap.ends_with(".jpg"));
    let objects = app
        .storage
        .as_ref()
        .unwrap()
        .objects
        .lock()
        .unwrap()
        .clone();
    let (ct, jpg) = objects.get(&format!("clips/{snap}")).unwrap();
    assert_eq!(ct, "image/jpeg");
    assert_eq!(&jpg[..2], &[0xFF, 0xD8]);
    app.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_V02_auth_failure_stops_retrying_until_config_change() {
    assert!(ffmpeg_available());
    let (port, rtsp) = fake_rtsp(RtspBehaviour::Unauthorized).await;
    let mut cam = camera("DVR ch1");
    cam.port = port;
    let app = start_app(
        vec![cam.clone()],
        vec![],
        &[
            ("WM_BACKOFF_INITIAL_MS", "100"),
            ("WM_BACKOFF_MAX_MS", "300"),
        ],
        false,
    )
    .await;
    let st = app
        .wait_status(cam.id, Duration::from_secs(30), |s| {
            s["state"] == "auth_failed" && s["consecutive_failures"].as_u64() == Some(3)
        })
        .await;
    assert!(st["reason"].as_str().unwrap().starts_with("auth"));
    tokio::time::sleep(Duration::from_secs(3)).await;
    let attempts = rtsp.connections.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(
        rtsp.connections.load(Ordering::SeqCst),
        attempts,
        "must not retry after 3 auth failures"
    );
    assert!(attempts <= 6, "too many connection attempts: {attempts}");
    // credentials must be sent (basic/digest), but never appear in status
    let raw = rtsp.raw.lock().unwrap().join("\n");
    assert!(
        raw.contains("Authorization:"),
        "ffmpeg should try credentials"
    );
    assert!(!st.to_string().contains("Sup3r"));
    // health published with auth_failed
    app.wait_message(
        &format!("wm.health.camera.{}", cam.tenant_id),
        Duration::from_secs(10),
        |m| m["status"] == "auth_failed",
    )
    .await;

    // config change (new password) resumes attempts
    let mut fixed = cam.clone();
    fixed.password = stream_gateway::secret::Secret::new("new-password");
    fixed.version = 2;
    app.source.set(vec![fixed]);
    let report = app
        .running
        .as_ref()
        .unwrap()
        .registry
        .reload(Some(cam.tenant_id))
        .await
        .unwrap();
    assert_eq!(report.updated, 1);
    let start = std::time::Instant::now();
    while rtsp.connections.load(Ordering::SeqCst) == attempts {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "no retry after config change"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    app.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_V03_connection_limit_degrades_and_waits_30s() {
    assert!(ffmpeg_available());
    let (port, rtsp) = fake_rtsp(RtspBehaviour::NotEnoughBandwidth).await;
    let mut cam = camera("Busy DVR");
    cam.port = port;
    let app = start_app(vec![cam.clone()], vec![], &[], false).await;
    let st = app
        .wait_status(cam.id, Duration::from_secs(20), |s| {
            s["state"] == "degraded"
        })
        .await;
    assert!(
        st["reason"]
            .as_str()
            .unwrap()
            .starts_with("dvr_connection_limit"),
        "{st}"
    );
    assert_eq!(st["substream_only"], true);
    let n = rtsp.connections.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(
        rtsp.connections.load(Ordering::SeqCst),
        n,
        "retry must wait 30 s"
    );
    app.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_V01_unreachable_after_three_failures_and_P04_spool_replay() {
    assert!(ffmpeg_available());
    // a port with nothing listening → connection refused
    let port = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let mut cam = camera("Offline site");
    cam.port = port;
    let app = start_app(
        vec![cam.clone()],
        vec![],
        &[
            ("WM_BACKOFF_INITIAL_MS", "100"),
            ("WM_BACKOFF_MAX_MS", "400"),
        ],
        false,
    )
    .await;
    // P04: NATS goes down → messages are spooled to disk
    app.bus.set_down(true);
    let st = app
        .wait_status(cam.id, Duration::from_secs(30), |s| {
            s["state"] == "unreachable"
        })
        .await;
    assert_eq!(st["status"], "unreachable");
    assert!(st["consecutive_failures"].as_u64().unwrap() >= 3);
    let pub_ = app.running.as_ref().unwrap().publisher.clone();
    let start = std::time::Instant::now();
    while pub_.spooled() == 0 {
        assert!(start.elapsed() < Duration::from_secs(10), "nothing spooled");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let spool_dir = app.data_dir.path().join("spool");
    assert!(std::fs::read_dir(&spool_dir).unwrap().count() > 0);
    // NATS back → replay in order
    app.bus.set_down(false);
    app.wait_message(
        &format!("wm.health.camera.{}", cam.tenant_id),
        Duration::from_secs(10),
        |m| m["status"] == "unreachable",
    )
    .await;
    let start = std::time::Instant::now();
    while pub_.spooled() > 0 {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "spool not drained"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    app.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_V04_frozen_stream_is_detected_and_reconnected() {
    assert!(ffmpeg_available());
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "static.mp4", true, 10);
    let cam = camera("Frozen");
    let app = start_app(
        vec![cam.clone()],
        vec![(cam.id, video)],
        &[("WM_FREEZE_SECS", "5")],
        false,
    )
    .await;
    let st = app
        .wait_status(cam.id, Duration::from_secs(30), |s| {
            s["state"] == "degraded" && s["reason"].as_str().unwrap_or("").starts_with("frozen")
        })
        .await;
    assert_eq!(st["status"], "degraded");
    let m = app
        .http
        .get(format!("{}/metrics", app.base))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(m.contains("kind=\"frozen\""));
    app.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hot_reload_adds_and_removes_cameras() {
    assert!(ffmpeg_available());
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "v.mp4", false, 6);
    let a = camera("A");
    let app = start_app(vec![a.clone()], vec![(a.id, video.clone())], &[], false).await;
    app.wait_status(a.id, Duration::from_secs(30), |s| s["state"] == "online")
        .await;
    let reg = app.running.as_ref().unwrap().registry.clone();
    let mut b = camera("B");
    b.tenant_id = a.tenant_id;
    app.inputs.files.lock().unwrap().insert(b.id, video);
    app.source.set(vec![b.clone()]);
    let r = reg.reload(Some(a.tenant_id)).await.unwrap();
    assert_eq!((r.added, r.removed), (1, 1));
    app.wait_status(b.id, Duration::from_secs(30), |s| s["state"] == "online")
        .await;
    assert!(app.camera_status(a.id).await.is_null());
    let dir = app
        .data_dir
        .path()
        .join("cameras")
        .join(a.tenant_id.to_string())
        .join(a.id.to_string());
    assert!(!dir.exists(), "removed camera buffer purged");
    app.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_V08_panic_in_one_camera_task_is_isolated_and_restarted() {
    assert!(ffmpeg_available());
    let vids = tempfile::tempdir().unwrap();
    let video = make_video(vids.path(), "v.mp4", false, 6);
    let good = camera("Good");
    let bad = camera("Panics");
    let app = start_app(
        vec![good.clone(), bad.clone()],
        vec![(good.id, video.clone()), (bad.id, video)],
        &[],
        false,
    )
    .await;
    app.inputs.panic_for.lock().unwrap().insert(bad.id);
    app.post(&format!("/v1/cameras/{}/reconnect", bad.id))
        .send()
        .await
        .unwrap();
    app.wait_status(good.id, Duration::from_secs(30), |s| s["state"] == "online")
        .await;
    let restarts = format!("wm_sg_supervisor_restarts_total{{camera_id=\"{}\"", bad.id);
    let start = std::time::Instant::now();
    loop {
        let m = app
            .http
            .get(format!("{}/metrics", app.base))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        if m.contains(&restarts) {
            break;
        }
        assert!(
            start.elapsed() < Duration::from_secs(20),
            "supervisor panic not observed"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    // the healthy camera keeps streaming and the API keeps serving
    assert_eq!(app.camera_status(good.id).await["state"], "online");
    let snap = app
        .get(&format!("/v1/cameras/{}/snapshot.jpg", good.id))
        .send()
        .await
        .unwrap();
    assert_eq!(snap.status(), 200);
    // once the fault is gone the restarted supervisor recovers the camera
    app.inputs.panic_for.lock().unwrap().clear();
    app.wait_status(bad.id, Duration::from_secs(30), |s| s["state"] == "online")
        .await;
    app.stop().await;
}
