//! Deterrence driver (contract v1.2.1, BL-13): consumes `wm.cmd.deterrence.>`
//! from the bootstrap-defined `WM_CMD` durable `stream-gateway-deterrence`
//! (shared by every shard: credentials come from the full recorder index) and
//! drives the output:
//!
//! - DVR/NVR alarm output: Hikvision ISAPI `PUT /ISAPI/System/IO/outputs/{n}/trigger`,
//!   Dahua CGI `configManager.cgi AlarmOut[n-1].Mode`, ONVIF `tds:SetRelayOutputState`;
//!   switched on for `duration_s`, then off again (always attempted).
//! - Talk-down audio: the signed clip is downloaded (https, ≤ 2 MiB), transcoded
//!   to G.711 µ-law 8 kHz with ffmpeg and posted with Hikvision ISAPI two-way
//!   audio or Dahua `audio.cgi`. ONVIF audio backchannel needs RTSP and is
//!   reported unsupported.
//!
//! Every handled command publishes one `wm.event.deterrence.<tenant>` result
//! (`Nats-Msg-Id: deter-result:<trigger_id>`); the gateway records it on the
//! trigger row and audits it. Cooldown is enforced by the gateway; a
//! per-output in-memory cooldown here is a second guard against duplicates.

use crate::bus::{OutboundMessage, Publisher};
use crate::config::Config;
use crate::metrics::Metrics;
use crate::nats::{CMD_STREAM, PROGRESS_INTERVAL, redelivery_delay};
use crate::recorder::client::{RecError, RecorderHttp};
use crate::recorder::health::RecorderHub;
use crate::recorder::{Api, RecorderInfo};
use async_nats::jetstream::{self, AckKind};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use futures::StreamExt;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_AUDIO_BYTES: usize = 2 * 1024 * 1024;
const MAX_DURATION_S: u32 = 300;

/// `wm.cmd.deterrence.<tenant>` (cmd.deterrence.json; unknown fields ignored).
#[derive(Debug, Clone, Deserialize)]
pub struct DeterrenceCmd {
    pub trigger_id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub output_id: Uuid,
    pub kind: String,
    #[serde(default)]
    pub recorder_id: Option<Uuid>,
    #[serde(default)]
    pub channel: Option<u32>,
    pub duration_s: u32,
    #[serde(default)]
    pub camera_id: Option<Uuid>,
    #[serde(default)]
    pub config: Option<DriverConfig>,
    #[serde(default)]
    pub audio: Vec<AudioClip>,
}

/// `deterrence_outputs.config` driver hints.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct DriverConfig {
    #[serde(default)]
    pub api: Option<String>,
    #[serde(default)]
    pub relay_token: Option<String>,
    #[serde(default)]
    pub audio_channel: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AudioClip {
    pub url: String,
    #[serde(default)]
    pub language: Option<String>,
}

/// One driver step in the result.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ActionResult {
    pub action: &'static str,
    pub ok: bool,
    pub http_status: Option<u16>,
    pub detail: Option<String>,
}

/// `wm.event.deterrence.<tenant>` (event.deterrence.result.json).
#[derive(Debug, Clone, Serialize)]
pub struct DeterrenceResult {
    pub schema_version: u8,
    pub trigger_id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub output_id: Uuid,
    pub status: &'static str,
    pub api: &'static str,
    pub actions: Vec<ActionResult>,
    pub audio_played: bool,
    pub duration_ms: u64,
    pub shard: u32,
    pub error: Option<String>,
    pub at: DateTime<Utc>,
}

/// HTTP request of one alarm-output step (pure; unit tested).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Step {
    pub method: Method,
    pub path: String,
    pub body: Option<(&'static str, String)>,
}

/// Alarm output on/off request for an API (1-based output number).
pub fn alarm_step(api: Api, output: u32, on: bool, relay_token: Option<&str>) -> Option<Step> {
    let n = output.max(1);
    match api {
        Api::HikvisionIsapi => Some(Step {
            method: Method::PUT,
            path: format!("/ISAPI/System/IO/outputs/{n}/trigger"),
            body: Some((
                "application/xml",
                format!(
                    "<?xml version=\"1.0\" encoding=\"UTF-8\"?><IOPortData version=\"2.0\" xmlns=\"http://www.isapi.org/ver20/XMLSchema\"><outputState>{}</outputState></IOPortData>",
                    if on { "high" } else { "low" }
                ),
            )),
        }),
        // Mode: 0 automatic (off unless an event drives it), 1 forced on.
        Api::DahuaCgi => Some(Step {
            method: Method::GET,
            path: format!(
                "/cgi-bin/configManager.cgi?action=setConfig&AlarmOut[{}].Mode={}",
                n - 1,
                u8::from(on)
            ),
            body: None,
        }),
        Api::Onvif => Some(Step {
            method: Method::POST,
            path: "/onvif/device_service".into(),
            body: Some((
                "application/soap+xml; charset=utf-8",
                onvif_envelope(&format!(
                    "<tds:SetRelayOutputState><tds:RelayOutputToken>{}</tds:RelayOutputToken><tds:LogicalState>{}</tds:LogicalState></tds:SetRelayOutputState>",
                    xml_escape(relay_token.unwrap_or("")),
                    if on { "active" } else { "inactive" }
                )),
            )),
        }),
        Api::None => None,
    }
}

