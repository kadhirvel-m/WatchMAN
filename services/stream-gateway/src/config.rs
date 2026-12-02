//! Service configuration from `WM_*` environment variables (validated).

use crate::secret::Secret;
use figment::Figment;
use figment::providers::{Env, Serialized};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

pub const SERVICE_NAME: &str = "stream-gateway";
/// Hard contract limit for a single clip (contracts §1).
pub const MAX_CLIP_SECONDS_LIMIT: u64 = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CameraSourceKind {
    Postgres,
    File,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LogFormat {
    Json,
    Text,
}

/// Raw, unvalidated view of the environment.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Raw {
    http_addr: String,
    internal_token: Option<String>,
    /// Contract v1.1 R5 name; preferred over `internal_token` when both are set.
    internal_api_token: Option<String>,
    metrics_require_auth: bool,
    camera_source: CameraSourceKind,
    database_url: Option<String>,
    secrets_kek: Option<String>,
    db_max_connections: u32,
    cameras_file: Option<PathBuf>,
    registry_refresh_secs: u64,
    nats_url: Option<String>,
    nats_creds_file: Option<PathBuf>,
    nats_token: Option<String>,
    nats_clip_consumer: String,
    nats_auto_create: bool,
    worker_index: Option<u32>,
    worker_count: Option<u32>,
    /// Shared wm-common name for the shard count (R9). Alias of `WM_WORKER_COUNT`.
    stream_gateway_shards: Option<u32>,
    dest_deny_cidrs: Option<String>,
    dest_allow_cidrs: Option<String>,
    supabase_url: Option<String>,
    supabase_service_role_key: Option<String>,
    storage_bucket: String,
    data_dir: PathBuf,
    segment_seconds: u32,
    camera_quota_mb: u64,
    disk_alert_ratio: f64,
    disk_emergency_ratio: f64,
    spool_dir: Option<PathBuf>,
    spool_max_mb: u64,
    ffmpeg_path: PathBuf,
    ffprobe_path: PathBuf,
    frame_max_width: u32,
    jpeg_quality: u32,
    rtsp_timeout_secs: u64,
    stall_timeout_secs: u64,
    freeze_secs: u64,
    health_interval_secs: u64,
    max_clip_seconds: u64,
    clip_concurrency: usize,
    clip_post_roll_wait_secs: u64,
    clip_ok_coverage: f64,
    mjpeg_max_clients_per_camera: usize,
    mjpeg_max_clients_total: usize,
    backoff_initial_ms: u64,
    backoff_max_ms: u64,
    auth_failure_limit: u32,
    unreachable_after: u32,
    substream_only_retry_secs: u64,
    log_level: String,
    log_format: LogFormat,
    otel_exporter_otlp_endpoint: Option<String>,
    shutdown_grace_secs: u64,
    environment: String,
}

impl Default for Raw {
    fn default() -> Self {
        Self {
            http_addr: "0.0.0.0:8090".into(),
            internal_token: None,
            internal_api_token: None,
            metrics_require_auth: false,
            camera_source: CameraSourceKind::Postgres,
            database_url: None,
            secrets_kek: None,
            db_max_connections: 4,
            cameras_file: None,
            registry_refresh_secs: 300,
            nats_url: None,
            nats_creds_file: None,
            nats_token: None,
            nats_clip_consumer: "stream-gateway-clip-request".into(),
            nats_auto_create: false,
            worker_index: None,
            worker_count: None,
            stream_gateway_shards: None,
            dest_deny_cidrs: None,
            dest_allow_cidrs: None,
            supabase_url: None,
            supabase_service_role_key: None,
            storage_bucket: "clips".into(),
            data_dir: PathBuf::from("/var/lib/wm-stream-gateway"),
            segment_seconds: 2,
            camera_quota_mb: 1024,
            disk_alert_ratio: 0.85,
            disk_emergency_ratio: 0.95,
            spool_dir: None,
            spool_max_mb: 256,
            ffmpeg_path: PathBuf::from("ffmpeg"),
            ffprobe_path: PathBuf::from("ffprobe"),
            frame_max_width: 1280,
            jpeg_quality: 5,
            rtsp_timeout_secs: 10,
            stall_timeout_secs: 15,
            freeze_secs: 30,
            health_interval_secs: 30,
            max_clip_seconds: MAX_CLIP_SECONDS_LIMIT,
            clip_concurrency: 2,
            clip_post_roll_wait_secs: 150,
            clip_ok_coverage: 0.95,
            mjpeg_max_clients_per_camera: 8,
            mjpeg_max_clients_total: 256,
            backoff_initial_ms: 1000,
            backoff_max_ms: 60_000,
            auth_failure_limit: 3,
            unreachable_after: 3,
            substream_only_retry_secs: 30,
            log_level: "info".into(),
            log_format: LogFormat::Json,
            otel_exporter_otlp_endpoint: None,
            shutdown_grace_secs: 20,
            environment: "production".into(),
        }
    }
}

