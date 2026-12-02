//! Outbound destination guard (SSRF) for RTSP connections.
//!
//! Camera and recorder hosts are tenant-supplied (web wizard, API, technician
//! app). Without a guard, a tenant admin could point a camera at cloud metadata
//! (`169.254.169.254`), at loopback, or at cluster-internal services (NATS,
//! Postgres, the Kubernetes API) and use the stream-gateway — which runs inside
//! the cluster — as a pivot. Security audit 2026-12, finding SA-02.
//!
//! Policy:
//! * always blocked: loopback, link-local (incl. metadata), unspecified,
//!   multicast, broadcast, `0.0.0.0/8`, IPv6 metadata `fd00:ec2::254`;
//! * blocked by default (`WM_DEST_DENY_CIDRS`): k3s pod/service CIDRs and the
//!   office server/staff/management VLANs and the WireGuard tunnel /32s;
//! * `WM_DEST_ALLOW_CIDRS` (default the WireGuard site range `10.200.0.0/16`)
//!   overrides the configurable deny list, never the always-blocked set.
//!
//! Every address a hostname resolves to must pass (a mixed answer is refused),
//! and plain `rtsp://` URLs are pinned to the checked address so a DNS
//! rebinding between the check and ffmpeg's own lookup cannot bypass it.

use crate::media::ffmpeg::InputSource;
use std::net::{IpAddr, Ipv6Addr};
use std::time::Duration;

/// Default configurable deny list (see `infra/office/README.md` §1).
pub const DEFAULT_DENY: &str =
    "10.42.0.0/16,10.43.0.0/16,10.10.10.0/24,10.10.30.0/24,10.10.99.0/24,10.199.0.0/16";
/// Default allow list: per-site WireGuard routed ranges.
pub const DEFAULT_ALLOW: &str = "10.200.0.0/16";

const DNS_TIMEOUT: Duration = Duration::from_secs(5);

/// An IPv4 or IPv6 network.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cidr {
    net: u128,
    mask: u128,
    v4: bool,
}

impl Cidr {
    pub fn parse(s: &str) -> Option<Self> {
        let (addr, bits) = s.trim().split_once('/')?;
        let bits: u32 = bits.parse().ok()?;
        match addr.parse::<IpAddr>().ok()? {
            IpAddr::V4(a) if bits <= 32 => {
                let mask = if bits == 0 {
                    0
                } else {
                    (u32::MAX << (32 - bits)) as u128
                };
                Some(Self {
                    net: u32::from(a) as u128 & mask,
                    mask,
                    v4: true,
                })
            }
            IpAddr::V6(a) if bits <= 128 => {
                let mask = if bits == 0 {
                    0
                } else {
                    u128::MAX << (128 - bits)
                };
                Some(Self {
                    net: u128::from(a) & mask,
                    mask,
                    v4: false,
                })
            }
            _ => None,
        }
    }

    pub fn contains(&self, ip: IpAddr) -> bool {
        match (normalize(ip), self.v4) {
            (IpAddr::V4(a), true) => (u32::from(a) as u128 & self.mask) == self.net,
            (IpAddr::V6(a), false) => (u128::from(a) & self.mask) == self.net,
            _ => false,
        }
    }
}

/// Parse a comma-separated CIDR list; `None` names the first invalid entry.
pub fn parse_list(s: &str) -> Result<Vec<Cidr>, String> {
    s.split(',')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| Cidr::parse(p).ok_or_else(|| p.to_owned()))
        .collect()
}

/// IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is treated as the IPv4 address.
fn normalize(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(v6)),
        v4 => v4,
    }
}

fn always_blocked(ip: IpAddr) -> Option<&'static str> {
    match normalize(ip) {
        IpAddr::V4(a) => {
            if a.is_loopback() {
                Some("loopback")
            } else if a.is_link_local() {
                Some("link-local / cloud metadata")
            } else if a.is_unspecified() || a.octets()[0] == 0 {
                Some("unspecified")
            } else if a.is_multicast() || a.is_broadcast() {
                Some("multicast/broadcast")
            } else {
                None
            }
        }
        IpAddr::V6(a) => {
            let seg0 = a.segments()[0];
            if a.is_loopback() {
                Some("loopback")
            } else if a.is_unspecified() {
                Some("unspecified")
            } else if a.is_multicast() {
                Some("multicast")
            } else if (seg0 & 0xffc0) == 0xfe80 {
                Some("link-local")
            } else if a == Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254) {
                Some("cloud metadata")
            } else {
                None
            }
        }
    }
}

