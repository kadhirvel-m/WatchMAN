//! Camera registry sources: Postgres (Supabase schema), JSON file, static.

use crate::camera::{CameraConfig, RtspTransport, Vendor};
use crate::secret::Secret;
use async_trait::async_trait;
use sqlx::postgres::{PgPool, PgPoolOptions};
use sqlx::{Row, postgres::PgRow};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
pub enum SourceError {
    #[error("database error: {0}")]
    Db(#[from] sqlx::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("parse error: {0}")]
    Parse(#[from] serde_json::Error),
}

/// A camera row that could not be turned into a valid config.
#[derive(Debug, Clone, PartialEq)]
pub struct InvalidCamera {
    pub camera_id: Uuid,
    pub tenant_id: Uuid,
    pub error: String,
}

#[derive(Debug, Default)]
pub struct LoadResult {
    pub cameras: Vec<CameraConfig>,
    pub invalid: Vec<InvalidCamera>,
}

#[async_trait]
pub trait CameraSource: Send + Sync {
    /// Load cameras; `tenant` limits the result to one tenant.
    async fn load(&self, tenant: Option<Uuid>) -> Result<LoadResult, SourceError>;
    async fn ping(&self) -> bool {
        true
    }
    fn name(&self) -> &'static str;
}

fn split_valid(all: Vec<CameraConfig>, tenant: Option<Uuid>) -> LoadResult {
    let mut out = LoadResult::default();
    for c in all {
        if tenant.is_some_and(|t| t != c.tenant_id) {
            continue;
        }
        match c.validate() {
            Ok(()) => out.cameras.push(c),
            Err(e) => out.invalid.push(InvalidCamera {
                camera_id: c.id,
                tenant_id: c.tenant_id,
                error: e.to_string(),
            }),
        }
    }
    out
}

/// In-memory source (tests, embedded use).
#[derive(Default)]
pub struct StaticSource {
    cameras: Mutex<Vec<CameraConfig>>,
}

impl StaticSource {
    pub fn new(cameras: Vec<CameraConfig>) -> Self {
        Self {
            cameras: Mutex::new(cameras),
        }
    }
    pub fn set(&self, cameras: Vec<CameraConfig>) {
        if let Ok(mut c) = self.cameras.lock() {
            *c = cameras;
        }
    }
}

#[async_trait]
impl CameraSource for StaticSource {
    async fn load(&self, tenant: Option<Uuid>) -> Result<LoadResult, SourceError> {
        let all = self.cameras.lock().map(|c| c.clone()).unwrap_or_default();
        Ok(split_valid(all, tenant))
    }
    fn name(&self) -> &'static str {
        "static"
    }
}

/// JSON file with an array of [`CameraConfig`] (dev / lab / air-gapped).
pub struct FileSource {
    path: PathBuf,
}

impl FileSource {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
}

#[async_trait]
impl CameraSource for FileSource {
    async fn load(&self, tenant: Option<Uuid>) -> Result<LoadResult, SourceError> {
        let data = tokio::fs::read(&self.path).await?;
        let all: Vec<CameraConfig> = serde_json::from_slice(&data)?;
        Ok(split_valid(all, tenant))
    }
    async fn ping(&self) -> bool {
        tokio::fs::metadata(&self.path).await.is_ok()
    }
    fn name(&self) -> &'static str {
        "file"
    }
}

/// Postgres source reading `public.cameras` + `public.recorders` +
/// `public.sites` + `public.tenants` and decrypting credentials with
/// `wm.get_camera_credentials()` (service role only).
pub struct PgSource {
    pool: PgPool,
    /// Key-encryption key for the pgcrypto secret backend (`wm.kek`).
    kek: Option<Secret>,
}

pub const CAMERA_QUERY: &str = r"
select c.id, c.tenant_id, c.site_id, c.name, c.channel,
       c.rtsp_url_main, c.rtsp_url_sub,
       c.analysis_fps::float8 as analysis_fps,
       c.use_main_stream,
       (c.config_version + coalesce(r.config_version, 0) + s.config_version)::int8 as version,
       r.id as recorder_id, r.vendor, r.host, r.rtsp_port, r.max_sessions,
       r.http_port, r.clock_offset_ms, s.timezone as site_timezone,
       s.status as site_status, t.status::text as tenant_status,
       cred.username, cred.password
  from public.cameras c
  join public.sites s   on s.id = c.site_id and s.tenant_id = c.tenant_id and s.deleted_at is null
  join public.tenants t on t.id = c.tenant_id and t.deleted_at is null
  left join public.recorders r
         on r.id = c.recorder_id and r.tenant_id = c.tenant_id and r.deleted_at is null
  left join lateral wm.get_camera_credentials(c.id) cred on true
 where c.deleted_at is null
   and ($1::uuid is null or c.tenant_id = $1::uuid)
 order by c.tenant_id, c.id";

