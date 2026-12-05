//! HTTP client for recorder (DVR/NVR) APIs with HTTP Digest/Basic auth and
//! DVR-account protection (V02).
//!
//! Lockout rules (cheap DVRs lock the admin account after a few bad logins,
//! which would also kill the RTSP streams that share the account):
//! - an unauthenticated probe that returns a challenge is not a failed login;
//! - a request that carried credentials and still got 401 (with a fresh,
//!   non-stale challenge) is a failed login; the caller stops polling after
//!   `WM_RECORDER_AUTH_FAILURE_LIMIT` (default 1, max 3) until the
//!   credentials change;
//! - a lock indication (`userLocked`, `lockStatus`, HTTP 423) stops polling
//!   for `WM_RECORDER_LOCKOUT_BACKOFF_SECS`;
//! - requests are serialised per recorder and paced.

use crate::dest_guard::DestPolicy;
use crate::secret::Secret;
use md5::{Digest as _, Md5};
use reqwest::Method;
use std::sync::Mutex;
use std::time::Duration;

#[derive(Debug, thiserror::Error, Clone, PartialEq, Eq)]
pub enum RecError {
    #[error("recorder unreachable: {0}")]
    Unreachable(String),
    #[error("recorder rejected the credentials")]
    Auth,
    #[error("recorder account locked")]
    Locked,
    #[error("API not supported by this recorder")]
    Unsupported,
    #[error("recorder returned HTTP {0}")]
    Http(u16),
    #[error("unexpected recorder response: {0}")]
    Parse(String),
    #[error("destination refused by SSRF policy: {0}")]
    Blocked(String),
}

