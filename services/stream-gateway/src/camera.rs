//! Camera configuration model (loaded from the `cameras` + `sites` tables).

use crate::secret::Secret;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;
use std::str::FromStr;
use uuid::Uuid;

/// DVR/NVR vendor families with known RTSP URL layouts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Vendor {
    /// XMEye / XiongMai and most white-label Chinese DVRs.
    Xmeye,
    /// Dahua and CP Plus (Dahua OEM).
    Dahua,
    /// Hikvision and Prama (Hikvision OEM).
    Hikvision,
    /// Uniview (UNV).
    Uniview,
    /// Generic ONVIF / custom template supplied per camera.
    Generic,
}

impl FromStr for Vendor {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' ', '_'], "")
            .as_str()
        {
            "xmeye" | "xiongmai" | "xm" => Ok(Self::Xmeye),
            "dahua" | "cpplus" | "cp" => Ok(Self::Dahua),
            "hikvision" | "hik" | "prama" | "hikprama" => Ok(Self::Hikvision),
            "uniview" | "unv" => Ok(Self::Uniview),
            "generic" | "onvif" | "custom" | "other" => Ok(Self::Generic),
            other => Err(format!("unknown camera vendor '{other}'")),
        }
    }
}

impl fmt::Display for Vendor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Xmeye => "xmeye",
            Self::Dahua => "dahua",
            Self::Hikvision => "hikvision",
            Self::Uniview => "uniview",
            Self::Generic => "generic",
        })
    }
}

/// Main (high resolution) or sub (low resolution analysis) stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum StreamQuality {
    Main,
    #[default]
    Sub,
}

impl StreamQuality {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Sub => "sub",
        }
    }
}

impl FromStr for StreamQuality {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "main" => Ok(Self::Main),
            "sub" => Ok(Self::Sub),
            other => Err(format!("invalid quality '{other}' (expected main|sub)")),
        }
    }
}

/// RTSP lower transport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RtspTransport {
    #[default]
    Tcp,
    Udp,
}

/// Fully resolved camera configuration. Credentials are decrypted
/// in-memory only and never logged (see [`Secret`]).
#[derive(Clone, Deserialize)]
pub struct CameraConfig {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub name: String,
    pub vendor: Vendor,
    pub host: String,
    #[serde(default = "default_rtsp_port")]
    pub port: u16,
    /// 1-based DVR channel number.
    pub channel: u32,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: Secret,
    /// Only for `Vendor::Generic`: e.g.
    /// `rtsp://{user}:{password}@{host}:{port}/stream{channel}_{stream}`.
    #[serde(default)]
    pub main_url_template: Option<String>,
    #[serde(default)]
    pub sub_url_template: Option<String>,
    #[serde(default)]
    pub transport: RtspTransport,
    /// Also record the main stream (second DVR session) for hi-res clips.
    #[serde(default)]
    pub record_main: bool,
    /// Decoded frame rate offered to vision workers (1..=15).
    #[serde(default = "default_analysis_fps")]
    pub analysis_fps: u32,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Optional per-camera segment buffer quota override (MiB).
    #[serde(default)]
    pub buffer_quota_mb: Option<u64>,
    /// Monotonic config version from the DB (camera + recorder versions).
    #[serde(default)]
    pub version: i64,
    /// DVR/NVR this channel belongs to (session budget is per recorder, V03).
    #[serde(default)]
    pub recorder_id: Option<Uuid>,
    /// Max concurrent RTSP sessions the recorder allows.
    #[serde(default)]
    pub recorder_max_sessions: Option<u32>,
    /// Recorder API / timezone metadata (v1.3; never part of the connection
    /// fingerprint, so changes do not restart the stream).
    #[serde(default)]
    pub ext: CameraExt,
}

/// Recorder and site metadata used by playback, recorder health and escrow.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct CameraExt {
    /// Real recorder vendor (the stream may use `Vendor::Generic` templates).
    #[serde(default)]
    pub recorder_vendor: Option<Vendor>,
    /// Recorder HTTP API port (`recorders.http_port`, default 80).
    #[serde(default)]
    pub recorder_http_port: Option<u16>,
    /// Stored DVR wall-clock offset (`recorders.clock_offset_ms`, DVR minus UTC).
    #[serde(default)]
    pub recorder_clock_offset_ms: Option<i64>,
    /// IANA zone of the site (`sites.timezone`, default Asia/Kolkata).
    #[serde(default)]
    pub site_timezone: Option<String>,
}

/// Fixed UTC offset (minutes) for common IANA zones of the target market.
/// India and its neighbours have no DST, so a fixed offset is exact.
pub fn tz_offset_minutes(tz: Option<&str>, default: i32) -> i32 {
    match tz.map(str::trim) {
        Some("Asia/Kolkata" | "Asia/Calcutta" | "Asia/Colombo" | "IST") => 330,
        Some("Asia/Kathmandu" | "Asia/Katmandu") => 345,
        Some("Asia/Dhaka" | "Asia/Thimphu") => 360,
        Some("Asia/Karachi" | "Indian/Maldives") => 300,
        Some("Asia/Dubai" | "Asia/Muscat") => 240,
        Some("Asia/Riyadh" | "Asia/Qatar" | "Asia/Bahrain" | "Asia/Kuwait") => 180,
        Some("Asia/Singapore" | "Asia/Kuala_Lumpur") => 480,
        Some("UTC" | "Etc/UTC" | "GMT") => 0,
        _ => default,
    }
}

fn default_rtsp_port() -> u16 {
    554
}
fn default_analysis_fps() -> u32 {
    5
}
fn default_true() -> bool {
    true
}

