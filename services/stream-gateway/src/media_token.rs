//! Signed, short-lived media tokens for browser/mobile video URLs.
//!
//! A token authorises exactly one live or playback session of one camera of
//! one tenant until `exp`. It is carried in the URL *path*
//! (`/v1/media/{camera_id}/{token}/...`) so relative HLS segment URIs inherit
//! it. Format: `base64url(json claims) "." base64url(HMAC-SHA256(key, part1))`.
//! The token alone is not enough: the session must also still exist on the
//! owning shard (sessions are revocable and idle-reaped).

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

/// Derive the media token key from the shared internal token when
/// `WM_MEDIA_TOKEN_SECRET` is not set (every shard derives the same key).
pub fn derive_key(internal_token: &str) -> String {
    let mut mac =
        HmacSha256::new_from_slice(internal_token.as_bytes()).expect("hmac accepts any key");
    mac.update(b"wm-media-token-v1");
    hex::encode(mac.finalize().into_bytes())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TokenKind {
    Live,
    Playback,
}

/// Token claims (short keys keep URLs small).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Claims {
    /// Format version.
    pub v: u8,
    pub k: TokenKind,
    /// Session (live) or playback id.
    pub sid: Uuid,
    /// Tenant.
    pub t: Uuid,
    /// Camera.
    pub c: Uuid,
    /// Expiry, unix seconds.
    pub exp: i64,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TokenError {
    #[error("malformed token")]
    Malformed,
    #[error("bad signature")]
    BadSignature,
    #[error("token expired")]
    Expired,
    #[error("token does not match the requested resource")]
    Mismatch,
    /// Valid token, but its session was closed / reaped / expired.
    #[error("session closed")]
    Revoked,
}

pub fn mint(key: &str, claims: &Claims) -> String {
    let body = B64.encode(serde_json::to_vec(claims).unwrap_or_default());
    let mut mac = HmacSha256::new_from_slice(key.as_bytes()).expect("hmac accepts any key");
    mac.update(body.as_bytes());
    let sig = B64.encode(mac.finalize().into_bytes());
    format!("{body}.{sig}")
}

/// Verify signature and expiry (constant-time MAC comparison).
pub fn verify(key: &str, token: &str, now_unix: i64) -> Result<Claims, TokenError> {
    if token.len() > 1024 {
        return Err(TokenError::Malformed);
    }
    let (body, sig) = token.split_once('.').ok_or(TokenError::Malformed)?;
    let sig = B64.decode(sig).map_err(|_| TokenError::Malformed)?;
    let mut mac = HmacSha256::new_from_slice(key.as_bytes()).expect("hmac accepts any key");
    mac.update(body.as_bytes());
    mac.verify_slice(&sig)
        .map_err(|_| TokenError::BadSignature)?;
    let raw = B64.decode(body).map_err(|_| TokenError::Malformed)?;
    let claims: Claims = serde_json::from_slice(&raw).map_err(|_| TokenError::Malformed)?;
    if claims.v != 1 {
        return Err(TokenError::Malformed);
    }
    if claims.exp <= now_unix {
        return Err(TokenError::Expired);
    }
    Ok(claims)
}

/// Verify and check that the token is for `camera` and of `kind`.
pub fn verify_for(
    key: &str,
    token: &str,
    camera: Uuid,
    kind: TokenKind,
    now_unix: i64,
) -> Result<Claims, TokenError> {
    let c = verify(key, token, now_unix)?;
    if c.c != camera || c.k != kind {
        return Err(TokenError::Mismatch);
    }
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn claims(exp: i64) -> Claims {
        Claims {
            v: 1,
            k: TokenKind::Live,
            sid: Uuid::new_v4(),
            t: Uuid::new_v4(),
            c: Uuid::new_v4(),
            exp,
        }
    }

    #[test]
    fn roundtrip_and_url_safe() {
        let key = derive_key("0123456789abcdef0123456789abcdef");
        let c = claims(2_000_000_000);
        let tok = mint(&key, &c);
        assert!(
            tok.chars()
                .all(|ch| ch.is_ascii_alphanumeric() || "-_.".contains(ch))
        );
        assert_eq!(verify(&key, &tok, 1_900_000_000).unwrap(), c);
        assert_eq!(
            verify_for(&key, &tok, c.c, TokenKind::Live, 1_900_000_000).unwrap(),
            c
        );
    }

    #[test]
    fn rejects_tamper_expiry_wrong_key_and_scope() {
        let key = derive_key("k".repeat(32).as_str());
        let c = claims(1000);
        let tok = mint(&key, &c);
        assert_eq!(verify(&key, &tok, 1000), Err(TokenError::Expired));
        assert_eq!(verify("other-key", &tok, 10), Err(TokenError::BadSignature));
        // swap the claims for another camera, keep the signature
        let mut forged = c.clone();
        forged.c = Uuid::new_v4();
        let body = B64.encode(serde_json::to_vec(&forged).unwrap());
        let sig = tok.split_once('.').unwrap().1;
        assert_eq!(
            verify(&key, &format!("{body}.{sig}"), 10),
            Err(TokenError::BadSignature)
        );
        assert_eq!(
            verify_for(&key, &tok, Uuid::new_v4(), TokenKind::Live, 10),
            Err(TokenError::Mismatch)
        );
        assert_eq!(
            verify_for(&key, &tok, c.c, TokenKind::Playback, 10),
            Err(TokenError::Mismatch)
        );
        assert_eq!(verify(&key, "nodot", 10), Err(TokenError::Malformed));
        assert_eq!(verify(&key, "a.b", 10), Err(TokenError::Malformed));
    }

    #[test]
    fn derived_key_is_stable_and_not_the_token() {
        let t = "0123456789abcdef0123456789abcdef";
        assert_eq!(derive_key(t), derive_key(t));
        assert_ne!(derive_key(t), t);
        assert_eq!(derive_key(t).len(), 64);
    }
}