/// Destination policy for outbound camera connections.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DestPolicy {
    pub deny: Vec<Cidr>,
    pub allow: Vec<Cidr>,
}

impl Default for DestPolicy {
    fn default() -> Self {
        Self {
            deny: parse_list(DEFAULT_DENY).expect("default deny list"),
            allow: parse_list(DEFAULT_ALLOW).expect("default allow list"),
        }
    }
}

impl DestPolicy {
    /// `Err` explains why `ip` may not be dialled.
    pub fn check_ip(&self, ip: IpAddr) -> Result<(), String> {
        if let Some(why) = always_blocked(ip) {
            return Err(format!("destination {ip} is not allowed ({why})"));
        }
        if self.allow.iter().any(|c| c.contains(ip)) {
            return Ok(());
        }
        if self.deny.iter().any(|c| c.contains(ip)) {
            return Err(format!(
                "destination {ip} is in a blocked internal range (WM_DEST_DENY_CIDRS)"
            ));
        }
        Ok(())
    }

    /// Resolve `host` and check every address. Returns the address to dial.
    pub async fn resolve(&self, host: &str, port: u16) -> Result<IpAddr, String> {
        let bare = host.trim_start_matches('[').trim_end_matches(']');
        if let Ok(ip) = bare.parse::<IpAddr>() {
            self.check_ip(ip)?;
            return Ok(ip);
        }
        let addrs: Vec<IpAddr> =
            match tokio::time::timeout(DNS_TIMEOUT, tokio::net::lookup_host((bare, port))).await {
                Ok(Ok(it)) => it.map(|sa| sa.ip()).collect(),
                Ok(Err(e)) => return Err(format!("cannot resolve camera host: {e}")),
                Err(_) => return Err("camera host DNS lookup timed out".into()),
            };
        if addrs.is_empty() {
            return Err("camera host resolved to no addresses".into());
        }
        for ip in &addrs {
            self.check_ip(*ip)?;
        }
        Ok(addrs[0])
    }

    /// Check (and for plain `rtsp://`, pin) the destination of an ffmpeg input.
    /// Local file inputs (tests, replay) pass through unchanged.
    pub async fn guard_input(&self, input: InputSource) -> Result<InputSource, String> {
        let InputSource::Rtsp {
            url,
            transport,
            timeout,
        } = input
        else {
            return Ok(input);
        };
        let full = url.expose();
        let (start, end) = host_range(full).ok_or("camera URL has no host")?;
        let host = &full[start..end];
        let tls = full
            .get(..8)
            .is_some_and(|p| p.eq_ignore_ascii_case("rtsps://"));
        let port = full[end..]
            .strip_prefix(':')
            .and_then(|r| r.split(['/', '?']).next())
            .and_then(|p| p.parse::<u16>().ok())
            .unwrap_or(if tls { 322 } else { 554 });
        let ip = self.resolve(host, port).await?;
        if tls {
            // Keep the name for certificate verification; the check above still applies.
            return Ok(InputSource::Rtsp {
                url,
                transport,
                timeout,
            });
        }
        let pinned = match ip {
            IpAddr::V4(a) => a.to_string(),
            IpAddr::V6(a) => format!("[{a}]"),
        };
        let url = url.map_host(&pinned).ok_or("camera URL has no host")?;
        Ok(InputSource::Rtsp {
            url,
            transport,
            timeout,
        })
    }
}