impl PgSource {
    pub async fn connect(
        url: &Secret,
        max_conns: u32,
        kek: Option<Secret>,
    ) -> Result<Self, SourceError> {
        let pool = PgPoolOptions::new()
            .max_connections(max_conns)
            .acquire_timeout(Duration::from_secs(5))
            .idle_timeout(Duration::from_secs(300))
            .connect_lazy(url.expose())?;
        Ok(Self { pool, kek })
    }
}

/// Map DB row values to a camera config (pure; unit-tested).
#[allow(clippy::too_many_arguments)]
pub fn camera_from_parts(
    id: Uuid,
    tenant_id: Uuid,
    site_id: Uuid,
    name: String,
    channel: Option<i32>,
    rtsp_url_main: Option<String>,
    rtsp_url_sub: Option<String>,
    analysis_fps: f64,
    use_main_stream: bool,
    version: i64,
    recorder: Option<(Uuid, String, String, i32, i32)>,
    site_status: &str,
    tenant_status: &str,
    username: Option<String>,
    password: Option<String>,
) -> Result<CameraConfig, String> {
    let username = username.unwrap_or_default();
    let password = Secret::new(password.unwrap_or_default());
    let enabled = matches!(site_status, "onboarding" | "shadow" | "active")
        && matches!(
            tenant_status,
            "onboarding" | "shadow" | "active" | "grace" | "read_only"
        );
    let fps = analysis_fps.ceil().clamp(1.0, 15.0) as u32;

    let to_template = |url: &str| -> Result<String, String> {
        let (scheme, rest) = url
            .split_once("://")
            .ok_or_else(|| "rtsp url without scheme".to_string())?;
        if rest.contains('@') {
            return Err("rtsp url must not embed credentials".into());
        }
        Ok(if username.is_empty() {
            format!("{scheme}://{rest}")
        } else {
            format!("{scheme}://{{user}}:{{password}}@{rest}")
        })
    };
    let host_of = |url: &str| -> Option<(String, u16)> {
        let rest = url.split_once("://")?.1;
        let authority = rest.split(['/', '?']).next()?;
        if let Some(inner) = authority.strip_prefix('[') {
            let (h, p) = inner.split_once(']')?;
            let port = p
                .strip_prefix(':')
                .and_then(|p| p.parse().ok())
                .unwrap_or(554);
            return Some((format!("[{h}]"), port));
        }
        match authority.rsplit_once(':') {
            Some((h, p)) => Some((h.to_owned(), p.parse().ok()?)),
            None => Some((authority.to_owned(), 554)),
        }
    };

    let has_url = rtsp_url_sub.is_some() || rtsp_url_main.is_some();
    let (vendor, host, port, recorder_id, max_sessions) = match &recorder {
        Some((rid, vendor, host, port, max)) => {
            let v: Vendor = vendor.parse()?;
            let v = if has_url { Vendor::Generic } else { v };
            (
                v,
                host.clone(),
                u16::try_from(*port).map_err(|_| "invalid rtsp_port".to_string())?,
                Some(*rid),
                u32::try_from(*max).ok(),
            )
        }
        None => {
            let url = rtsp_url_sub
                .as_deref()
                .or(rtsp_url_main.as_deref())
                .ok_or_else(|| "camera has neither recorder nor rtsp url".to_string())?;
            let (h, p) = host_of(url).ok_or_else(|| "unparseable rtsp url".to_string())?;
            (Vendor::Generic, h, p, None, None)
        }
    };
    let (main_t, sub_t) = if vendor == Vendor::Generic {
        let sub = rtsp_url_sub
            .as_deref()
            .or(rtsp_url_main.as_deref())
            .map(to_template)
            .transpose()?;
        let main = rtsp_url_main.as_deref().map(to_template).transpose()?;
        (main, sub)
    } else {
        (None, None)
    };

    let cfg = CameraConfig {
        id,
        tenant_id,
        site_id,
        name,
        vendor,
        host,
        port,
        channel: channel.and_then(|c| u32::try_from(c).ok()).unwrap_or(1),
        username,
        password,
        main_url_template: main_t,
        sub_url_template: sub_t,
        transport: RtspTransport::Tcp,
        record_main: use_main_stream,
        analysis_fps: fps,
        enabled,
        buffer_quota_mb: None,
        version,
        recorder_id,
        recorder_max_sessions: max_sessions,
        ext: crate::camera::CameraExt {
            recorder_vendor: recorder.as_ref().and_then(|r| r.1.parse().ok()),
            ..Default::default()
        },
    };
    cfg.validate().map_err(|e| e.to_string())?;
    Ok(cfg)
}