/// Validated configuration.
#[derive(Debug, Clone)]
pub struct Config {
    pub http_addr: SocketAddr,
    pub internal_token: Secret,
    pub metrics_require_auth: bool,
    pub camera_source: CameraSourceKind,
    pub database_url: Option<Secret>,
    /// Key-encryption key for the pgcrypto secret backend (`wm.kek`).
    pub secrets_kek: Option<Secret>,
    pub db_max_connections: u32,
    pub cameras_file: Option<PathBuf>,
    pub registry_refresh: Duration,
    pub nats_url: Option<String>,
    pub nats_creds_file: Option<PathBuf>,
    pub nats_token: Option<Secret>,
    /// Durable prefix; the shard durable is `<prefix>-<worker_index>` (bootstrap-created).
    pub nats_clip_consumer: String,
    /// Dev only (`WM_NATS_AUTO_CREATE=true`): create WM_CMD/WM_CTRL and the shard durable
    /// with the infra/nats definitions if missing. Never in production (R1).
    pub nats_auto_create: bool,
    /// Camera ownership (R9): this replica owns `fnv1a(camera_id) % count == index`.
    pub shard: crate::shard::Shard,
    /// SSRF policy for outbound RTSP (`WM_DEST_DENY_CIDRS` / `WM_DEST_ALLOW_CIDRS`).
    pub dest_policy: crate::dest_guard::DestPolicy,
    pub supabase_url: Option<String>,
    pub supabase_service_role_key: Option<Secret>,
    pub storage_bucket: String,
    pub data_dir: PathBuf,
    pub segment_seconds: u32,
    pub camera_quota_bytes: u64,
    pub disk_alert_ratio: f64,
    pub disk_emergency_ratio: f64,
    pub spool_dir: PathBuf,
    pub spool_max_bytes: u64,
    pub ffmpeg_path: PathBuf,
    pub ffprobe_path: PathBuf,
    pub frame_max_width: u32,
    pub jpeg_quality: u32,
    pub rtsp_timeout: Duration,
    pub stall_timeout: Duration,
    pub freeze_after: Duration,
    pub health_interval: Duration,
    pub max_clip: Duration,
    pub clip_concurrency: usize,
    pub clip_post_roll_wait: Duration,
    pub clip_ok_coverage: f64,
    pub mjpeg_max_clients_per_camera: usize,
    pub mjpeg_max_clients_total: usize,
    pub backoff_initial: Duration,
    pub backoff_max: Duration,
    pub auth_failure_limit: u32,
    pub unreachable_after: u32,
    pub substream_only_retry: Duration,
    pub log_level: String,
    pub log_format: LogFormat,
    pub otel_endpoint: Option<String>,
    pub shutdown_grace: Duration,
    pub environment: String,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("failed to read configuration: {0}")]
    Extract(#[from] Box<figment::Error>),
    #[error("invalid configuration: {0}")]
    Invalid(String),
}

fn invalid(msg: impl Into<String>) -> ConfigError {
    ConfigError::Invalid(msg.into())
}

fn non_empty(v: Option<String>) -> Option<String> {
    v.filter(|s| !s.trim().is_empty())
}

impl Config {
    /// Load from process environment (`WM_*`).
    pub fn from_env() -> Result<Self, ConfigError> {
        let mut fig =
            Figment::from(Serialized::defaults(Raw::default())).merge(Env::prefixed("WM_"));
        // StatefulSet fallback: derive the ordinal from the pod hostname.
        if std::env::var_os("WM_WORKER_INDEX").is_none()
            && let Some(n) = std::env::var("HOSTNAME")
                .ok()
                .as_deref()
                .and_then(crate::shard::ordinal_from_hostname)
        {
            fig = fig.merge(Serialized::default("worker_index", n));
        }
        Self::from_figment(fig)
    }

