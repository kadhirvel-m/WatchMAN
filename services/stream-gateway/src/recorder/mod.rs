//! Recorder (DVR/NVR) integration: vendor APIs, recording search, playback
//! URL builders, clock handling (V07) and recorder health (BL-02).

pub mod client;
pub mod health;
pub mod vendors;
pub mod xml;

use crate::camera::{CameraConfig, StreamQuality, Vendor, tz_offset_minutes};
use crate::rtsp_url::encode_component;
use crate::secret::{Secret, SecretUrl};
use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use serde::Serialize;
use uuid::Uuid;

/// Converts between true UTC and the recorder's (often wrong) local clock.
///
/// `clock_offset_ms` = DVR wall clock minus true UTC (measured by the
/// recorder health poller, else `recorders.clock_offset_ms`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DvrClock {
    pub utc_offset_minutes: i32,
    pub clock_offset_ms: i64,
}

impl DvrClock {
    fn shift(&self) -> chrono::Duration {
        chrono::Duration::minutes(i64::from(self.utc_offset_minutes))
            + chrono::Duration::milliseconds(self.clock_offset_ms)
    }
    /// What the DVR's local wall clock shows at true instant `t`.
    pub fn to_dvr_local(&self, t: DateTime<Utc>) -> NaiveDateTime {
        (t + self.shift()).naive_utc()
    }
    /// True instant for a DVR local wall-clock reading.
    pub fn from_dvr_local(&self, n: NaiveDateTime) -> DateTime<Utc> {
        Utc.from_utc_datetime(&n) - self.shift()
    }
    /// DVR's idea of UTC at true instant `t` (clock skew only).
    pub fn to_dvr_utc(&self, t: DateTime<Utc>) -> DateTime<Utc> {
        t + chrono::Duration::milliseconds(self.clock_offset_ms)
    }
    pub fn from_dvr_utc(&self, t: DateTime<Utc>) -> DateTime<Utc> {
        t - chrono::Duration::milliseconds(self.clock_offset_ms)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiskStatus {
    Ok,
    Error,
    Unformatted,
    Missing,
    Maintenance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DiskInfo {
    pub id: String,
    pub status: DiskStatus,
    pub raw_status: String,
    pub capacity_bytes: Option<u64>,
    pub free_bytes: Option<u64>,
}

/// A recorded span on the DVR (true UTC, after clock correction).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecSpan {
    pub channel: u32,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
}

/// Recorder API family used for health and search.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Api {
    HikvisionIsapi,
    DahuaCgi,
    Onvif,
    None,
}

impl Api {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::HikvisionIsapi => "hikvision_isapi",
            Self::DahuaCgi => "dahua_cgi",
            Self::Onvif => "onvif",
            Self::None => "none",
        }
    }
}

/// Everything needed to talk to one recorder, derived from the full camera
/// load (all shards' cameras), so the owning shard knows every channel.
#[derive(Debug, Clone)]
pub struct RecorderInfo {
    pub recorder_id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub vendor: Vendor,
    pub host: String,
    pub http_port: Option<u16>,
    pub username: String,
    pub password: Secret,
    /// (channel, camera id), sorted by channel.
    pub channels: Vec<(u32, Uuid)>,
    pub utc_offset_minutes: i32,
    pub stored_clock_offset_ms: i64,
}

impl RecorderInfo {
    pub fn api(&self) -> Api {
        match self.vendor {
            Vendor::Hikvision => Api::HikvisionIsapi,
            Vendor::Dahua => Api::DahuaCgi,
            Vendor::Uniview | Vendor::Generic => Api::Onvif,
            // XMEye has no HTTP API; many expose ONVIF on a custom port (often 8899).
            Vendor::Xmeye if self.http_port.is_some() => Api::Onvif,
            Vendor::Xmeye => Api::None,
        }
    }
    pub fn port(&self) -> u16 {
        self.http_port.unwrap_or(80)
    }
    /// Changes when anything affecting API login changes (resets V02 stops).
    pub fn fingerprint(&self) -> String {
        use sha2::{Digest, Sha256};
        let mut h = Sha256::new();
        for p in [
            self.host.as_str(),
            &self.port().to_string(),
            &self.username,
            self.password.expose(),
            &self.vendor.to_string(),
        ] {
            h.update(p.as_bytes());
            h.update([0]);
        }
        hex::encode(h.finalize())
    }
}

