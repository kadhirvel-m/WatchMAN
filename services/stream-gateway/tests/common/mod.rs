//! Shared helpers for integration tests: synthetic video, fake storage,
//! fake RTSP server, app bootstrap.
#![allow(dead_code)]

use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use std::collections::HashMap;
use std::path::{Path as FsPath, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use stream_gateway::app::{Deps, Running, start};
use stream_gateway::bus::{MemoryBus, MessageBus};
use stream_gateway::camera::{CameraConfig, RtspTransport, StreamQuality, Vendor};
use stream_gateway::config::Config;
use stream_gateway::media::ffmpeg::InputSource;
use stream_gateway::metrics::Metrics;
use stream_gateway::secret::{Secret, SecretUrl};
use stream_gateway::source::StaticSource;
use stream_gateway::storage::{ObjectStore, SupabaseStorage};
use stream_gateway::supervisor::{InputFactory, RtspInputFactory};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;

pub const TOKEN: &str = "test-token-0123456789abcdef0123456789";
pub const SERVICE_KEY: &str = "service-role-key-for-tests";

pub fn ffmpeg_available() -> bool {
    std::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|o| o.status.success())
}

/// Generate a synthetic H.264 test video with ffmpeg's `testsrc`
/// (or a static colour for freeze tests).
pub fn make_video(dir: &FsPath, name: &str, static_frames: bool, seconds: u32) -> PathBuf {
    let out = dir.join(name);
    let src = if static_frames {
        "color=c=blue:size=640x360:rate=10".to_string()
    } else {
        "testsrc=size=640x360:rate=10".to_string()
    };
    let status = std::process::Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            &src,
            "-t",
        ])
        .arg(seconds.to_string())
        .args([
            "-c:v",
            "libx264",
            "-g",
            "10",
            "-keyint_min",
            "10",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "ultrafast",
        ])
        .arg(&out)
        .status()
        .expect("run ffmpeg");
    assert!(status.success(), "ffmpeg failed to generate test video");
    out
}

pub fn camera(name: &str) -> CameraConfig {
    CameraConfig {
        id: Uuid::new_v4(),
        tenant_id: Uuid::new_v4(),
        site_id: Uuid::new_v4(),
        name: name.into(),
        vendor: Vendor::Dahua,
        host: "127.0.0.1".into(),
        port: 554,
        channel: 1,
        username: "admin".into(),
        password: Secret::new("Sup3r$ecret!"),
        main_url_template: None,
        sub_url_template: None,
        transport: RtspTransport::Tcp,
        record_main: false,
        analysis_fps: 5,
        enabled: true,
        buffer_quota_mb: None,
        version: 1,
        recorder_id: None,
        recorder_max_sessions: None,
        ext: Default::default(),
    }
}

/// Maps cameras to local files, otherwise falls back to real RTSP URLs.
#[derive(Default)]
pub struct TestInputs {
    pub files: Mutex<HashMap<Uuid, PathBuf>>,
    /// Cameras whose input resolution panics (supervisor isolation test).
    pub panic_for: Mutex<std::collections::HashSet<Uuid>>,
}

impl InputFactory for TestInputs {
    fn input(
        &self,
        cam: &CameraConfig,
        q: StreamQuality,
        cfg: &Config,
    ) -> Result<InputSource, String> {
        assert!(
            !self.panic_for.lock().unwrap().contains(&cam.id),
            "injected panic for isolation test"
        );
        if let Some(p) = self.files.lock().unwrap().get(&cam.id) {
            return Ok(InputSource::File {
                url: SecretUrl::public(p.to_string_lossy().into_owned()),
                realtime: true,
                looped: true,
            });
        }
        RtspInputFactory.input(cam, q, cfg)
    }

    /// Recorded playback from the camera's test file (stands in for the DVR).
    fn playback_input(
        &self,
        cam: &CameraConfig,
        _q: StreamQuality,
        _from: chrono::DateTime<chrono::Utc>,
        _to: chrono::DateTime<chrono::Utc>,
        _clock: &stream_gateway::recorder::DvrClock,
        _cfg: &Config,
    ) -> Result<Option<InputSource>, String> {
        Ok(self
            .files
            .lock()
            .unwrap()
            .get(&cam.id)
            .map(|p| InputSource::File {
                url: SecretUrl::public(p.to_string_lossy().into_owned()),
                realtime: false,
                looped: false,
            }))
    }
}

#[derive(Default)]
pub struct FakeStorageState {
    pub objects: Mutex<HashMap<String, (String, Vec<u8>)>>,
    pub fail_first: AtomicUsize,
    pub requests: AtomicUsize,
}