fn row_to_camera(row: &PgRow) -> Result<CameraConfig, (Uuid, Uuid, String)> {
    let id: Uuid = row
        .try_get("id")
        .map_err(|e| (Uuid::nil(), Uuid::nil(), e.to_string()))?;
    let tenant_id: Uuid = row
        .try_get("tenant_id")
        .map_err(|e| (id, Uuid::nil(), e.to_string()))?;
    let get = || -> Result<CameraConfig, String> {
        let recorder = match row
            .try_get::<Option<Uuid>, _>("recorder_id")
            .map_err(|e| e.to_string())?
        {
            Some(rid) => Some((
                rid,
                row.try_get::<String, _>("vendor")
                    .map_err(|e| e.to_string())?,
                row.try_get::<String, _>("host")
                    .map_err(|e| e.to_string())?,
                row.try_get::<i32, _>("rtsp_port")
                    .map_err(|e| e.to_string())?,
                row.try_get::<i32, _>("max_sessions")
                    .map_err(|e| e.to_string())?,
            )),
            None => None,
        };
        camera_from_parts(
            id,
            tenant_id,
            row.try_get("site_id").map_err(|e| e.to_string())?,
            row.try_get("name").map_err(|e| e.to_string())?,
            row.try_get("channel").map_err(|e| e.to_string())?,
            row.try_get("rtsp_url_main").map_err(|e| e.to_string())?,
            row.try_get("rtsp_url_sub").map_err(|e| e.to_string())?,
            row.try_get("analysis_fps").map_err(|e| e.to_string())?,
            row.try_get("use_main_stream").map_err(|e| e.to_string())?,
            row.try_get("version").map_err(|e| e.to_string())?,
            recorder,
            &row.try_get::<String, _>("site_status")
                .map_err(|e| e.to_string())?,
            &row.try_get::<String, _>("tenant_status")
                .map_err(|e| e.to_string())?,
            row.try_get("username").map_err(|e| e.to_string())?,
            row.try_get("password").map_err(|e| e.to_string())?,
        )
    };
    get()
        .map(|mut c| {
            // v1.3 metadata: tolerant reads (absent columns leave defaults).
            c.ext.recorder_http_port = row
                .try_get::<Option<i32>, _>("http_port")
                .ok()
                .flatten()
                .and_then(|p| u16::try_from(p).ok());
            c.ext.recorder_clock_offset_ms = row
                .try_get::<Option<i64>, _>("clock_offset_ms")
                .ok()
                .flatten();
            c.ext.site_timezone = row
                .try_get::<Option<String>, _>("site_timezone")
                .ok()
                .flatten();
            c
        })
        .map_err(|e| (id, tenant_id, e))
}

#[async_trait]
impl CameraSource for PgSource {
    async fn load(&self, tenant: Option<Uuid>) -> Result<LoadResult, SourceError> {
        let mut tx = self.pool.begin().await?;
        // read-only + bounded: never hold locks, never hang the reload loop
        sqlx::query("set transaction read only")
            .execute(&mut *tx)
            .await?;
        sqlx::query("select set_config('statement_timeout', '15000', true)")
            .execute(&mut *tx)
            .await?;
        if let Some(kek) = &self.kek {
            sqlx::query("select set_config('wm.kek', $1, true)")
                .bind(kek.expose())
                .execute(&mut *tx)
                .await?;
        }
        let rows = sqlx::query(CAMERA_QUERY)
            .bind(tenant)
            .fetch_all(&mut *tx)
            .await?;
        tx.rollback().await?;
        let mut out = LoadResult::default();
        for row in &rows {
            match row_to_camera(row) {
                Ok(c) => out.cameras.push(c),
                Err((camera_id, tenant_id, error)) => out.invalid.push(InvalidCamera {
                    camera_id,
                    tenant_id,
                    error,
                }),
            }
        }
        Ok(out)
    }