/// Build the recorder index from the *full* camera list (before sharding).
pub fn recorders_from(
    cams: &[CameraConfig],
    default_utc_offset: i32,
) -> std::collections::HashMap<Uuid, RecorderInfo> {
    let mut out: std::collections::HashMap<Uuid, RecorderInfo> = Default::default();
    for c in cams {
        let Some(rid) = c.recorder_id else { continue };
        let e = out.entry(rid).or_insert_with(|| RecorderInfo {
            recorder_id: rid,
            tenant_id: c.tenant_id,
            site_id: c.site_id,
            vendor: c.ext.recorder_vendor.unwrap_or(c.vendor),
            host: c.host.clone(),
            http_port: c.ext.recorder_http_port,
            username: c.username.clone(),
            password: c.password.clone(),
            channels: Vec::new(),
            utc_offset_minutes: tz_offset_minutes(
                c.ext.site_timezone.as_deref(),
                default_utc_offset,
            ),
            stored_clock_offset_ms: c.ext.recorder_clock_offset_ms.unwrap_or(0),
        });
        if c.tenant_id == e.tenant_id {
            e.channels.push((c.channel, c.id));
        }
    }
    for r in out.values_mut() {
        r.channels.sort_unstable();
        r.channels.dedup_by_key(|x| x.0);
    }
    out
}

/// A `[start, end)` time span.
pub type Span = (DateTime<Utc>, DateTime<Utc>);