/// Minimal Supabase Storage stand-in: `POST /storage/v1/object/{bucket}/{*key}`.
pub async fn fake_storage() -> (String, Arc<FakeStorageState>) {
    async fn put(
        State(st): State<Arc<FakeStorageState>>,
        Path((bucket, key)): Path<(String, String)>,
        headers: HeaderMap,
        body: Bytes,
    ) -> StatusCode {
        st.requests.fetch_add(1, Ordering::SeqCst);
        let auth = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if auth != format!("Bearer {SERVICE_KEY}") || headers.get("apikey").is_none() {
            return StatusCode::UNAUTHORIZED;
        }
        let mut cur = st.fail_first.load(Ordering::SeqCst);
        let mut fail_now = false;
        while cur > 0 {
            match st
                .fail_first
                .compare_exchange(cur, cur - 1, Ordering::SeqCst, Ordering::SeqCst)
            {
                Ok(_) => {
                    fail_now = true;
                    break;
                }
                Err(actual) => cur = actual,
            }
        }
        if fail_now {
            return StatusCode::SERVICE_UNAVAILABLE;
        }
        let ct = headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned();
        st.objects
            .lock()
            .unwrap()
            .insert(format!("{bucket}/{key}"), (ct, body.to_vec()));
        StatusCode::OK
    }
    let st = Arc::new(FakeStorageState::default());
    let app = Router::new()
        .route("/storage/v1/object/{bucket}/{*key}", post(put))
        .with_state(st.clone())
        .layer(axum::extract::DefaultBodyLimit::max(256 * 1024 * 1024));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(l, app).await;
    });
    (format!("http://{addr}"), st)
}

#[derive(Clone, Copy)]
pub enum RtspBehaviour {
    Unauthorized,
    NotEnoughBandwidth,
}

#[derive(Default)]
pub struct FakeRtspState {
    pub connections: AtomicUsize,
    pub describes: AtomicUsize,
    pub raw: Mutex<Vec<String>>,
}

/// Tiny RTSP responder used to drive ffmpeg into auth / capacity errors.
pub async fn fake_rtsp(behaviour: RtspBehaviour) -> (u16, Arc<FakeRtspState>) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let st = Arc::new(FakeRtspState::default());
    let st2 = st.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = l.accept().await else {
                return;
            };
            st2.connections.fetch_add(1, Ordering::SeqCst);
            let st3 = st2.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                loop {
                    let n = match sock.read(&mut tmp).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => n,
                    };
                    buf.extend_from_slice(&tmp[..n]);
                    while let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let req = String::from_utf8_lossy(&buf[..end]).into_owned();
                        buf.drain(..end + 4);
                        st3.raw.lock().unwrap().push(req.clone());
                        let cseq = req
                            .lines()
                            .find_map(|l| {
                                l.strip_prefix("CSeq:").or_else(|| l.strip_prefix("CSeq :"))
                            })
                            .map(|s| s.trim().to_owned())
                            .unwrap_or_else(|| "1".into());
                        let resp = if req.starts_with("OPTIONS") {
                            format!(
                                "RTSP/1.0 200 OK\r\nCSeq: {cseq}\r\nPublic: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n\r\n"
                            )
                        } else if req.starts_with("DESCRIBE") {
                            st3.describes.fetch_add(1, Ordering::SeqCst);
                            match behaviour {
                                RtspBehaviour::Unauthorized => format!(
                                    "RTSP/1.0 401 Unauthorized\r\nCSeq: {cseq}\r\nWWW-Authenticate: Basic realm=\"dvr\"\r\n\r\n"
                                ),
                                RtspBehaviour::NotEnoughBandwidth => {
                                    format!(
                                        "RTSP/1.0 453 Not Enough Bandwidth\r\nCSeq: {cseq}\r\n\r\n"
                                    )
                                }
                            }
                        } else {
                            format!(
                                "RTSP/1.0 455 Method Not Valid In This State\r\nCSeq: {cseq}\r\n\r\n"
                            )
                        };
                        if sock.write_all(resp.as_bytes()).await.is_err() {
                            return;
                        }
                    }
                }
            });
        }
    });
    (port, st)
}

pub struct TestApp {
    pub running: Option<Running>,
    pub base: String,
    pub bus: Arc<MemoryBus>,
    pub source: Arc<StaticSource>,
    pub inputs: Arc<TestInputs>,
    pub storage: Option<Arc<FakeStorageState>>,
    pub data_dir: tempfile::TempDir,
    pub http: reqwest::Client,
}

