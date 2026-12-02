//! Secret-holding types that can never be logged by accident.
//!
//! `Debug` and `Display` are redacted and the memory is zeroed on drop.

use serde::{Deserialize, Deserializer};
use std::fmt;
use zeroize::{Zeroize, ZeroizeOnDrop};

/// An opaque secret string (passwords, tokens, keys).
#[derive(Clone, Default, Zeroize, ZeroizeOnDrop, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// Explicitly expose the secret. Call sites are easy to grep for review.
    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

impl fmt::Display for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

impl<'de> Deserialize<'de> for Secret {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        String::deserialize(d).map(Secret)
    }
}

impl From<String> for Secret {
    fn from(s: String) -> Self {
        Self(s)
    }
}

impl From<&str> for Secret {
    fn from(s: &str) -> Self {
        Self(s.to_owned())
    }
}

/// A URL that embeds credentials. Only the redacted form is printable.
#[derive(Clone)]
pub struct SecretUrl {
    full: Secret,
    redacted: String,
    /// Raw and percent-encoded credential fragments used to scrub
    /// third-party output (e.g. ffmpeg stderr) before it is logged.
    scrub: Vec<Secret>,
}

impl SecretUrl {
    pub fn new(full: String, redacted: String, scrub: Vec<Secret>) -> Self {
        let scrub = scrub
            .into_iter()
            .filter(|s| s.len() >= 2)
            .collect::<Vec<_>>();
        Self {
            full: Secret::new(full),
            redacted,
            scrub,
        }
    }

    /// A URL without secrets (e.g. a local file in tests).
    pub fn public(url: impl Into<String>) -> Self {
        let u = url.into();
        Self {
            full: Secret::new(u.clone()),
            redacted: u,
            scrub: Vec::new(),
        }
    }

    pub fn expose(&self) -> &str {
        self.full.expose()
    }

    /// The same URL with its host replaced (destination pinning, see
    /// `dest_guard`). Credentials and scrub fragments are preserved.
    pub fn map_host(&self, host: &str) -> Option<Self> {
        let swap = |u: &str| -> Option<String> {
            let (s, e) = crate::dest_guard::host_range(u)?;
            Some(format!("{}{}{}", &u[..s], host, &u[e..]))
        };
        Some(Self {
            full: Secret::new(swap(self.full.expose())?),
            redacted: swap(&self.redacted)?,
            scrub: self.scrub.clone(),
        })
    }

    pub fn redacted(&self) -> &str {
        &self.redacted
    }

    /// Remove every credential fragment (and the full URL) from `line`.
    pub fn scrub(&self, line: &str) -> String {
        let mut out = line.replace(self.full.expose(), &self.redacted);
        for s in &self.scrub {
            if out.contains(s.expose()) {
                out = out.replace(s.expose(), "***");
            }
        }
        scrub_userinfo(&out)
    }
}

impl fmt::Debug for SecretUrl {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "SecretUrl({})", self.redacted)
    }
}

impl fmt::Display for SecretUrl {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.redacted)
    }
}

/// Defence in depth: replace any `scheme://user:pass@` userinfo and any
/// `password=...` query fragment in free text.
pub fn scrub_userinfo(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(idx) = rest.find("://") {
        let (head, tail) = rest.split_at(idx + 3);
        out.push_str(head);
        let end = tail
            .find(|c: char| c == '/' || c.is_whitespace() || c == '\'' || c == '"')
            .unwrap_or(tail.len());
        let authority = &tail[..end];
        if let Some(at) = authority.rfind('@') {
            out.push_str("***@");
            out.push_str(&authority[at + 1..]);
        } else {
            out.push_str(authority);
        }
        rest = &tail[end..];
    }
    out.push_str(rest);
    scrub_password_param(&out)
}

fn scrub_password_param(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut last = 0usize;
    let mut search_from = 0usize;
    while let Some(pos) = lower[search_from..].find("password=") {
        let start = search_from + pos + "password=".len();
        let end = input[start..]
            .find(|c: char| c == '&' || c.is_whitespace() || c == '\'' || c == '"')
            .map_or(input.len(), |e| start + e);
        out.push_str(&input[last..start]);
        out.push_str("***");
        last = end;
        search_from = end;
    }
    out.push_str(&input[last..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_debug_and_display_are_redacted() {
        let s = Secret::new("hunter2");
        assert_eq!(format!("{s:?}"), "Secret(***)");
        assert_eq!(format!("{s}"), "***");
        assert_eq!(s.expose(), "hunter2");
    }

    #[test]
    fn scrub_userinfo_removes_credentials() {
        let line = "[rtsp @ 0x1] method DESCRIBE failed: rtsp://admin:p%40ss@10.0.0.5:554/cam";
        let s = scrub_userinfo(line);
        assert!(!s.contains("p%40ss"), "{s}");
        assert!(s.contains("rtsp://***@10.0.0.5:554/cam"));
    }

    #[test]
    fn scrub_password_query_param() {
        let line = "rtsp://10.0.0.5:554/user=admin&password=Secr3t&channel=1&stream=1.sdp";
        let s = scrub_userinfo(line);
        assert!(!s.contains("Secr3t"), "{s}");
        assert!(s.contains("password=***&channel=1"));
    }

    #[test]
    fn secret_url_scrubs_raw_fragments() {
        let u = SecretUrl::new(
            "rtsp://u:topsecret@h/x".into(),
            "rtsp://***@h/x".into(),
            vec![Secret::new("topsecret")],
        );
        assert_eq!(u.scrub("bad auth topsecret here"), "bad auth *** here");
        assert_eq!(
            u.scrub("opening rtsp://u:topsecret@h/x"),
            "opening rtsp://***@h/x"
        );
        assert_eq!(format!("{u:?}"), "SecretUrl(rtsp://***@h/x)");
    }
}