/// Merge spans of one channel (touching within 2 s) and clip to [from, to].
pub fn merge_spans(
    spans: impl IntoIterator<Item = (DateTime<Utc>, DateTime<Utc>)>,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Vec<(DateTime<Utc>, DateTime<Utc>)> {
    let mut v: Vec<_> = spans
        .into_iter()
        .map(|(s, e)| (s.max(from), e.min(to)))
        .filter(|(s, e)| e > s)
        .collect();
    v.sort();
    let mut out: Vec<(DateTime<Utc>, DateTime<Utc>)> = Vec::new();
    for (s, e) in v {
        match out.last_mut() {
            Some(last) if s <= last.1 + chrono::Duration::seconds(2) => last.1 = last.1.max(e),
            _ => out.push((s, e)),
        }
    }
    out
}

/// Gaps (≥ `min_gap`) of merged spans within [from, to] and the covered ratio.
pub fn gaps_and_coverage(
    merged: &[(DateTime<Utc>, DateTime<Utc>)],
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    min_gap: chrono::Duration,
) -> (Vec<Span>, f64) {
    let total = (to - from).num_milliseconds().max(1) as f64;
    let covered: i64 = merged
        .iter()
        .map(|(s, e)| (*e - *s).num_milliseconds())
        .sum();
    let mut gaps = Vec::new();
    let mut cursor = from;
    for (s, e) in merged {
        if *s - cursor >= min_gap {
            gaps.push((cursor, *s));
        }
        cursor = cursor.max(*e);
    }
    if to - cursor >= min_gap {
        gaps.push((cursor, to));
    }
    (gaps, (covered as f64 / total).clamp(0.0, 1.0))
}

/// Vendor RTSP playback URL for a recorded time range (DVR clock applied).
/// `None` when the vendor has no (verified) RTSP playback syntax.
pub fn playback_url(
    cam: &CameraConfig,
    quality: StreamQuality,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    clock: &DvrClock,
    xmeye_enabled: bool,
    hik_local_times: bool,
) -> Option<SecretUrl> {
    let vendor = cam.ext.recorder_vendor.unwrap_or(cam.vendor);
    let user = encode_component(&cam.username);
    let pass = encode_component(cam.password.expose());
    let has_creds = !cam.username.is_empty();
    let auth = if has_creds {
        format!("{user}:{pass}@")
    } else {
        String::new()
    };
    let red = if has_creds { "***@" } else { "" };
    let hp = format!("{}:{}", cam.host, cam.port);
    let n = cam.channel;
    let (l_from, l_to) = (clock.to_dvr_local(from), clock.to_dvr_local(to));
    let (full, redacted) = match vendor {
        Vendor::Dahua => {
            let f = |t: NaiveDateTime| t.format("%Y_%m_%d_%H_%M_%S").to_string();
            let sub = u8::from(quality == StreamQuality::Sub);
            let path = format!(
                "/cam/playback?channel={n}&subtype={sub}&starttime={}&endtime={}",
                f(l_from),
                f(l_to)
            );
            (
                format!("rtsp://{auth}{hp}{path}"),
                format!("rtsp://{red}{hp}{path}"),
            )
        }
        Vendor::Hikvision => {
            let (a, b) = if hik_local_times {
                (l_from, l_to)
            } else {
                (
                    clock.to_dvr_utc(from).naive_utc(),
                    clock.to_dvr_utc(to).naive_utc(),
                )
            };
            let f = |t: NaiveDateTime| t.format("%Y%m%dT%H%M%SZ").to_string();
            let track = n * 100 + if quality == StreamQuality::Main { 1 } else { 2 };
            let path = format!(
                "/Streaming/tracks/{track}?starttime={}&endtime={}",
                f(a),
                f(b)
            );
            (
                format!("rtsp://{auth}{hp}{path}"),
                format!("rtsp://{red}{hp}{path}"),
            )
        }
        Vendor::Uniview => {
            // UNV replay uses UTC epoch seconds (device clock corrected).
            let (a, b) = (
                clock.to_dvr_utc(from).timestamp(),
                clock.to_dvr_utc(to).timestamp(),
            );
            let path = format!("/c{n}/b{a}/e{b}/replay/");
            (
                format!("rtsp://{auth}{hp}{path}"),
                format!("rtsp://{red}{hp}{path}"),
            )
        }
        Vendor::Xmeye if xmeye_enabled => {
            // Unverified across firmware families (enable per lab test).
            let f = |t: NaiveDateTime| t.format("%Y%m%d%H%M%S").to_string();
            let s = u8::from(quality == StreamQuality::Sub);
            (
                format!(
                    "rtsp://{hp}/user={user}&password={pass}&channel={n}&stream={s}.sdp?real_stream&playback&starttime={}&endtime={}",
                    f(l_from),
                    f(l_to)
                ),
                format!(
                    "rtsp://{hp}/user=***&password=***&channel={n}&stream={s}.sdp?real_stream&playback&starttime={}&endtime={}",
                    f(l_from),
                    f(l_to)
                ),
            )
        }
        Vendor::Xmeye | Vendor::Generic => return None,
    };
    let mut scrub = vec![cam.password.clone(), Secret::new(pass)];
    if has_creds {
        scrub.push(Secret::new(format!("{user}:")));
    }
    Some(SecretUrl::new(full, redacted, scrub))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::test_camera;

    fn t(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    #[test]
    fn test_V07_dvr_clock_roundtrip_with_skew() {
        // IST site, DVR clock 90 s fast
        let c = DvrClock {
            utc_offset_minutes: 330,
            clock_offset_ms: 90_000,
        };
        let utc = t("2026-12-03T04:30:00Z");
        let local = c.to_dvr_local(utc);
        assert_eq!(local.to_string(), "2026-12-03 10:01:30");
        assert_eq!(c.from_dvr_local(local), utc);
        assert_eq!(c.from_dvr_utc(c.to_dvr_utc(utc)), utc);
    }

    #[test]
    fn test_V07_playback_urls_use_dvr_local_time() {
        let c = DvrClock {
            utc_offset_minutes: 330,
            clock_offset_ms: -30_000,
        };
        let (f, to) = (t("2026-12-03T04:30:00Z"), t("2026-12-03T04:35:00Z"));
        let mut cam = test_camera(Vendor::Dahua);
        let u = playback_url(&cam, StreamQuality::Main, f, to, &c, false, true).unwrap();
        assert!(u.expose().ends_with(
            "/cam/playback?channel=3&subtype=0&starttime=2026_12_03_09_59_30&endtime=2026_12_03_10_04_30"
        ), "{}", u.expose());
        assert!(
            u.expose()
                .contains("admin:p%40ss%3Aw%2Frd%231@192.168.1.10:554")
        );
        assert!(!u.redacted().contains("p%40ss"));
        cam.vendor = Vendor::Hikvision;
        let u = playback_url(&cam, StreamQuality::Main, f, to, &c, false, true).unwrap();
        assert!(u.expose().ends_with(
            "/Streaming/tracks/301?starttime=20261203T095930Z&endtime=20261203T100430Z"
        ));
        let u = playback_url(&cam, StreamQuality::Sub, f, to, &c, false, false).unwrap();
        assert!(u.expose().contains("tracks/302?starttime=20261203T042930Z"));
        cam.vendor = Vendor::Uniview;
        let u = playback_url(&cam, StreamQuality::Main, f, to, &c, false, true).unwrap();
        assert!(
            u.expose()
                .contains(&format!("/c3/b{}/e", f.timestamp() - 30))
        );
        cam.vendor = Vendor::Xmeye;
        assert!(playback_url(&cam, StreamQuality::Main, f, to, &c, false, true).is_none());
        assert!(playback_url(&cam, StreamQuality::Main, f, to, &c, true, true).is_some());
        // Generic stream templates keep the recorder vendor for playback
        cam.vendor = Vendor::Generic;
        assert!(playback_url(&cam, StreamQuality::Main, f, to, &c, false, true).is_none());
        cam.ext.recorder_vendor = Some(Vendor::Dahua);
        assert!(playback_url(&cam, StreamQuality::Main, f, to, &c, false, true).is_some());
    }

    #[test]
    fn spans_gaps_coverage() {
        let from = t("2026-12-03T00:00:00Z");
        let to = t("2026-12-03T01:00:00Z");
        let m = merge_spans(
            [
                (t("2026-12-02T23:50:00Z"), t("2026-12-03T00:10:00Z")),
                (t("2026-12-03T00:10:01Z"), t("2026-12-03T00:20:00Z")),
                (t("2026-12-03T00:40:00Z"), t("2026-12-03T00:50:00Z")),
            ],
            from,
            to,
        );
        assert_eq!(m.len(), 2);
        let (gaps, cov) = gaps_and_coverage(&m, from, to, chrono::Duration::seconds(60));
        assert_eq!(gaps.len(), 2);
        assert_eq!(
            gaps[0],
            (t("2026-12-03T00:20:00Z"), t("2026-12-03T00:40:00Z"))
        );
        assert_eq!(gaps[1].1, to);
        assert!((cov - 0.5).abs() < 0.001, "{cov}");
    }

    #[test]
    fn recorder_index_from_all_cameras() {
        let rid = Uuid::new_v4();
        let mut a = test_camera(Vendor::Generic);
        a.id = Uuid::new_v4();
        a.recorder_id = Some(rid);
        a.channel = 2;
        a.ext.recorder_vendor = Some(Vendor::Hikvision);
        a.ext.site_timezone = Some("Asia/Kathmandu".into());
        let mut b = a.clone();
        b.id = Uuid::new_v4();
        b.channel = 1;
        let mut lone = test_camera(Vendor::Dahua);
        lone.recorder_id = None;
        let idx = recorders_from(&[a.clone(), b.clone(), lone], 330);
        assert_eq!(idx.len(), 1);
        let r = &idx[&rid];
        assert_eq!(r.vendor, Vendor::Hikvision);
        assert_eq!(r.api(), Api::HikvisionIsapi);
        assert_eq!(r.channels, vec![(1, b.id), (2, a.id)]);
        assert_eq!(r.utc_offset_minutes, 345);
        let fp = r.fingerprint();
        let mut r2 = r.clone();
        r2.password = Secret::new("new");
        assert_ne!(fp, r2.fingerprint());
    }
}
