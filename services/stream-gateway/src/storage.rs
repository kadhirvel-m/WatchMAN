//! Clip object storage: Supabase Storage (REST) or local directory (dev).

use crate::circuit::CircuitBreaker;
use crate::metrics::Metrics;
use crate::secret::Secret;
use async_trait::async_trait;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Debug, thiserror::Error)]
pub enum StorageError {
    #[error("storage temporarily unavailable: {0}")]
    Transient(String),
    #[error("storage rejected upload: {0}")]
    Permanent(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}

impl StorageError {
    pub fn is_transient(&self) -> bool {
        matches!(self, Self::Transient(_) | Self::Io(_))
    }
}

#[async_trait]
pub trait ObjectStore: Send + Sync {
    async fn put_file(
        &self,
        bucket: &str,
        key: &str,
        path: &Path,
        content_type: &str,
    ) -> Result<(), StorageError>;

    /// Write-once upload for evidence (BL-01): never overwrites an existing
    /// object; "already exists" counts as success (idempotent retries).
    async fn put_file_once(
        &self,
        bucket: &str,
        key: &str,
        path: &Path,
        content_type: &str,
    ) -> Result<(), StorageError> {
        self.put_file(bucket, key, path, content_type).await
    }

    fn name(&self) -> &'static str;
}

/// Object keys are generated from UUIDs/dates only; double-check anyway.
pub fn validate_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 512
        && !key.starts_with('/')
        && !key.contains("..")
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '/' | '.'))
}

pub struct SupabaseStorage {
    client: reqwest::Client,
    base_url: String,
    key: Secret,
    breaker: Mutex<CircuitBreaker>,
    metrics: Arc<Metrics>,
    attempts: u32,
    retry_base: Duration,
}

impl SupabaseStorage {
    pub fn new(base_url: &str, key: Secret, metrics: Arc<Metrics>) -> Result<Self, reqwest::Error> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(120))
            .pool_idle_timeout(Duration::from_secs(60))
            .user_agent("watchman-stream-gateway")
            .build()?;
        Ok(Self {
            client,
            base_url: base_url.trim_end_matches('/').to_owned(),
            key,
            breaker: Mutex::new(CircuitBreaker::new(
                5,
                Duration::from_secs(30),
                Duration::from_secs(300),
            )),
            metrics,
            attempts: 3,
            retry_base: Duration::from_secs(1),
        })
    }

    /// Shorter retries for tests.
    pub fn with_retry(mut self, attempts: u32, base: Duration) -> Self {
        self.attempts = attempts.max(1);
        self.retry_base = base;
        self
    }

    async fn put_once(
        &self,
        bucket: &str,
        key: &str,
        path: &Path,
        content_type: &str,
        upsert: bool,
    ) -> Result<(), StorageError> {
        let file = tokio::fs::File::open(path).await?;
        let len = file.metadata().await?.len();
        let body = reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file));
        let url = format!("{}/storage/v1/object/{bucket}/{key}", self.base_url);
        let resp = self
            .client
            .post(&url)
            .bearer_auth(self.key.expose())
            .header("apikey", self.key.expose())
            .header("content-type", content_type)
            .header("content-length", len)
            .header("x-upsert", if upsert { "true" } else { "false" })
            .header("cache-control", "max-age=3600")
            .body(body)
            .send()
            .await
            .map_err(|e| StorageError::Transient(e.without_url().to_string()))?;
        let status = resp.status();
        if status.is_success() {
            return Ok(());
        }
        // Write-once: Supabase answers 409 (or 400 "Duplicate") when the key exists.
        if !upsert && status.as_u16() == 409 {
            return Ok(());
        }
        let text: String = resp
            .text()
            .await
            .unwrap_or_default()
            .chars()
            .take(300)
            .collect();
        if !upsert && status.as_u16() == 400 && text.contains("Duplicate") {
            return Ok(());
        }
        if status.is_server_error() || status.as_u16() == 429 || status.as_u16() == 408 {
            Err(StorageError::Transient(format!("HTTP {status}: {text}")))
        } else {
            Err(StorageError::Permanent(format!("HTTP {status}: {text}")))
        }
    }
}