    /// Load from explicit key/value pairs (tests, tooling).
    pub fn from_pairs<'a>(
        pairs: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) -> Result<Self, ConfigError> {
        let mut fig = Figment::from(Serialized::defaults(Raw::default()));
        for (k, v) in pairs {
            let key = k.strip_prefix("WM_").unwrap_or(k).to_ascii_lowercase();
            // Parse numbers/bools like the env provider does.
            let value = figment::value::Value::from(v.to_string());
            let parsed: figment::value::Value = v.parse().unwrap_or(value);
            fig = fig.merge(Serialized::default(&key, parsed));
        }
        Self::from_figment(fig)
    }

    fn from_figment(fig: Figment) -> Result<Self, ConfigError> {
        let raw: Raw = fig.extract().map_err(Box::new)?;
        Self::validate(raw)
    }

    fn validate(raw: Raw) -> Result<Self, ConfigError> {
        let http_addr: SocketAddr = raw
            .http_addr
            .parse()
            .map_err(|_| invalid("WM_HTTP_ADDR must be host:port"))?;
        let token = non_empty(raw.internal_api_token)
            .or_else(|| non_empty(raw.internal_token))
            .ok_or_else(|| invalid("WM_INTERNAL_API_TOKEN (or WM_INTERNAL_TOKEN) is required"))?;
        if token.len() < 32 {
            return Err(invalid(
                "WM_INTERNAL_API_TOKEN / WM_INTERNAL_TOKEN must be at least 32 characters",
            ));
        }
        // WM_WORKER_COUNT is the service-local name; WM_STREAM_GATEWAY_SHARDS is the
        // wm-common name shared with the gateway, vision-worker and the NATS bootstrap.
        // Either may be set; if both are set they must agree (a mismatch would make this
        // replica claim cameras whose clip requests land on another shard's durable).
        let worker_count = match (raw.worker_count, raw.stream_gateway_shards) {
            (Some(a), Some(b)) if a != b => {
                return Err(invalid(
                    "WM_WORKER_COUNT and WM_STREAM_GATEWAY_SHARDS disagree",
                ));
            }
            (Some(a), _) => a,
            (None, Some(b)) => b,
            (None, None) => 1,
        };
        if !(1..=64).contains(&worker_count) {
            return Err(invalid("WM_WORKER_COUNT must be 1..=64"));
        }
        let worker_index = match raw.worker_index {
            Some(i) if i < worker_count => i,
            Some(_) => return Err(invalid("WM_WORKER_INDEX must be < WM_WORKER_COUNT")),
            None if worker_count == 1 => 0,
            None => {
                return Err(invalid(
                    "WM_WORKER_INDEX is required when WM_WORKER_COUNT > 1",
                ));
            }
        };
        if raw.nats_clip_consumer.is_empty()
            || !raw
                .nats_clip_consumer
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(invalid("WM_NATS_CLIP_CONSUMER has invalid characters"));
        }
        let dest_policy = crate::dest_guard::DestPolicy {
            deny: crate::dest_guard::parse_list(
                raw.dest_deny_cidrs
                    .as_deref()
                    .unwrap_or(crate::dest_guard::DEFAULT_DENY),
            )
            .map_err(|_| invalid("WM_DEST_DENY_CIDRS must be a comma-separated CIDR list"))?,
            allow: crate::dest_guard::parse_list(
                raw.dest_allow_cidrs
                    .as_deref()
                    .unwrap_or(crate::dest_guard::DEFAULT_ALLOW),
            )
            .map_err(|_| invalid("WM_DEST_ALLOW_CIDRS must be a comma-separated CIDR list"))?,
        };
        let database_url = non_empty(raw.database_url).map(Secret::new);
        match raw.camera_source {
            CameraSourceKind::Postgres if database_url.is_none() => {
                return Err(invalid(
                    "WM_DATABASE_URL is required when WM_CAMERA_SOURCE=postgres",
                ));
            }
            CameraSourceKind::File if raw.cameras_file.is_none() => {
                return Err(invalid(
                    "WM_CAMERAS_FILE is required when WM_CAMERA_SOURCE=file",
                ));
            }
            _ => {}
        }
        if raw
            .secrets_kek
            .as_ref()
            .is_some_and(|k| !k.is_empty() && k.len() < 32)
        {
            return Err(invalid("WM_SECRETS_KEK must be at least 32 characters"));
        }
        let supabase_url = non_empty(raw.supabase_url).map(|s| s.trim_end_matches('/').to_owned());
        if let Some(u) = &supabase_url {
            let ok = u.starts_with("https://")
                || (u.starts_with("http://") && raw.environment != "production");
            if !ok {
                return Err(invalid(
                    "WM_SUPABASE_URL must be https:// (http:// only allowed when WM_ENVIRONMENT != production)",
                ));
            }
        }
        let supabase_key = non_empty(raw.supabase_service_role_key).map(Secret::new);
        if supabase_url.is_some() != supabase_key.is_some() {
            return Err(invalid(
                "WM_SUPABASE_URL and WM_SUPABASE_SERVICE_ROLE_KEY must be set together",
            ));
        }
        if raw.storage_bucket.is_empty()
            || !raw
                .storage_bucket
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(invalid("WM_STORAGE_BUCKET has invalid characters"));
        }
        if !(1..=10).contains(&raw.segment_seconds) {
            return Err(invalid("WM_SEGMENT_SECONDS must be 1..=10"));
        }
        if raw.camera_quota_mb < 16 {
            return Err(invalid("WM_CAMERA_QUOTA_MB must be >= 16"));
        }
        if !(0.5..1.0).contains(&raw.disk_alert_ratio)
            || !(raw.disk_alert_ratio..=0.99).contains(&raw.disk_emergency_ratio)
        {
            return Err(invalid(
                "WM_DISK_ALERT_RATIO must be in [0.5,1) and <= WM_DISK_EMERGENCY_RATIO <= 0.99",
            ));
        }
        if raw.max_clip_seconds == 0 || raw.max_clip_seconds > MAX_CLIP_SECONDS_LIMIT {
            return Err(invalid("WM_MAX_CLIP_SECONDS must be 1..=120"));
        }
        if raw.clip_concurrency == 0 || raw.clip_concurrency > 16 {
            return Err(invalid("WM_CLIP_CONCURRENCY must be 1..=16"));
        }
        if !(0.5..=1.0).contains(&raw.clip_ok_coverage) {
            return Err(invalid("WM_CLIP_OK_COVERAGE must be 0.5..=1.0"));
        }
        if !(2..=31).contains(&raw.jpeg_quality) {
            return Err(invalid("WM_JPEG_QUALITY must be 2..=31 (ffmpeg qscale)"));
        }
        if !(160..=3840).contains(&raw.frame_max_width) {
            return Err(invalid("WM_FRAME_MAX_WIDTH must be 160..=3840"));
        }
        if raw.backoff_initial_ms == 0 || raw.backoff_max_ms < raw.backoff_initial_ms {
            return Err(invalid(
                "backoff: 0 < WM_BACKOFF_INITIAL_MS <= WM_BACKOFF_MAX_MS",
            ));
        }
        if raw.auth_failure_limit == 0 || raw.unreachable_after == 0 {
            return Err(invalid(
                "WM_AUTH_FAILURE_LIMIT and WM_UNREACHABLE_AFTER must be >= 1",
            ));
        }
        if raw.stall_timeout_secs < 3 || raw.freeze_secs < 5 || raw.health_interval_secs < 5 {
            return Err(invalid(
                "WM_STALL_TIMEOUT_SECS >= 3, WM_FREEZE_SECS >= 5, WM_HEALTH_INTERVAL_SECS >= 5",
            ));
        }
        if raw.mjpeg_max_clients_per_camera == 0 || raw.mjpeg_max_clients_total == 0 {
            return Err(invalid("MJPEG client limits must be >= 1"));
        }
        let level = raw.log_level.to_ascii_lowercase();
        if !["trace", "debug", "info", "warn", "error"].contains(&level.as_str()) {
            return Err(invalid("WM_LOG_LEVEL must be trace|debug|info|warn|error"));
        }
        let spool_dir = raw.spool_dir.unwrap_or_else(|| raw.data_dir.join("spool"));
        Ok(Self {
            http_addr,
            internal_token: Secret::new(token),
            metrics_require_auth: raw.metrics_require_auth,
            camera_source: raw.camera_source,
            database_url,
            secrets_kek: non_empty(raw.secrets_kek).map(Secret::new),
            db_max_connections: raw.db_max_connections.clamp(1, 32),
            cameras_file: raw.cameras_file,
            registry_refresh: Duration::from_secs(raw.registry_refresh_secs.max(30)),
            nats_url: non_empty(raw.nats_url),
            nats_creds_file: raw.nats_creds_file,
            nats_token: non_empty(raw.nats_token).map(Secret::new),
            nats_clip_consumer: raw.nats_clip_consumer,
            nats_auto_create: raw.nats_auto_create,
            shard: crate::shard::Shard {
                index: worker_index,
                count: worker_count,
            },
            dest_policy,
            supabase_url,
            supabase_service_role_key: supabase_key,
            storage_bucket: raw.storage_bucket,
            data_dir: raw.data_dir,
            segment_seconds: raw.segment_seconds,
            camera_quota_bytes: raw.camera_quota_mb * 1024 * 1024,
            disk_alert_ratio: raw.disk_alert_ratio,
            disk_emergency_ratio: raw.disk_emergency_ratio,
            spool_dir,
            spool_max_bytes: raw.spool_max_mb.max(1) * 1024 * 1024,
            ffmpeg_path: raw.ffmpeg_path,
            ffprobe_path: raw.ffprobe_path,
            frame_max_width: raw.frame_max_width,
            jpeg_quality: raw.jpeg_quality,
            rtsp_timeout: Duration::from_secs(raw.rtsp_timeout_secs.clamp(2, 60)),
            stall_timeout: Duration::from_secs(raw.stall_timeout_secs),
            freeze_after: Duration::from_secs(raw.freeze_secs),
            health_interval: Duration::from_secs(raw.health_interval_secs),
            max_clip: Duration::from_secs(raw.max_clip_seconds),
            clip_concurrency: raw.clip_concurrency,
            clip_post_roll_wait: Duration::from_secs(raw.clip_post_roll_wait_secs.min(600)),
            clip_ok_coverage: raw.clip_ok_coverage,
            mjpeg_max_clients_per_camera: raw.mjpeg_max_clients_per_camera,
            mjpeg_max_clients_total: raw.mjpeg_max_clients_total,
            backoff_initial: Duration::from_millis(raw.backoff_initial_ms),
            backoff_max: Duration::from_millis(raw.backoff_max_ms),
            auth_failure_limit: raw.auth_failure_limit,
            unreachable_after: raw.unreachable_after,
            substream_only_retry: Duration::from_secs(raw.substream_only_retry_secs.max(1)),
            log_level: level,
            log_format: raw.log_format,
            otel_endpoint: non_empty(raw.otel_exporter_otlp_endpoint),
            shutdown_grace: Duration::from_secs(raw.shutdown_grace_secs.clamp(1, 120)),
            environment: raw.environment,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn minimal_file_config_is_valid() {
        let c = Config::from_pairs([
            ("WM_INTERNAL_TOKEN", TOKEN),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/etc/cams.json"),
        ])
        .unwrap();
        assert_eq!(c.http_addr.port(), 8090);
        assert_eq!(c.segment_seconds, 2);
        assert_eq!(c.max_clip, Duration::from_secs(120));
        assert_eq!(c.camera_quota_bytes, 1024 * 1024 * 1024);
    }

    #[test]
    fn test_SA02_dest_policy_config() {
        let base = [
            ("WM_INTERNAL_API_TOKEN", TOKEN),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/etc/cams.json"),
        ];
        let c = Config::from_pairs(base).unwrap();
        assert_eq!(c.dest_policy, crate::dest_guard::DestPolicy::default());
        let c = Config::from_pairs(base.into_iter().chain([
            ("WM_DEST_DENY_CIDRS", "10.0.0.0/8"),
            ("WM_DEST_ALLOW_CIDRS", ""),
        ]))
        .unwrap();
        assert!(
            c.dest_policy
                .check_ip("10.200.0.1".parse().unwrap())
                .is_err()
        );
        assert!(
            Config::from_pairs(
                base.into_iter()
                    .chain([("WM_DEST_DENY_CIDRS", "10.0.0.0/99")])
            )
            .is_err()
        );
    }

    #[test]
    fn test_R9_stream_gateway_shards_alias() {
        let base = [
            ("WM_INTERNAL_API_TOKEN", TOKEN),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/etc/cams.json"),
        ];
        // wm-common name alone
        let c = Config::from_pairs(
            base.into_iter()
                .chain([("WM_STREAM_GATEWAY_SHARDS", "4"), ("WM_WORKER_INDEX", "1")]),
        )
        .unwrap();
        assert_eq!((c.shard.index, c.shard.count), (1, 4));
        // both, agreeing
        let c = Config::from_pairs(base.into_iter().chain([
            ("WM_STREAM_GATEWAY_SHARDS", "2"),
            ("WM_WORKER_COUNT", "2"),
            ("WM_WORKER_INDEX", "0"),
        ]))
        .unwrap();
        assert_eq!(c.shard.count, 2);
        // both, disagreeing
        assert!(
            Config::from_pairs(base.into_iter().chain([
                ("WM_STREAM_GATEWAY_SHARDS", "2"),
                ("WM_WORKER_COUNT", "3"),
                ("WM_WORKER_INDEX", "0"),
            ]))
            .is_err()
        );
        // zero rejected
        assert!(
            Config::from_pairs(base.into_iter().chain([("WM_STREAM_GATEWAY_SHARDS", "0")]))
                .is_err()
        );
    }

    #[test]
    fn test_R9_shard_config() {
        let base = [
            ("WM_INTERNAL_API_TOKEN", TOKEN),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/etc/cams.json"),
        ];
        let c = Config::from_pairs(base).unwrap();
        assert_eq!(c.shard, crate::shard::Shard::SINGLE);
        let c = Config::from_pairs(
            base.into_iter()
                .chain([("WM_WORKER_COUNT", "3"), ("WM_WORKER_INDEX", "2")]),
        )
        .unwrap();
        assert_eq!((c.shard.index, c.shard.count), (2, 3));
        assert!(Config::from_pairs(base.into_iter().chain([("WM_WORKER_COUNT", "3")])).is_err());
        assert!(
            Config::from_pairs(
                base.into_iter()
                    .chain([("WM_WORKER_COUNT", "2"), ("WM_WORKER_INDEX", "2")])
            )
            .is_err()
        );
    }

    #[test]
    fn missing_token_rejected() {
        let e = Config::from_pairs([("WM_CAMERA_SOURCE", "file"), ("WM_CAMERAS_FILE", "/x")]);
        assert!(matches!(e, Err(ConfigError::Invalid(m)) if m.contains("INTERNAL_TOKEN")));
    }

    #[test]
    fn short_token_rejected() {
        let e = Config::from_pairs([
            ("WM_INTERNAL_TOKEN", "short"),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/x"),
        ]);
        assert!(e.is_err());
    }

    #[test]
    fn postgres_requires_database_url() {
        let e = Config::from_pairs([("WM_INTERNAL_TOKEN", TOKEN)]);
        assert!(matches!(e, Err(ConfigError::Invalid(m)) if m.contains("DATABASE_URL")));
    }

    #[test]
    fn clip_limit_cannot_exceed_contract() {
        let e = Config::from_pairs([
            ("WM_INTERNAL_TOKEN", TOKEN),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/x"),
            ("WM_MAX_CLIP_SECONDS", "121"),
        ]);
        assert!(e.is_err());
    }

    #[test]
    fn supabase_http_rejected_in_production() {
        let e = Config::from_pairs([
            ("WM_INTERNAL_TOKEN", TOKEN),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/x"),
            ("WM_SUPABASE_URL", "http://storage"),
            ("WM_SUPABASE_SERVICE_ROLE_KEY", "k"),
        ]);
        assert!(e.is_err());
        let ok = Config::from_pairs([
            ("WM_INTERNAL_TOKEN", TOKEN),
            ("WM_CAMERA_SOURCE", "file"),
            ("WM_CAMERAS_FILE", "/x"),
            ("WM_ENVIRONMENT", "test"),
            ("WM_SUPABASE_URL", "http://storage/"),
            ("WM_SUPABASE_SERVICE_ROLE_KEY", "k"),
        ])
        .unwrap();
        assert_eq!(ok.supabase_url.as_deref(), Some("http://storage"));
    }

    #[test]
    fn debug_output_hides_secrets() {
        let c = Config::from_pairs([
            ("WM_INTERNAL_TOKEN", TOKEN),
            ("WM_DATABASE_URL", "postgres://u:dbpass@db/x"),
        ])
        .unwrap();
        let d = format!("{c:?}");
        assert!(!d.contains(TOKEN) && !d.contains("dbpass"));
    }
}