fn onvif_envelope(body: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><s:Envelope xmlns:s=\"http://www.w3.org/2003/05/soap-envelope\" xmlns:tds=\"http://www.onvif.org/ver10/device/wsdl\"><s:Body>{body}</s:Body></s:Envelope>"
    )
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Relay tokens from a `GetRelayOutputsResponse` (document order).
pub fn parse_relay_tokens(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(i) = rest.find("RelayOutputs") {
        rest = &rest[i + "RelayOutputs".len()..];
        let Some(end) = rest.find('>') else { break };
        let tag = &rest[..end];
        if let Some(t) = tag.find("token=\"") {
            let v = &tag[t + 7..];
            if let Some(q) = v.find('"') {
                out.push(v[..q].to_owned());
            }
        }
    }
    out
}

/// Resolve the API: an explicit `config.api` wins over the recorder vendor.
pub fn resolve_api(cfg: Option<&DriverConfig>, vendor_api: Api) -> Api {
    match cfg.and_then(|c| c.api.as_deref()) {
        Some("hikvision_isapi") => Api::HikvisionIsapi,
        Some("dahua_cgi") => Api::DahuaCgi,
        Some("onvif") => Api::Onvif,
        _ => vendor_api,
    }
}

/// Overall status from the steps.
pub fn overall(
    alarm_wanted: bool,
    alarm_ok: Option<bool>,
    audio_wanted: bool,
    audio_ok: Option<bool>,
) -> &'static str {
    let alarm = if alarm_wanted { alarm_ok } else { None };
    let audio = if audio_wanted { audio_ok } else { None };
    match (alarm, audio) {
        (None, None) => "unsupported",
        (Some(true), None | Some(true)) | (None, Some(true)) => "ok",
        (Some(true), Some(false)) | (Some(false), Some(true)) => "partial",
        _ => "failed",
    }
}

fn is_alarm_kind(kind: &str) -> bool {
    matches!(kind, "dvr_alarm_out" | "strobe" | "sip_horn")
}

/// Executes deterrence commands.
pub struct DeterrenceDriver {
    cfg: Arc<Config>,
    hub: Option<Arc<RecorderHub>>,
    publisher: Arc<Publisher>,
    http: reqwest::Client,
    last_fired: Mutex<HashMap<Uuid, Instant>>,
    done: Mutex<HashMap<Uuid, Instant>>,
    metrics: Arc<Metrics>,
}

pub(crate) enum Outcome {
    Done(Box<DeterrenceResult>),
    /// Nothing ran yet and the failure looks transient: redeliver.
    Retry(String),
}