pub async fn start_app(
    cameras: Vec<CameraConfig>,
    files: Vec<(Uuid, PathBuf)>,
    extra_env: &[(&str, &str)],
    with_storage: bool,
) -> TestApp {
    let data_dir = tempfile::tempdir().unwrap();
    let data = data_dir.path().to_string_lossy().into_owned();
    let (storage_url, storage_state) = if with_storage {
        let (u, s) = fake_storage().await;
        (Some(u), Some(s))
    } else {
        (None, None)
    };
    let mut pairs: Vec<(String, String)> = vec![
        ("WM_INTERNAL_TOKEN".into(), TOKEN.into()),
        ("WM_CAMERA_SOURCE".into(), "file".into()),
        ("WM_CAMERAS_FILE".into(), "/dev/null".into()),
        ("WM_HTTP_ADDR".into(), "127.0.0.1:0".into()),
        ("WM_DATA_DIR".into(), data),
        ("WM_ENVIRONMENT".into(), "test".into()),
        ("WM_HEALTH_INTERVAL_SECS".into(), "5".into()),
        ("WM_CAMERA_QUOTA_MB".into(), "64".into()),
    ];
    if let Some(u) = &storage_url {
        pairs.push(("WM_SUPABASE_URL".into(), u.clone()));
        pairs.push(("WM_SUPABASE_SERVICE_ROLE_KEY".into(), SERVICE_KEY.into()));
    }
    for (k, v) in extra_env {
        pairs.push(((*k).into(), (*v).into()));
    }
    let cfg = Config::from_pairs(pairs.iter().map(|(k, v)| (k.as_str(), v.as_str()))).unwrap();
    let metrics = Arc::new(Metrics::new());
    let bus = Arc::new(MemoryBus::default());
    let source = Arc::new(StaticSource::new(cameras));
    let inputs = Arc::new(TestInputs::default());
    for (id, p) in files {
        inputs.files.lock().unwrap().insert(id, p);
    }
    let store: Arc<dyn ObjectStore> = match &storage_url {
        Some(u) => Arc::new(
            SupabaseStorage::new(u, Secret::new(SERVICE_KEY), metrics.clone())
                .unwrap()
                .with_retry(3, Duration::from_millis(50)),
        ),
        None => Arc::new(stream_gateway::storage::LocalStore::new(
            data_dir.path().join("objects"),
        )),
    };
    let deps = Deps {
        source: source.clone(),
        inputs: inputs.clone(),
        bus: Some(bus.clone() as Arc<dyn MessageBus>),
        nats: None,
        store,
        metrics,
    };
    let running = start(cfg, deps).await.unwrap();
    let base = format!("http://{}", running.addr);
    TestApp {
        running: Some(running),
        base,
        bus,
        source,
        inputs,
        storage: storage_state,
        data_dir,
        http: reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap(),
    }
}

impl TestApp {
    pub fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .get(format!("{}{path}", self.base))
            .bearer_auth(TOKEN)
    }
    pub fn put(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .put(format!("{}{path}", self.base))
            .bearer_auth(TOKEN)
    }
    pub fn delete(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .delete(format!("{}{path}", self.base))
            .bearer_auth(TOKEN)
    }
    /// Unauthenticated GET (media URLs carry their own token).
    pub fn raw_get(&self, path: &str) -> reqwest::RequestBuilder {
        self.http.get(format!("{}{path}", self.base))
    }
    pub fn post(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .post(format!("{}{path}", self.base))
            .bearer_auth(TOKEN)
    }

    pub async fn camera_status(&self, id: Uuid) -> serde_json::Value {
        let v: serde_json::Value = self
            .get("/v1/cameras")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        v["cameras"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["camera_id"] == id.to_string())
            .cloned()
            .unwrap_or(serde_json::Value::Null)
    }

    /// Poll until `pred(status)` or panic after `timeout`.
    pub async fn wait_status(
        &self,
        id: Uuid,
        timeout: Duration,
        pred: impl Fn(&serde_json::Value) -> bool,
    ) -> serde_json::Value {
        let start = std::time::Instant::now();
        loop {
            let s = self.camera_status(id).await;
            if pred(&s) {
                return s;
            }
            if start.elapsed() > timeout {
                panic!("timed out waiting for camera status; last = {s:#}");
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    pub fn messages_on(&self, prefix: &str) -> Vec<serde_json::Value> {
        self.bus
            .messages()
            .into_iter()
            .filter(|m| m.subject.starts_with(prefix))
            .filter_map(|m| serde_json::from_slice(&m.payload).ok())
            .collect()
    }

    pub async fn wait_message(
        &self,
        prefix: &str,
        timeout: Duration,
        pred: impl Fn(&serde_json::Value) -> bool,
    ) -> serde_json::Value {
        let start = std::time::Instant::now();
        loop {
            if let Some(m) = self.messages_on(prefix).into_iter().find(|m| pred(m)) {
                return m;
            }
            if start.elapsed() > timeout {
                panic!("timed out waiting for message on {prefix}");
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    pub async fn stop(mut self) {
        if let Some(r) = self.running.take() {
            r.shutdown().await;
        }
    }
}