impl RecError {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Unreachable(_) => "unreachable",
            Self::Auth => "auth",
            Self::Locked => "locked",
            Self::Unsupported => "unsupported",
            Self::Http(_) => "http_error",
            Self::Parse(_) => "parse_error",
            Self::Blocked(_) => "blocked",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Challenge {
    realm: String,
    nonce: String,
    opaque: Option<String>,
    qop_auth: bool,
    sha256: bool,
    nc: u32,
}

/// Parse a `WWW-Authenticate` header (`Digest ...` or `Basic ...`).
fn parse_challenge(h: &str) -> Option<(bool, Option<Challenge>, bool)> {
    let h = h.trim();
    if h.len() >= 5 && h[..5].eq_ignore_ascii_case("basic") {
        return Some((true, None, false));
    }
    if !(h.len() >= 6 && h[..6].eq_ignore_ascii_case("digest")) {
        return None;
    }
    let mut realm = None;
    let mut nonce = None;
    let mut opaque = None;
    let mut qop_auth = false;
    let mut stale = false;
    let mut sha256 = false;
    // key=value pairs, values optionally quoted (commas inside quotes allowed)
    let mut rest = &h[6..];
    loop {
        rest = rest.trim_start_matches([' ', ',']);
        let Some(eq) = rest.find('=') else { break };
        let key = rest[..eq].trim().to_ascii_lowercase();
        rest = &rest[eq + 1..];
        let value;
        if let Some(r) = rest.strip_prefix('"') {
            let end = r.find('"').unwrap_or(r.len());
            value = r[..end].to_owned();
            rest = r.get(end + 1..).unwrap_or("");
        } else {
            let end = rest.find(',').unwrap_or(rest.len());
            value = rest[..end].trim().to_owned();
            rest = &rest[end..];
        }
        match key.as_str() {
            "realm" => realm = Some(value),
            "nonce" => nonce = Some(value),
            "opaque" => opaque = Some(value),
            "qop" => qop_auth = value.split(',').any(|q| q.trim() == "auth"),
            "stale" => stale = value.eq_ignore_ascii_case("true"),
            "algorithm" => sha256 = value.eq_ignore_ascii_case("sha-256"),
            _ => {}
        }
    }
    Some((
        false,
        Some(Challenge {
            realm: realm?,
            nonce: nonce?,
            opaque,
            qop_auth,
            sha256,
            nc: 0,
        }),
        stale,
    ))
}

fn hexhash(sha256: bool, s: &str) -> String {
    if sha256 {
        hex::encode(sha2::Sha256::digest(s.as_bytes()))
    } else {
        hex::encode(Md5::digest(s.as_bytes()))
    }
}

/// RFC 7616 `Authorization: Digest ...` value.
fn digest_header(
    c: &mut Challenge,
    user: &str,
    pass: &str,
    method: &str,
    uri: &str,
    cnonce: &str,
) -> String {
    c.nc += 1;
    let nc = format!("{:08x}", c.nc);
    let ha1 = hexhash(c.sha256, &format!("{user}:{}:{pass}", c.realm));
    let ha2 = hexhash(c.sha256, &format!("{method}:{uri}"));
    let response = if c.qop_auth {
        hexhash(
            c.sha256,
            &format!("{ha1}:{}:{nc}:{cnonce}:auth:{ha2}", c.nonce),
        )
    } else {
        hexhash(c.sha256, &format!("{ha1}:{}:{ha2}", c.nonce))
    };
    let alg = if c.sha256 { "SHA-256" } else { "MD5" };
    let mut v = format!(
        "Digest username=\"{user}\", realm=\"{}\", nonce=\"{}\", uri=\"{uri}\", algorithm={alg}, response=\"{response}\"",
        c.realm, c.nonce
    );
    if c.qop_auth {
        v.push_str(&format!(", qop=auth, nc={nc}, cnonce=\"{cnonce}\""));
    }
    if let Some(o) = &c.opaque {
        v.push_str(&format!(", opaque=\"{o}\""));
    }
    v
}

fn looks_locked(status: u16, body: &str) -> bool {
    let b = body.to_ascii_lowercase();
    status == 423
        || ((status == 401 || status == 403)
            && (b.contains("userlocked")
                || b.contains("<lockstatus>lock")
                || b.contains("account locked")
                || b.contains("user locked")
                || b.contains("locked\"")))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthMode {
    Unknown,
    Basic,
    Digest,
}

/// One recorder endpoint.
pub struct RecorderHttp {
    client: reqwest::Client,
    host: String,
    port: u16,
    user: String,
    pass: Secret,
    guard: Option<DestPolicy>,
    state: Mutex<(AuthMode, Option<Challenge>)>,
    lock: tokio::sync::Mutex<()>,
    pace: Duration,
}

pub struct Response {
    pub status: u16,
    pub body: String,
    pub date: Option<String>,
}

impl RecorderHttp {
    pub fn new(
        client: reqwest::Client,
        host: &str,
        port: u16,
        user: &str,
        pass: Secret,
        guard: Option<DestPolicy>,
    ) -> Self {
        Self {
            client,
            host: host.to_owned(),
            port,
            user: user.to_owned(),
            pass,
            guard,
            state: Mutex::new((AuthMode::Unknown, None)),
            lock: tokio::sync::Mutex::new(()),
            pace: Duration::from_millis(150),
        }
    }

    pub fn with_pace(mut self, pace: Duration) -> Self {
        self.pace = pace;
        self
    }

    async fn base(&self) -> Result<(String, String), RecError> {
        let authority = match &self.guard {
            Some(p) => {
                let ip = p
                    .resolve(&self.host, self.port)
                    .await
                    .map_err(RecError::Blocked)?;
                match ip {
                    std::net::IpAddr::V4(a) => format!("{a}:{}", self.port),
                    std::net::IpAddr::V6(a) => format!("[{a}]:{}", self.port),
                }
            }
            None => format!("{}:{}", self.host, self.port),
        };
        Ok((
            format!("http://{authority}"),
            format!("{}:{}", self.host, self.port),
        ))
    }

    async fn send_once(
        &self,
        method: &Method,
        path: &str,
        body: Option<(&str, bytes::Bytes)>,
        auth: Option<String>,
    ) -> Result<(u16, Option<String>, String, Option<String>), RecError> {
        let (base, host_header) = self.base().await?;
        let mut rb = self
            .client
            .request(method.clone(), format!("{base}{path}"))
            .header("host", host_header);
        if let Some(a) = auth {
            rb = rb.header("authorization", a);
        }
        if let Some((ct, b)) = body {
            rb = rb.header("content-type", ct).body(b);
        }
        let resp = rb
            .send()
            .await
            .map_err(|e| RecError::Unreachable(e.without_url().to_string()))?;
        let status = resp.status().as_u16();
        let www = resp
            .headers()
            .get("www-authenticate")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let date = resp
            .headers()
            .get("date")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let mut text = String::new();
        let mut stream = resp;
        // bounded body read (recorder responses are small)
        while let Some(chunk) = stream
            .chunk()
            .await
            .map_err(|e| RecError::Unreachable(e.without_url().to_string()))?
        {
            if text.len() + chunk.len() > 4 * 1024 * 1024 {
                return Err(RecError::Parse("response too large".into()));
            }
            text.push_str(&String::from_utf8_lossy(&chunk));
        }
        Ok((status, www, text, date))
    }

    fn auth_for(&self, method: &Method, uri: &str) -> Option<String> {
        let mut st = self.state.lock().ok()?;
        match st.0 {
            AuthMode::Basic => {
                use base64::Engine as _;
                let raw = format!("{}:{}", self.user, self.pass.expose());
                Some(format!(
                    "Basic {}",
                    base64::engine::general_purpose::STANDARD.encode(raw)
                ))
            }
            AuthMode::Digest => {
                let cnonce = hex::encode(rand::random::<[u8; 8]>());
                let user = self.user.clone();
                let pass = self.pass.expose().to_owned();
                st.1.as_mut()
                    .map(|c| digest_header(c, &user, &pass, method.as_str(), uri, &cnonce))
            }
            AuthMode::Unknown => None,
        }
    }

    /// Perform a request with auth negotiation. Never sends credentials more
    /// than twice per call and only re-sends after a stale-nonce answer.
    pub async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<(&str, &str)>,
    ) -> Result<Response, RecError> {
        let body = body.map(|(ct, b)| (ct, bytes::Bytes::copy_from_slice(b.as_bytes())));
        self.request_bytes(method, path, body).await
    }

    /// Like [`request`](Self::request) with a binary body (talk-down audio).
    pub async fn request_bytes(
        &self,
        method: Method,
        path: &str,
        body: Option<(&str, bytes::Bytes)>,
    ) -> Result<Response, RecError> {
        let _serial = self.lock.lock().await;
        tokio::time::sleep(self.pace).await;
        // `fresh`: the current challenge was obtained during this call, so a
        // 401 to credentials computed from it is a real failed login. A 401 to
        // a cached (possibly expired) nonce is retried once instead, because
        // many DVRs do not set `stale=true`.
        let mut fresh = false;
        let mut retried_stale = false;
        for _ in 0..3 {
            let mode = self.state.lock().map(|s| s.0).unwrap_or(AuthMode::Unknown);
            let auth = self.auth_for(&method, path);
            let carried = auth.is_some();
            let (status, www, text, date) = self
                .send_once(
                    &method,
                    path,
                    body.as_ref().map(|(c, b)| (*c, b.clone())),
                    auth,
                )
                .await?;
            if looks_locked(status, &text) {
                return Err(RecError::Locked);
            }
            if status != 401 {
                return Ok(Response {
                    status,
                    body: text,
                    date,
                });
            }
            if carried && mode == AuthMode::Basic {
                return Err(RecError::Auth);
            }
            let Some((basic, ch, stale)) = www.as_deref().and_then(parse_challenge) else {
                return Err(if carried {
                    RecError::Auth
                } else {
                    RecError::Unsupported
                });
            };
            if carried && fresh {
                if !stale {
                    return Err(RecError::Auth);
                }
                if retried_stale {
                    return Err(RecError::Unreachable(
                        "digest nonce keeps going stale".into(),
                    ));
                }
                retried_stale = true;
            }
            if let Ok(mut st) = self.state.lock() {
                *st = if basic {
                    (AuthMode::Basic, None)
                } else {
                    (AuthMode::Digest, ch)
                };
            }
            fresh = true;
        }
        Err(RecError::Auth)
    }

    pub async fn get(&self, path: &str) -> Result<Response, RecError> {
        self.request(Method::GET, path, None).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_digest_and_basic_challenges() {
        let (basic, c, stale) = parse_challenge(
            r#"Digest realm="IP Camera(C2343)", qop="auth,auth-int", nonce="abc,123", opaque="xyz", algorithm=MD5, stale=FALSE"#,
        )
        .unwrap();
        assert!(!basic && !stale);
        let c = c.unwrap();
        assert_eq!(c.realm, "IP Camera(C2343)");
        assert_eq!(c.nonce, "abc,123");
        assert!(c.qop_auth && !c.sha256);
        assert_eq!(c.opaque.as_deref(), Some("xyz"));
        assert!(parse_challenge("Basic realm=\"dvr\"").unwrap().0);
        assert!(
            parse_challenge("Digest stale=true").is_none(),
            "no realm/nonce"
        );
        assert!(parse_challenge("Bearer x").is_none());
        let (_, _, stale) = parse_challenge(r#"Digest realm="r", nonce="n", stale=TRUE"#).unwrap();
        assert!(stale);
    }

    #[test]
    fn digest_matches_rfc2617_example() {
        // RFC 2617 §3.5 example
        let mut c = Challenge {
            realm: "testrealm@host.com".into(),
            nonce: "dcd98b7102dd2f0e8b11d0f600bfb0c093".into(),
            opaque: Some("5ccc069c403ebaf9f0171e9517f40e41".into()),
            qop_auth: true,
            sha256: false,
            nc: 0,
        };
        let h = digest_header(
            &mut c,
            "Mufasa",
            "Circle Of Life",
            "GET",
            "/dir/index.html",
            "0a4f113b",
        );
        assert!(
            h.contains("response=\"6629fae49393a05397450978507c4ef1\""),
            "{h}"
        );
        assert!(h.contains("nc=00000001"));
        let h2 = digest_header(&mut c, "Mufasa", "Circle Of Life", "GET", "/", "x");
        assert!(h2.contains("nc=00000002"));
    }

    #[test]
    fn lock_detection() {
        assert!(looks_locked(423, ""));
        assert!(looks_locked(
            401,
            "<userCheck><statusValue>401</statusValue><lockStatus>lock</lockStatus></userCheck>"
        ));
        assert!(looks_locked(403, "Error: userLocked"));
        assert!(!looks_locked(401, "Unauthorized"));
        assert!(!looks_locked(200, "userLocked"));
    }
}