impl DeterrenceDriver {
    pub fn new(
        cfg: Arc<Config>,
        hub: Arc<RecorderHub>,
        publisher: Arc<Publisher>,
        metrics: Arc<Metrics>,
    ) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::limited(3))
            .build()
            .unwrap_or_default();
        Self {
            cfg,
            hub: Some(hub),
            publisher,
            http,
            last_fired: Mutex::new(HashMap::new()),
            done: Mutex::new(HashMap::new()),
            metrics,
        }
    }

    fn result(
        &self,
        cmd: &DeterrenceCmd,
        api: Api,
        status: &'static str,
        error: Option<String>,
    ) -> DeterrenceResult {
        DeterrenceResult {
            schema_version: 1,
            trigger_id: cmd.trigger_id,
            tenant_id: cmd.tenant_id,
            site_id: cmd.site_id,
            output_id: cmd.output_id,
            status,
            api: api.as_str(),
            actions: Vec::new(),
            audio_played: false,
            duration_ms: 0,
            shard: self.cfg.shard.index,
            error,
            at: Utc::now(),
        }
    }

    /// Publish a result (spooled when NATS is down).
    pub async fn publish(&self, r: &DeterrenceResult) {
        let Ok(payload) = serde_json::to_vec(r) else {
            return;
        };
        self.publisher
            .publish(OutboundMessage {
                subject: format!("wm.event.deterrence.{}", r.tenant_id),
                payload: Bytes::from(payload),
                msg_id: Some(format!("deter-result:{}", r.trigger_id)),
                headers: Vec::new(),
            })
            .await;
        self.metrics
            .ext
            .deterrence
            .with_label_values(&[r.status])
            .inc();
    }

    /// Second-guard cooldown: true when the output fired too recently.
    pub fn in_cooldown(&self, output: Uuid, now: Instant) -> bool {
        let Ok(mut m) = self.last_fired.lock() else {
            return false;
        };
        m.retain(|_, t| now.duration_since(*t) < Duration::from_secs(3600));
        m.get(&output)
            .is_some_and(|t| now.duration_since(*t) < self.cfg.deterrence.min_gap)
    }

    fn mark_fired(&self, output: Uuid) {
        if let Ok(mut m) = self.last_fired.lock() {
            m.insert(output, Instant::now());
        }
    }

    fn already_done(&self, trigger: Uuid) -> bool {
        let Ok(mut m) = self.done.lock() else {
            return false;
        };
        m.retain(|_, t| t.elapsed() < Duration::from_secs(3600));
        m.contains_key(&trigger)
    }

    fn mark_done(&self, trigger: Uuid) {
        if let Ok(mut m) = self.done.lock() {
            m.insert(trigger, Instant::now());
        }
    }

    fn target(&self, cmd: &DeterrenceCmd) -> Option<RecorderInfo> {
        let hub = self.hub.as_ref()?;
        if let Some(r) = cmd.recorder_id {
            return hub.recorder(r).filter(|i| i.tenant_id == cmd.tenant_id);
        }
        let cam = cmd.camera_id?;
        hub.recorders_all()
            .into_iter()
            .find(|i| i.tenant_id == cmd.tenant_id && i.channels.iter().any(|(_, c)| *c == cam))
    }

    /// Execute one command (any outcome is published, except a retry).
    async fn execute(&self, cmd: &DeterrenceCmd, last_attempt: bool) -> Outcome {
        let Some(info) = self.target(cmd) else {
            return if last_attempt {
                Outcome::Done(Box::new(self.result(
                    cmd,
                    Api::None,
                    "failed",
                    Some("recorder or camera not known to stream-gateway".into()),
                )))
            } else {
                Outcome::Retry("target not loaded yet".into())
            };
        };
        let api = resolve_api(cmd.config.as_ref(), info.api());
        let Some(hub) = self.hub.as_ref() else {
            return Outcome::Retry("no recorder hub".into());
        };
        let http = match hub.api_client(&info) {
            Ok(h) => h,
            Err(e) => {
                return Outcome::Done(Box::new(self.result(
                    cmd,
                    api,
                    "failed",
                    Some(format!("recorder API unavailable: {}", e.label())),
                )));
            }
        };
        let out = self.drive(cmd, api, &http, last_attempt).await;
        if let Outcome::Done(r) = &out {
            let auth_failed = r.actions.iter().any(|a| a.http_status == Some(401));
            hub.note_result(
                &info,
                &if auth_failed {
                    Err(RecError::Auth)
                } else {
                    Ok(())
                },
            );
        }
        out
    }

    /// Drive one output through an API client (alarm on → audio → wait →
    /// alarm off). Pure of target resolution, so it is testable against a
    /// fake recorder.
    pub(crate) async fn drive(
        &self,
        cmd: &DeterrenceCmd,
        api: Api,
        http: &RecorderHttp,
        last_attempt: bool,
    ) -> Outcome {
        let alarm_wanted = is_alarm_kind(&cmd.kind);
        let audio_ch =
            cmd.config
                .as_ref()
                .and_then(|c| c.audio_channel)
                .or(if cmd.kind == "ip_speaker" {
                    Some(cmd.channel.unwrap_or(1))
                } else {
                    None
                });
        let audio_wanted = !cmd.audio.is_empty() && audio_ch.is_some();
        if !alarm_wanted && !audio_wanted {
            return Outcome::Done(Box::new(self.result(
                cmd,
                api,
                "unsupported",
                Some(format!("nothing to drive for kind {}", cmd.kind)),
            )));
        }
        if self.in_cooldown(cmd.output_id, Instant::now()) {
            return Outcome::Done(Box::new(self.result(
                cmd,
                api,
                "failed",
                Some("output in cooldown".into()),
            )));
        }
        let started = Instant::now();
        let duration = Duration::from_secs(u64::from(cmd.duration_s.clamp(1, MAX_DURATION_S)));
        let mut res = self.result(cmd, api, "failed", None);
        let mut alarm_ok = None;
        let mut errors = Vec::new();
        let output = cmd.channel.unwrap_or(1);
        if alarm_wanted {
            match self
                .relay(http, api, output, true, cmd.config.as_ref())
                .await
            {
                Ok((a, token)) => {
                    let ok = a.ok;
                    res.actions.push(a);
                    alarm_ok = Some(ok);
                    if ok {
                        self.mark_fired(cmd.output_id);
                    } else if res.actions.len() == 1
                        && !last_attempt
                        && res.actions[0].http_status.is_none()
                    {
                        // transport failure before anything happened
                        return Outcome::Retry(res.actions[0].detail.clone().unwrap_or_default());
                    }
                    let token_cfg = DriverConfig {
                        relay_token: token,
                        ..cmd.config.clone().unwrap_or_default()
                    };
                    if ok {
                        // audio plays while the alarm is on; the alarm stays on for duration_s
                        let deadline = started + duration;
                        if audio_wanted && let Some(ch) = audio_ch {
                            self.talk_down(http, api, ch, &cmd.audio, &mut res, &mut errors)
                                .await;
                        }
                        tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
                        let off = self.relay(http, api, output, false, Some(&token_cfg)).await;
                        match off {
                            Ok((a, _)) => {
                                if !a.ok {
                                    errors.push("alarm output did not switch off".to_owned());
                                }
                                res.actions.push(a);
                            }
                            Err(e) => errors.push(e),
                        }
                    }
                }
                Err(e) => {
                    if api == Api::None {
                        res.status = "unsupported";
                        res.error = Some(e);
                        return Outcome::Done(Box::new(res));
                    }
                    errors.push(e);
                    alarm_ok = Some(false);
                }
            }
        } else if let Some(ch) = audio_ch {
            self.talk_down(http, api, ch, &cmd.audio, &mut res, &mut errors)
                .await;
            self.mark_fired(cmd.output_id);
        }
        let audio_ok = audio_wanted.then_some(res.audio_played);
        res.status = overall(alarm_wanted, alarm_ok, audio_wanted, audio_ok);
        if res.status == "unsupported" && audio_wanted && api == Api::Onvif {
            res.error = Some("ONVIF audio backchannel is not supported".into());
        }
        if !errors.is_empty() {
            res.error = Some(errors.join("; ").chars().take(500).collect());
        }
        res.duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        res.at = Utc::now();
        Outcome::Done(Box::new(res))
    }

    /// Switch the alarm output; returns the action and the relay token used.
    async fn relay(
        &self,
        http: &RecorderHttp,
        api: Api,
        output: u32,
        on: bool,
        cfg: Option<&DriverConfig>,
    ) -> Result<(ActionResult, Option<String>), String> {
        let action = if on { "alarm_on" } else { "alarm_off" };
        let mut token = cfg.and_then(|c| c.relay_token.clone());
        if api == Api::Onvif && token.is_none() {
            let body = onvif_envelope("<tds:GetRelayOutputs/>");
            let r = http
                .request(
                    Method::POST,
                    "/onvif/device_service",
                    Some(("application/soap+xml; charset=utf-8", &body)),
                )
                .await
                .map_err(|e| format!("onvif GetRelayOutputs: {e}"))?;
            let tokens = parse_relay_tokens(&r.body);
            token = tokens
                .get(usize::try_from(output.saturating_sub(1)).unwrap_or(0))
                .cloned();
            if token.is_none() {
                return Ok((
                    ActionResult {
                        action,
                        ok: false,
                        http_status: Some(r.status),
                        detail: Some("no ONVIF relay output for this channel".into()),
                    },
                    None,
                ));
            }
        }
        let Some(step) = alarm_step(api, output, on, token.as_deref()) else {
            return Err("recorder has no HTTP alarm-output API".into());
        };
        let r = match &step.body {
            Some((ct, b)) => {
                http.request(step.method.clone(), &step.path, Some((ct, b)))
                    .await
            }
            None => http.request(step.method.clone(), &step.path, None).await,
        };
        let action_result = match r {
            Ok(resp) => {
                let ok = (200..300).contains(&resp.status)
                    && !resp.body.contains("Error")
                    && !resp.body.contains("<statusCode>4");
                ActionResult {
                    action,
                    ok,
                    http_status: Some(resp.status),
                    detail: (!ok).then(|| resp.body.chars().take(200).collect()),
                }
            }
            Err(e) => ActionResult {
                action,
                ok: false,
                http_status: matches!(e, RecError::Auth).then_some(401),
                detail: Some(e.to_string().chars().take(200).collect()),
            },
        };
        Ok((action_result, token))
    }

    async fn talk_down(
        &self,
        http: &RecorderHttp,
        api: Api,
        ch: u32,
        clips: &[AudioClip],
        res: &mut DeterrenceResult,
        errors: &mut Vec<String>,
    ) {
        if !matches!(api, Api::HikvisionIsapi | Api::DahuaCgi) {
            res.actions.push(ActionResult {
                action: "audio",
                ok: false,
                http_status: None,
                detail: Some("talk-down audio unsupported for this API".into()),
            });
            errors.push(format!("{} audio backchannel unsupported", api.as_str()));
            return;
        }
        for clip in clips.iter().take(4) {
            let pcm = match self.fetch_mulaw(&clip.url).await {
                Ok(p) => p,
                Err(e) => {
                    errors.push(format!("audio clip: {e}"));
                    continue;
                }
            };
            let a = play_mulaw(http, api, ch, pcm).await;
            let ok = a.ok;
            res.actions.push(a);
            if ok {
                res.audio_played = true;
                return;
            }
        }
        if !res.audio_played && !res.actions.iter().any(|a| a.action == "audio") {
            res.actions.push(ActionResult {
                action: "audio",
                ok: false,
                http_status: None,
                detail: errors.last().cloned(),
            });
        }
    }

    /// Download a clip (https only, bounded) and transcode to G.711 µ-law.
    async fn fetch_mulaw(&self, url: &str) -> Result<Bytes, String> {
        let u = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
        if u.scheme() != "https" {
            return Err("audio url must be https".into());
        }
        let mut resp = self
            .http
            .get(u)
            .send()
            .await
            .map_err(|e| e.without_url().to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status().as_u16()));
        }
        let mut buf = Vec::new();
        while let Some(c) = resp
            .chunk()
            .await
            .map_err(|e| e.without_url().to_string())?
        {
            if buf.len() + c.len() > MAX_AUDIO_BYTES {
                return Err("audio clip too large".into());
            }
            buf.extend_from_slice(&c);
        }
        transcode_mulaw(&self.cfg.ffmpeg_path, buf).await
    }
}