#[async_trait]
impl ObjectStore for SupabaseStorage {
    async fn put_file(
        &self,
        bucket: &str,
        key: &str,
        path: &Path,
        content_type: &str,
    ) -> Result<(), StorageError> {
        self.put_with(bucket, key, path, content_type, true).await
    }

    async fn put_file_once(
        &self,
        bucket: &str,
        key: &str,
        path: &Path,
        content_type: &str,
    ) -> Result<(), StorageError> {
        self.put_with(bucket, key, path, content_type, false).await
    }

    fn name(&self) -> &'static str {
        "supabase"
    }
}

impl SupabaseStorage {
    async fn put_with(
        &self,
        bucket: &str,
        key: &str,
        path: &Path,
        content_type: &str,
        upsert: bool,
    ) -> Result<(), StorageError> {
        if !validate_key(key) || !validate_key(bucket) {
            return Err(StorageError::Permanent("invalid object key".into()));
        }
        let allowed = self
            .breaker
            .lock()
            .map(|mut b| b.try_acquire())
            .unwrap_or(true);
        if !allowed {
            return Err(StorageError::Transient("storage circuit open".into()));
        }
        let mut last = StorageError::Transient("no attempt".into());
        for attempt in 0..self.attempts {
            match self.put_once(bucket, key, path, content_type, upsert).await {
                Ok(()) => {
                    if let Ok(mut b) = self.breaker.lock() {
                        b.on_success();
                    }
                    return Ok(());
                }
                Err(e) => {
                    self.metrics.storage_upload_failures.inc();
                    tracing::warn!(attempt, error = %e, "clip upload failed");
                    let transient = e.is_transient();
                    last = e;
                    if !transient {
                        break;
                    }
                    if attempt + 1 < self.attempts {
                        tokio::time::sleep(self.retry_base * 2u32.pow(attempt)).await;
                    }
                }
            }
        }
        if last.is_transient()
            && let Ok(mut b) = self.breaker.lock()
        {
            b.on_failure();
        }
        Err(last)
    }
}

/// Writes objects under a local directory (development / air-gapped).
pub struct LocalStore {
    root: PathBuf,
}

impl LocalStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }
}

#[async_trait]
impl ObjectStore for LocalStore {
    async fn put_file(
        &self,
        bucket: &str,
        key: &str,
        path: &Path,
        _ct: &str,
    ) -> Result<(), StorageError> {
        if !validate_key(key) || !validate_key(bucket) {
            return Err(StorageError::Permanent("invalid object key".into()));
        }
        let dest = self.root.join(bucket).join(key);
        if let Some(parent) = dest.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        tokio::fs::copy(path, &dest).await?;
        Ok(())
    }
    async fn put_file_once(
        &self,
        bucket: &str,
        key: &str,
        path: &Path,
        ct: &str,
    ) -> Result<(), StorageError> {
        if validate_key(key)
            && validate_key(bucket)
            && tokio::fs::metadata(self.root.join(bucket).join(key))
                .await
                .is_ok()
        {
            return Ok(());
        }
        self.put_file(bucket, key, path, ct).await
    }
    fn name(&self) -> &'static str {
        "local"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_validation() {
        assert!(validate_key("t/c/2026-12-01/r.mp4"));
        assert!(!validate_key("../etc/passwd"));
        assert!(!validate_key("/abs"));
        assert!(!validate_key("a b"));
        assert!(!validate_key("a?b"));
    }

    #[tokio::test]
    async fn local_store_writes_file() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("x.mp4");
        std::fs::write(&src, b"data").unwrap();
        let store = LocalStore::new(dir.path().join("out"));
        store
            .put_file("clips", "t/c/d/r.mp4", &src, "video/mp4")
            .await
            .unwrap();
        assert_eq!(
            std::fs::read(dir.path().join("out/clips/t/c/d/r.mp4")).unwrap(),
            b"data"
        );
        assert!(
            store
                .put_file("clips", "../x", &src, "video/mp4")
                .await
                .is_err()
        );
    }
}