/// Byte range of the host inside `scheme://[userinfo@]host[:port][/path]`.
pub fn host_range(url: &str) -> Option<(usize, usize)> {
    let auth_start = url.find("://")? + 3;
    let rest = &url[auth_start..];
    let auth_len = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..auth_len];
    let host_off = authority.rfind('@').map(|i| i + 1).unwrap_or(0);
    let hostport = &authority[host_off..];
    let host_len = if hostport.starts_with('[') {
        hostport.find(']')? + 1
    } else {
        hostport.rfind(':').unwrap_or(hostport.len())
    };
    if host_len == 0 {
        return None;
    }
    let start = auth_start + host_off;
    Some((start, start + host_len))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::RtspTransport;
    use crate::secret::{Secret, SecretUrl};

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn test_SA02_blocks_metadata_loopback_and_cluster_ranges() {
        let p = DestPolicy::default();
        for bad in [
            "169.254.169.254",
            "127.0.0.1",
            "0.0.0.0",
            "10.42.3.4",
            "10.43.0.10",
            "10.10.10.12",
            "10.10.99.20",
            "224.0.0.1",
            "255.255.255.255",
            "::1",
            "fe80::1",
            "::ffff:169.254.169.254",
            "fd00:ec2::254",
        ] {
            assert!(p.check_ip(ip(bad)).is_err(), "{bad} must be blocked");
        }
        for good in [
            "10.200.1.5",
            "192.168.1.108",
            "10.10.20.50",
            "172.20.0.5",
            "49.207.1.1",
        ] {
            assert!(p.check_ip(ip(good)).is_ok(), "{good} must be allowed");
        }
    }

    #[test]
    fn test_SA02_allow_list_overrides_deny_but_not_builtin() {
        let p = DestPolicy {
            deny: parse_list("10.0.0.0/8").unwrap(),
            allow: parse_list("10.200.0.0/16,169.254.0.0/16").unwrap(),
        };
        assert!(p.check_ip(ip("10.1.2.3")).is_err());
        assert!(p.check_ip(ip("10.200.9.9")).is_ok());
        assert!(p.check_ip(ip("169.254.169.254")).is_err());
    }

    #[test]
    fn cidr_parsing() {
        assert!(Cidr::parse("10.0.0.0/33").is_none());
        assert!(Cidr::parse("nope/8").is_none());
        assert!(Cidr::parse("fd00::/8").unwrap().contains(ip("fd12::1")));
        assert!(Cidr::parse("0.0.0.0/0").unwrap().contains(ip("8.8.8.8")));
        assert_eq!(parse_list("10.0.0.0/8, bad").unwrap_err(), "bad");
    }

    #[test]
    fn host_range_handles_userinfo_ports_and_ipv6() {
        let cases = [
            ("rtsp://u:p%40x@cam.example:554/a", "cam.example"),
            ("rtsp://10.0.0.1/a", "10.0.0.1"),
            ("rtsp://[fe80::1]:8554/x", "[fe80::1]"),
            ("rtsp://h", "h"),
            (
                "rtsp://10.1.1.1:554/user=a&password=b@c&channel=1",
                "10.1.1.1",
            ),
        ];
        for (u, want) in cases {
            let (s, e) = host_range(u).unwrap();
            assert_eq!(&u[s..e], want, "{u}");
        }
        assert!(host_range("rtsp:///x").is_none());
    }

    fn rtsp(url: &str) -> InputSource {
        InputSource::Rtsp {
            url: SecretUrl::new(
                url.into(),
                url.replace("pw", "***"),
                vec![Secret::new("pw")],
            ),
            transport: RtspTransport::default(),
            timeout: Duration::from_secs(1),
        }
    }

    #[tokio::test]
    async fn test_SA02_guard_input_rejects_and_pins() {
        let p = DestPolicy::default();
        for bad in [
            "rtsp://admin:pw@169.254.169.254:80/latest/meta-data",
            "rtsp://localhost:4222/",
            "rtsp://admin:pw@10.43.0.1:443/",
            "rtsps://[::1]/x",
        ] {
            assert!(p.guard_input(rtsp(bad)).await.is_err(), "{bad}");
        }
        let InputSource::Rtsp { url, .. } = p
            .guard_input(rtsp("rtsp://admin:pw@10.200.0.7:554/cam"))
            .await
            .unwrap()
        else {
            panic!("rtsp expected")
        };
        assert_eq!(url.expose(), "rtsp://admin:pw@10.200.0.7:554/cam");
        assert_eq!(url.redacted(), "rtsp://admin:***@10.200.0.7:554/cam");
    }
}