    async fn ping(&self) -> bool {
        sqlx::query("select 1").execute(&self.pool).await.is_ok()
    }

    fn name(&self) -> &'static str {
        "postgres"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::StreamQuality;
    use crate::rtsp_url::build_rtsp_url;

    fn ids() -> (Uuid, Uuid, Uuid) {
        (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4())
    }

    #[test]
    fn recorder_camera_maps_vendor_and_credentials() {
        let (id, t, s) = ids();
        let rid = Uuid::new_v4();
        let c = camera_from_parts(
            id,
            t,
            s,
            "Cam 1".into(),
            Some(4),
            None,
            None,
            2.5,
            true,
            7,
            Some((rid, "cpplus".into(), "10.8.0.5".into(), 554, 4)),
            "active",
            "active",
            Some("admin".into()),
            Some("pw".into()),
        )
        .unwrap();
        assert_eq!(c.vendor, Vendor::Dahua);
        assert_eq!(c.analysis_fps, 3);
        assert!(c.record_main && c.enabled);
        assert_eq!(c.recorder_max_sessions, Some(4));
        let u = build_rtsp_url(&c, StreamQuality::Sub).unwrap();
        assert_eq!(
            u.expose(),
            "rtsp://admin:pw@10.8.0.5:554/cam/realmonitor?channel=4&subtype=1"
        );
    }

    #[test]
    fn direct_ip_camera_injects_credentials_into_url() {
        let (id, t, s) = ids();
        let c = camera_from_parts(
            id,
            t,
            s,
            "IP cam".into(),
            None,
            Some("rtsp://10.8.0.9:8554/main".into()),
            Some("rtsp://10.8.0.9:8554/sub".into()),
            5.0,
            false,
            1,
            None,
            "shadow",
            "grace",
            Some("u".into()),
            Some("p w".into()),
        )
        .unwrap();
        assert_eq!(c.vendor, Vendor::Generic);
        assert_eq!((c.host.as_str(), c.port), ("10.8.0.9", 8554));
        assert_eq!(
            build_rtsp_url(&c, StreamQuality::Sub).unwrap().expose(),
            "rtsp://u:p%20w@10.8.0.9:8554/sub"
        );
        assert_eq!(
            build_rtsp_url(&c, StreamQuality::Main).unwrap().expose(),
            "rtsp://u:p%20w@10.8.0.9:8554/main"
        );
    }

    #[test]
    fn paused_site_or_tenant_disables_camera() {
        let (id, t, s) = ids();
        let mk = |site: &str, tenant: &str| {
            camera_from_parts(
                id,
                t,
                s,
                "c".into(),
                Some(1),
                None,
                None,
                3.0,
                false,
                1,
                Some((Uuid::nil(), "hikvision".into(), "h".into(), 554, 4)),
                site,
                tenant,
                None,
                None,
            )
            .unwrap()
            .enabled
        };
        assert!(mk("active", "active"));
        assert!(!mk("paused", "active"));
        assert!(!mk("active", "paused"));
        assert!(!mk("decommissioned", "active"));
    }

    #[test]
    fn url_with_embedded_credentials_is_rejected() {
        let (id, t, s) = ids();
        let r = camera_from_parts(
            id,
            t,
            s,
            "c".into(),
            None,
            None,
            Some("rtsp://a:b@h/x".into()),
            3.0,
            false,
            1,
            None,
            "active",
            "active",
            None,
            None,
        );
        assert!(r.is_err());
    }

    #[tokio::test]
    async fn static_source_filters_tenant_and_reports_invalid() {
        let mut a = crate::camera::test_camera(Vendor::Dahua);
        a.id = Uuid::new_v4();
        a.tenant_id = Uuid::new_v4();
        let mut b = a.clone();
        b.id = Uuid::new_v4();
        b.channel = 0; // invalid
        let mut other = a.clone();
        other.id = Uuid::new_v4();
        other.tenant_id = Uuid::new_v4();
        let src = StaticSource::new(vec![a.clone(), b.clone(), other]);
        let r = src.load(Some(a.tenant_id)).await.unwrap();
        assert_eq!(r.cameras.len(), 1);
        assert_eq!(r.invalid.len(), 1);
        assert_eq!(r.invalid[0].camera_id, b.id);
        assert_eq!(src.load(None).await.unwrap().cameras.len(), 2);
    }
}