/// ffmpeg: any input → raw G.711 µ-law, 8 kHz mono (max 60 s).
pub async fn transcode_mulaw(ffmpeg: &std::path::Path, input: Vec<u8>) -> Result<Bytes, String> {
    let mut child = tokio::process::Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            "pipe:0",
            "-t",
            "60",
            "-ac",
            "1",
            "-ar",
            "8000",
            "-f",
            "mulaw",
            "pipe:1",
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("ffmpeg: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("ffmpeg stdin")?;
    let writer = tokio::spawn(async move {
        let _ = stdin.write_all(&input).await;
        let _ = stdin.shutdown().await;
    });
    let out = tokio::time::timeout(Duration::from_secs(30), child.wait_with_output())
        .await
        .map_err(|_| "ffmpeg timed out".to_owned())?
        .map_err(|e| format!("ffmpeg: {e}"))?;
    let _ = writer.await;
    if !out.status.success() || out.stdout.is_empty() {
        return Err("ffmpeg could not decode the audio clip".into());
    }
    Ok(Bytes::from(out.stdout))
}

/// Post µ-law audio with the vendor's two-way audio API.
pub async fn play_mulaw(http: &RecorderHttp, api: Api, ch: u32, pcm: Bytes) -> ActionResult {
    let fail = |status: Option<u16>, d: String| ActionResult {
        action: "audio",
        ok: false,
        http_status: status,
        detail: Some(d.chars().take(200).collect()),
    };
    match api {
        Api::HikvisionIsapi => {
            let base = format!("/ISAPI/System/TwoWayAudio/channels/{ch}");
            match http
                .request(Method::PUT, &format!("{base}/open"), None)
                .await
            {
                Ok(r) if (200..300).contains(&r.status) => {}
                Ok(r) => return fail(Some(r.status), "two-way audio open refused".into()),
                Err(e) => return fail(None, e.to_string()),
            }
            let sent = http
                .request_bytes(
                    Method::PUT,
                    &format!("{base}/audioData"),
                    Some(("application/octet-stream", pcm)),
                )
                .await;
            let _ = http
                .request(Method::PUT, &format!("{base}/close"), None)
                .await;
            match sent {
                Ok(r) if (200..300).contains(&r.status) => ActionResult {
                    action: "audio",
                    ok: true,
                    http_status: Some(r.status),
                    detail: None,
                },
                Ok(r) => fail(Some(r.status), "audio data refused".into()),
                Err(e) => fail(None, e.to_string()),
            }
        }
        Api::DahuaCgi => {
            let path =
                format!("/cgi-bin/audio.cgi?action=postAudio&httptype=singlepart&channel={ch}");
            match http
                .request_bytes(Method::POST, &path, Some(("Audio/G.711U", pcm)))
                .await
            {
                Ok(r) if (200..300).contains(&r.status) => ActionResult {
                    action: "audio",
                    ok: true,
                    http_status: Some(r.status),
                    detail: None,
                },
                Ok(r) => fail(Some(r.status), "audio.cgi refused".into()),
                Err(e) => fail(None, e.to_string()),
            }
        }
        _ => fail(None, "unsupported".into()),
    }
}

/// Durable pull consumer on `WM_CMD` (`stream-gateway-deterrence`).
pub async fn run_consumer(
    client: async_nats::Client,
    cfg: Arc<Config>,
    driver: Arc<DeterrenceDriver>,
    cancel: CancellationToken,
) {
    if !cfg.deterrence.enabled {
        return;
    }
    let js = jetstream::new(client);
    let durable = cfg.deterrence.consumer.clone();
    let lanes = Arc::new(tokio::sync::Semaphore::new(16));
    loop {
        if cancel.is_cancelled() {
            return;
        }
        let consumer = async {
            let stream = js.get_stream(CMD_STREAM).await?;
            let consumer: jetstream::consumer::PullConsumer = if cfg.nats_auto_create {
                stream
                    .get_or_create_consumer(&durable, consumer_config(&durable))
                    .await?
            } else {
                stream.get_consumer(&durable).await? // R1: bootstrap-defined only
            };
            Ok::<_, async_nats::Error>(consumer.messages().await?)
        }
        .await;
        let mut messages = match consumer {
            Ok(m) => m,
            Err(e) => {
                tracing::warn!(error = %e, consumer = %durable, "deterrence consumer unavailable (run infra/nats bootstrap); retrying in 5s");
                tokio::select! {
                    () = cancel.cancelled() => return,
                    () = tokio::time::sleep(Duration::from_secs(5)) => continue,
                }
            }
        };
        tracing::info!(consumer = %durable, "deterrence consumer started");
        loop {
            let next = tokio::select! {
                () = cancel.cancelled() => return,
                n = messages.next() => n,
            };
            match next {
                Some(Ok(msg)) => {
                    let Ok(permit) = lanes.clone().acquire_owned().await else {
                        return;
                    };
                    let d = driver.clone();
                    tokio::spawn(async move {
                        d.handle(msg).await;
                        drop(permit);
                    });
                }
                Some(Err(e)) => {
                    tracing::warn!(error = %e, "deterrence consumer error");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                None => break,
            }
        }
    }
}

/// Consumer definition identical to infra/nats/consumers/WM_CMD__stream-gateway-deterrence.json.
pub fn consumer_config(durable: &str) -> jetstream::consumer::pull::Config {
    jetstream::consumer::pull::Config {
        durable_name: Some(durable.to_owned()),
        description: Some(format!("{durable} on wm.cmd.deterrence.>")),
        filter_subject: "wm.cmd.deterrence.>".into(),
        ack_policy: jetstream::consumer::AckPolicy::Explicit,
        ack_wait: crate::nats::ACK_WAIT,
        max_deliver: crate::nats::MAX_DELIVER,
        backoff: crate::nats::REDELIVERY_BACKOFF
            .iter()
            .map(|s| Duration::from_secs(*s))
            .collect(),
        max_ack_pending: 256,
        max_waiting: 512,
        ..Default::default()
    }
}

/// Subject tenant (`wm.cmd.deterrence.<tenant>`).
pub fn subject_tenant(subject: &str) -> Option<Uuid> {
    subject.strip_prefix("wm.cmd.deterrence.")?.parse().ok()
}

impl DeterrenceDriver {
    async fn handle(&self, msg: jetstream::Message) {
        let delivered = msg.info().map(|i| i.delivered).unwrap_or(1);
        let cmd: DeterrenceCmd = match serde_json::from_slice(&msg.payload) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(error = %e, "malformed deterrence command; terminated");
                let _ = msg.ack_with(AckKind::Term).await;
                return;
            }
        };
        if subject_tenant(msg.subject.as_str()) != Some(cmd.tenant_id) {
            tracing::error!(subject = %msg.subject, tenant_id = %cmd.tenant_id, "deterrence subject/payload tenant mismatch; terminated");
            let _ = msg.ack_with(AckKind::Term).await;
            return;
        }
        if self.already_done(cmd.trigger_id) {
            let _ = msg.ack().await;
            return;
        }
        // keep the message while the output runs (up to duration_s + audio)
        let progress_msg = Arc::new(msg);
        let pm = progress_msg.clone();
        let ticker = tokio::spawn(async move {
            let mut t = tokio::time::interval(PROGRESS_INTERVAL);
            t.tick().await;
            loop {
                t.tick().await;
                let _ = pm.ack_with(AckKind::Progress).await;
            }
        });
        let last = delivered >= crate::nats::MAX_DELIVER;
        let outcome = self.execute(&cmd, last).await;
        ticker.abort();
        match outcome {
            Outcome::Done(r) => {
                self.mark_done(cmd.trigger_id);
                tracing::info!(trigger_id = %cmd.trigger_id, output_id = %cmd.output_id, status = r.status, "deterrence executed");
                self.publish(&r).await;
                let _ = progress_msg.ack().await;
            }
            Outcome::Retry(why) => {
                tracing::warn!(trigger_id = %cmd.trigger_id, delivered, reason = %why, "deterrence deferred");
                let _ = progress_msg
                    .ack_with(AckKind::Nak(Some(redelivery_delay(delivered))))
                    .await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alarm_steps_per_vendor() {
        let h = alarm_step(Api::HikvisionIsapi, 2, true, None).unwrap();
        assert_eq!(h.method, Method::PUT);
        assert_eq!(h.path, "/ISAPI/System/IO/outputs/2/trigger");
        assert!(
            h.body
                .unwrap()
                .1
                .contains("<outputState>high</outputState>")
        );
        let off = alarm_step(Api::HikvisionIsapi, 2, false, None).unwrap();
        assert!(
            off.body
                .unwrap()
                .1
                .contains("<outputState>low</outputState>")
        );
        let d = alarm_step(Api::DahuaCgi, 1, true, None).unwrap();
        assert_eq!(
            d.path,
            "/cgi-bin/configManager.cgi?action=setConfig&AlarmOut[0].Mode=1"
        );
        assert!(
            alarm_step(Api::DahuaCgi, 1, false, None)
                .unwrap()
                .path
                .ends_with("Mode=0")
        );
        let o = alarm_step(Api::Onvif, 1, true, Some("Relay<1>")).unwrap();
        let body = o.body.unwrap().1;
        assert!(
            body.contains("<tds:RelayOutputToken>Relay&lt;1&gt;</tds:RelayOutputToken>")
                && body.contains("active")
        );
        assert!(alarm_step(Api::None, 1, true, None).is_none());
    }

    #[test]
    fn parses_onvif_relay_tokens() {
        let xml = r#"<s:Envelope><s:Body><tds:GetRelayOutputsResponse><tds:RelayOutputs token="AlarmOut_0"><tt:Properties/></tds:RelayOutputs><tds:RelayOutputs token="AlarmOut_1"></tds:RelayOutputs></tds:GetRelayOutputsResponse></s:Body></s:Envelope>"#;
        assert_eq!(parse_relay_tokens(xml), vec!["AlarmOut_0", "AlarmOut_1"]);
    }

    #[test]
    fn status_rules() {
        assert_eq!(overall(true, Some(true), false, None), "ok");
        assert_eq!(overall(true, Some(true), true, Some(false)), "partial");
        assert_eq!(overall(true, Some(false), false, None), "failed");
        assert_eq!(overall(false, None, true, Some(true)), "ok");
        assert_eq!(overall(false, None, false, None), "unsupported");
    }

    #[test]
    fn api_override_and_subject() {
        let cfg = DriverConfig {
            api: Some("onvif".into()),
            ..Default::default()
        };
        assert_eq!(resolve_api(Some(&cfg), Api::HikvisionIsapi), Api::Onvif);
        assert_eq!(resolve_api(None, Api::DahuaCgi), Api::DahuaCgi);
        let t = Uuid::new_v4();
        assert_eq!(subject_tenant(&format!("wm.cmd.deterrence.{t}")), Some(t));
        assert_eq!(subject_tenant("wm.cmd.deterrence.nope"), None);
    }

    use crate::bus::{MemoryBus, MessageBus};
    use axum::extract::State;
    use axum::http::{Method as HMethod, Uri};

    #[derive(Default)]
    struct FakeDvr {
        calls: std::sync::Mutex<Vec<(String, String, String)>>,
    }

    async fn fake_handler(
        State(st): State<Arc<FakeDvr>>,
        method: HMethod,
        uri: Uri,
        body: String,
    ) -> (axum::http::StatusCode, String) {
        st.calls
            .lock()
            .unwrap()
            .push((method.to_string(), uri.to_string(), body));
        (axum::http::StatusCode::OK, "<ResponseStatus><statusCode>1</statusCode><statusString>OK</statusString></ResponseStatus>".into())
    }

    async fn fake_dvr() -> (u16, Arc<FakeDvr>) {
        let st = Arc::new(FakeDvr::default());
        let app = axum::Router::new()
            .fallback(fake_handler)
            .with_state(st.clone());
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(l, app).await;
        });
        (port, st)
    }

    fn driver(min_gap: &str) -> (DeterrenceDriver, Arc<MemoryBus>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().to_string_lossy().into_owned();
        let cfg = Config::from_pairs([
            ("WM_INTERNAL_TOKEN", "t0123456789abcdef0123456789abcdef"),
            ("WM_DATA_DIR", data.as_str()),
            ("WM_DETERRENCE_MIN_GAP_SECS", min_gap),
            ("WM_ENVIRONMENT", "test"),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/dev/null"),
        ])
        .unwrap();
        let metrics = Arc::new(Metrics::new());
        let bus = Arc::new(MemoryBus::default());
        let spool = crate::spool::Spool::open(&dir.path().join("spool"), 1 << 20).unwrap();
        let publisher = Arc::new(Publisher::new(
            Some(bus.clone() as Arc<dyn MessageBus>),
            spool,
            metrics.clone(),
        ));
        let d = DeterrenceDriver {
            cfg: Arc::new(cfg),
            hub: None,
            publisher,
            http: reqwest::Client::new(),
            last_fired: Mutex::new(HashMap::new()),
            done: Mutex::new(HashMap::new()),
            metrics,
        };
        (d, bus, dir)
    }

    fn cmd(kind: &str) -> DeterrenceCmd {
        let id = Uuid::new_v4();
        DeterrenceCmd {
            trigger_id: Uuid::new_v4(),
            tenant_id: id,
            site_id: id,
            output_id: Uuid::new_v4(),
            kind: kind.into(),
            recorder_id: None,
            channel: Some(2),
            duration_s: 1,
            camera_id: None,
            config: None,
            audio: Vec::new(),
        }
    }

    #[tokio::test]
    async fn drives_hikvision_alarm_on_then_off_and_publishes() {
        let (port, dvr) = fake_dvr().await;
        let (d, bus, _dir) = driver("30");
        let http = RecorderHttp::new(
            reqwest::Client::new(),
            "127.0.0.1",
            port,
            "admin",
            crate::secret::Secret::new("pw"),
            None,
        )
        .with_pace(Duration::from_millis(1));
        let c = cmd("dvr_alarm_out");
        let Outcome::Done(r) = d.drive(&c, Api::HikvisionIsapi, &http, false).await else {
            panic!("retry")
        };
        assert_eq!(r.status, "ok", "{r:?}");
        assert_eq!(
            r.actions.iter().map(|a| a.action).collect::<Vec<_>>(),
            vec!["alarm_on", "alarm_off"]
        );
        assert!(r.duration_ms >= 1000, "alarm must stay on for duration_s");
        let calls = dvr.calls.lock().unwrap().clone();
        assert_eq!(calls.len(), 2);
        assert_eq!(
            (calls[0].0.as_str(), calls[0].1.as_str()),
            ("PUT", "/ISAPI/System/IO/outputs/2/trigger")
        );
        assert!(calls[0].2.contains("high") && calls[1].2.contains("low"));
        d.publish(&r).await;
        let sent = bus.sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 1);
        assert_eq!(
            sent[0].subject,
            format!("wm.event.deterrence.{}", c.tenant_id)
        );
        assert_eq!(
            sent[0].msg_id.as_deref(),
            Some(format!("deter-result:{}", c.trigger_id).as_str())
        );
        let v: serde_json::Value = serde_json::from_slice(&sent[0].payload).unwrap();
        assert_eq!(v["api"], "hikvision_isapi");
        assert_eq!(v["status"], "ok");
        // the same output again inside min_gap: second guard refuses
        let mut again = cmd("dvr_alarm_out");
        again.output_id = c.output_id;
        let Outcome::Done(r2) = d.drive(&again, Api::HikvisionIsapi, &http, false).await else {
            panic!("retry")
        };
        assert_eq!(r2.status, "failed");
        assert_eq!(
            dvr.calls.lock().unwrap().len(),
            2,
            "cooldown must not touch the DVR"
        );
    }

    #[tokio::test]
    async fn dahua_and_unsupported_paths() {
        let (port, dvr) = fake_dvr().await;
        let (d, _bus, _dir) = driver("0");
        let http = RecorderHttp::new(
            reqwest::Client::new(),
            "127.0.0.1",
            port,
            "admin",
            crate::secret::Secret::new("pw"),
            None,
        )
        .with_pace(Duration::from_millis(1));
        let Outcome::Done(r) = d.drive(&cmd("strobe"), Api::DahuaCgi, &http, false).await else {
            panic!("retry")
        };
        assert_eq!(r.status, "ok");
        assert!(
            dvr.calls.lock().unwrap()[0]
                .1
                .contains("AlarmOut[1].Mode=1")
        );
        let Outcome::Done(r) = d
            .drive(&cmd("dvr_alarm_out"), Api::None, &http, false)
            .await
        else {
            panic!("retry")
        };
        assert_eq!(r.status, "unsupported");
        // speaker with a clip on ONVIF: no backchannel
        let mut sp = cmd("ip_speaker");
        sp.audio = vec![AudioClip {
            url: "https://example.invalid/a.mp3".into(),
            language: Some("ta".into()),
        }];
        let Outcome::Done(r) = d.drive(&sp, Api::Onvif, &http, false).await else {
            panic!("retry")
        };
        assert_eq!(r.status, "failed");
        assert!(
            r.error
                .unwrap_or_default()
                .contains("onvif audio backchannel unsupported")
        );
    }

    #[test]
    fn command_ignores_unknown_fields() {
        let raw = format!(
            r#"{{"schema_version":1,"trigger_id":"{a}","tenant_id":"{a}","site_id":"{a}","output_id":"{a}","kind":"dvr_alarm_out","recorder_id":"{a}","channel":2,"duration_s":10,"source":"web","at":"2026-12-04T10:00:00Z","future":true,"audio":[{{"url":"https://x/a.mp3","language":"ta","message_id":"{a}"}}]}}"#,
            a = Uuid::new_v4()
        );
        let c: DeterrenceCmd = serde_json::from_str(&raw).unwrap();
        assert_eq!(c.channel, Some(2));
        assert_eq!(c.audio.len(), 1);
    }
}