/// Validation failures for a camera row. Invalid cameras are skipped
/// (and reported) instead of failing the whole registry.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CameraConfigError {
    #[error("host is empty or contains forbidden characters")]
    InvalidHost,
    #[error("port must be 1..=65535")]
    InvalidPort,
    #[error("channel must be 1..=256")]
    InvalidChannel,
    #[error("analysis_fps must be 1..=15")]
    InvalidFps,
    #[error("generic vendor requires a sub_url_template")]
    MissingTemplate,
    #[error("url template must start with rtsp:// or rtsps:// and only use known placeholders")]
    InvalidTemplate,
    #[error("name must be 1..=200 characters")]
    InvalidName,
}

impl CameraConfig {
    pub fn validate(&self) -> Result<(), CameraConfigError> {
        if self.name.trim().is_empty() || self.name.chars().count() > 200 {
            return Err(CameraConfigError::InvalidName);
        }
        if !is_valid_host(&self.host) {
            return Err(CameraConfigError::InvalidHost);
        }
        if self.port == 0 {
            return Err(CameraConfigError::InvalidPort);
        }
        if self.channel == 0 || self.channel > 256 {
            return Err(CameraConfigError::InvalidChannel);
        }
        if !(1..=15).contains(&self.analysis_fps) {
            return Err(CameraConfigError::InvalidFps);
        }
        if self.vendor == Vendor::Generic && self.sub_url_template.is_none() {
            return Err(CameraConfigError::MissingTemplate);
        }
        for t in [&self.main_url_template, &self.sub_url_template]
            .into_iter()
            .flatten()
        {
            crate::rtsp_url::validate_template(t)?;
        }
        Ok(())
    }

    /// Fingerprint of everything that affects the upstream connection.
    /// Used by hot reload to decide whether a pipeline must restart.
    pub fn connection_fingerprint(&self) -> String {
        let mut h = Sha256::new();
        for part in [
            self.vendor.to_string(),
            self.host.clone(),
            self.port.to_string(),
            self.channel.to_string(),
            self.username.clone(),
            format!("{:?}", self.transport),
            self.record_main.to_string(),
            self.analysis_fps.to_string(),
            self.main_url_template.clone().unwrap_or_default(),
            self.sub_url_template.clone().unwrap_or_default(),
        ] {
            h.update(part.as_bytes());
            h.update([0u8]);
        }
        h.update(self.password.expose().as_bytes());
        hex::encode(h.finalize())
    }
}

impl fmt::Debug for CameraConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CameraConfig")
            .field("id", &self.id)
            .field("tenant_id", &self.tenant_id)
            .field("site_id", &self.site_id)
            .field("name", &self.name)
            .field("vendor", &self.vendor)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("channel", &self.channel)
            .field("username", &"***")
            .field("password", &self.password)
            .field("record_main", &self.record_main)
            .field("analysis_fps", &self.analysis_fps)
            .field("enabled", &self.enabled)
            .finish()
    }
}

/// Hostname or IP literal; rejects anything that could alter URL structure.
pub fn is_valid_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    if host.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    // bracketed IPv6
    if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return inner.parse::<std::net::Ipv6Addr>().is_ok();
    }
    host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    })
}

#[cfg(test)]
pub(crate) fn test_camera(vendor: Vendor) -> CameraConfig {
    CameraConfig {
        id: Uuid::nil(),
        tenant_id: Uuid::nil(),
        site_id: Uuid::nil(),
        name: "Counter 1".into(),
        vendor,
        host: "192.168.1.10".into(),
        port: 554,
        channel: 3,
        username: "admin".into(),
        password: Secret::new("p@ss:w/rd#1"),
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
        ext: CameraExt::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vendor_aliases() {
        assert_eq!("XiongMai".parse::<Vendor>(), Ok(Vendor::Xmeye));
        assert_eq!("CP-Plus".parse::<Vendor>(), Ok(Vendor::Dahua));
        assert_eq!("prama".parse::<Vendor>(), Ok(Vendor::Hikvision));
        assert_eq!("UNV".parse::<Vendor>(), Ok(Vendor::Uniview));
        assert_eq!("onvif".parse::<Vendor>(), Ok(Vendor::Generic));
        assert!("acme".parse::<Vendor>().is_err());
    }

    #[test]
    fn host_validation_rejects_injection() {
        assert!(is_valid_host("192.168.1.10"));
        assert!(is_valid_host("dvr-1.shop.example.in"));
        assert!(is_valid_host("[fe80::1]"));
        assert!(!is_valid_host("evil@host"));
        assert!(!is_valid_host("host/path"));
        assert!(!is_valid_host("host:554"));
        assert!(!is_valid_host("a b"));
        assert!(!is_valid_host(""));
    }

    #[test]
    fn validate_catches_bad_values() {
        let mut c = test_camera(Vendor::Dahua);
        assert_eq!(c.validate(), Ok(()));
        c.analysis_fps = 30;
        assert_eq!(c.validate(), Err(CameraConfigError::InvalidFps));
        c.analysis_fps = 5;
        c.channel = 0;
        assert_eq!(c.validate(), Err(CameraConfigError::InvalidChannel));
        c.channel = 1;
        c.vendor = Vendor::Generic;
        assert_eq!(c.validate(), Err(CameraConfigError::MissingTemplate));
    }

    #[test]
    fn debug_never_prints_password() {
        let c = test_camera(Vendor::Dahua);
        let d = format!("{c:?}");
        assert!(!d.contains("p@ss"), "{d}");
    }

    #[test]
    fn fingerprint_changes_with_password() {
        let a = test_camera(Vendor::Dahua);
        let mut b = a.clone();
        assert_eq!(a.connection_fingerprint(), b.connection_fingerprint());
        b.password = Secret::new("other");
        assert_ne!(a.connection_fingerprint(), b.connection_fingerprint());
    }
}
