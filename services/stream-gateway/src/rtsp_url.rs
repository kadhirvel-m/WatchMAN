//! Per-vendor RTSP URL builders. Credentials are percent-encoded and the
//! result is wrapped in [`SecretUrl`] so it can never be logged in clear.

use crate::camera::{CameraConfig, CameraConfigError, StreamQuality, Vendor};
use crate::secret::{Secret, SecretUrl};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};

/// Encode everything except RFC 3986 unreserved characters.
const STRICT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

const PLACEHOLDERS: &[&str] = &[
    "{user}",
    "{password}",
    "{host}",
    "{port}",
    "{channel}",
    "{channel0}",
    "{stream}",
    "{subtype}",
];

pub fn encode_component(s: &str) -> String {
    utf8_percent_encode(s, STRICT).to_string()
}

/// Validate a generic URL template.
pub fn validate_template(t: &str) -> Result<(), CameraConfigError> {
    let lower = t.to_ascii_lowercase();
    if !(lower.starts_with("rtsp://") || lower.starts_with("rtsps://")) {
        return Err(CameraConfigError::InvalidTemplate);
    }
    if t.len() > 512 || t.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(CameraConfigError::InvalidTemplate);
    }
    let mut rest = t;
    while let Some(start) = rest.find('{') {
        let end = rest[start..]
            .find('}')
            .ok_or(CameraConfigError::InvalidTemplate)?;
        let ph = &rest[start..start + end + 1];
        if !PLACEHOLDERS.contains(&ph) {
            return Err(CameraConfigError::InvalidTemplate);
        }
        rest = &rest[start + end + 1..];
    }
    Ok(())
}

fn host_port(cam: &CameraConfig) -> String {
    format!("{}:{}", cam.host, cam.port)
}

/// Build the RTSP URL for `quality` of `cam`.
pub fn build_rtsp_url(
    cam: &CameraConfig,
    quality: StreamQuality,
) -> Result<SecretUrl, CameraConfigError> {
    cam.validate()?;
    let user = encode_component(&cam.username);
    let pass = encode_component(cam.password.expose());
    let hp = host_port(cam);
    let n = cam.channel;
    let has_creds = !cam.username.is_empty();
    let auth = if has_creds {
        format!("{user}:{pass}@")
    } else {
        String::new()
    };
    let auth_redacted = if has_creds { "***@" } else { "" };

    let (full, redacted) = match cam.vendor {
        Vendor::Xmeye => {
            // XMEye: stream=0 main, stream=1 sub; credentials in the path.
            let stream = match quality {
                StreamQuality::Main => 0,
                StreamQuality::Sub => 1,
            };
            (
                format!(
                    "rtsp://{hp}/user={user}&password={pass}&channel={n}&stream={stream}.sdp?real_stream"
                ),
                format!(
                    "rtsp://{hp}/user=***&password=***&channel={n}&stream={stream}.sdp?real_stream"
                ),
            )
        }
        Vendor::Dahua => {
            let subtype = match quality {
                StreamQuality::Main => 0,
                StreamQuality::Sub => 1,
            };
            let path = format!("/cam/realmonitor?channel={n}&subtype={subtype}");
            (
                format!("rtsp://{auth}{hp}{path}"),
                format!("rtsp://{auth_redacted}{hp}{path}"),
            )
        }
        Vendor::Hikvision => {
            let suffix = match quality {
                StreamQuality::Main => "01",
                StreamQuality::Sub => "02",
            };
            let path = format!("/Streaming/Channels/{n}{suffix}");
            (
                format!("rtsp://{auth}{hp}{path}"),
                format!("rtsp://{auth_redacted}{hp}{path}"),
            )
        }
        Vendor::Uniview => {
            let s = match quality {
                StreamQuality::Main => 0,
                StreamQuality::Sub => 1,
            };
            let path = format!("/unicast/c{n}/s{s}/live");
            (
                format!("rtsp://{auth}{hp}{path}"),
                format!("rtsp://{auth_redacted}{hp}{path}"),
            )
        }
        Vendor::Generic => {
            let template = match quality {
                StreamQuality::Main => cam
                    .main_url_template
                    .as_deref()
                    .or(cam.sub_url_template.as_deref()),
                StreamQuality::Sub => cam.sub_url_template.as_deref(),
            }
            .ok_or(CameraConfigError::MissingTemplate)?;
            validate_template(template)?;
            let fill = |u: &str, p: &str| {
                template
                    .replace("{user}", u)
                    .replace("{password}", p)
                    .replace("{host}", &cam.host)
                    .replace("{port}", &cam.port.to_string())
                    .replace("{channel0}", &n.saturating_sub(1).to_string())
                    .replace("{channel}", &n.to_string())
                    .replace(
                        "{stream}",
                        match quality {
                            StreamQuality::Main => "0",
                            StreamQuality::Sub => "1",
                        },
                    )
                    .replace(
                        "{subtype}",
                        match quality {
                            StreamQuality::Main => "main",
                            StreamQuality::Sub => "sub",
                        },
                    )
            };
            (fill(&user, &pass), fill("***", "***"))
        }
    };

    let mut scrub = vec![cam.password.clone(), Secret::new(pass)];
    if has_creds {
        scrub.push(Secret::new(format!("{user}:")));
    }
    Ok(SecretUrl::new(full, redacted, scrub))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::test_camera;

    #[test]
    fn xmeye_url() {
        let c = test_camera(Vendor::Xmeye);
        let u = build_rtsp_url(&c, StreamQuality::Sub).unwrap();
        assert_eq!(
            u.expose(),
            "rtsp://192.168.1.10:554/user=admin&password=p%40ss%3Aw%2Frd%231&channel=3&stream=1.sdp?real_stream"
        );
        assert!(!u.redacted().contains("p%40ss"));
        let m = build_rtsp_url(&c, StreamQuality::Main).unwrap();
        assert!(m.expose().contains("stream=0.sdp"));
    }

    #[test]
    fn dahua_cpplus_url() {
        let c = test_camera(Vendor::Dahua);
        let u = build_rtsp_url(&c, StreamQuality::Sub).unwrap();
        assert_eq!(
            u.expose(),
            "rtsp://admin:p%40ss%3Aw%2Frd%231@192.168.1.10:554/cam/realmonitor?channel=3&subtype=1"
        );
        assert_eq!(
            u.redacted(),
            "rtsp://***@192.168.1.10:554/cam/realmonitor?channel=3&subtype=1"
        );
    }

    #[test]
    fn hikvision_prama_url() {
        let mut c = test_camera(Vendor::Hikvision);
        c.channel = 12;
        assert!(
            build_rtsp_url(&c, StreamQuality::Main)
                .unwrap()
                .expose()
                .ends_with("/Streaming/Channels/1201")
        );
        assert!(
            build_rtsp_url(&c, StreamQuality::Sub)
                .unwrap()
                .expose()
                .ends_with("/Streaming/Channels/1202")
        );
    }

    #[test]
    fn uniview_url() {
        let c = test_camera(Vendor::Uniview);
        assert!(
            build_rtsp_url(&c, StreamQuality::Sub)
                .unwrap()
                .expose()
                .ends_with("@192.168.1.10:554/unicast/c3/s1/live")
        );
    }

    #[test]
    fn generic_template_url() {
        let mut c = test_camera(Vendor::Generic);
        c.sub_url_template = Some(
            "rtsp://{user}:{password}@{host}:{port}/onvif/profile{stream}/ch{channel0}".into(),
        );
        let u = build_rtsp_url(&c, StreamQuality::Sub).unwrap();
        assert_eq!(
            u.expose(),
            "rtsp://admin:p%40ss%3Aw%2Frd%231@192.168.1.10:554/onvif/profile1/ch2"
        );
        assert_eq!(
            u.redacted(),
            "rtsp://***:***@192.168.1.10:554/onvif/profile1/ch2"
        );
        // main falls back to sub template when no main template configured
        let m = build_rtsp_url(&c, StreamQuality::Main).unwrap();
        assert!(m.expose().ends_with("/onvif/profile0/ch2"));
    }

    #[test]
    fn generic_template_rejects_unknown_placeholder_and_scheme() {
        assert!(validate_template("http://{host}/x").is_err());
        assert!(validate_template("rtsp://{host}/{evil}").is_err());
        assert!(validate_template("rtsp://{host}/a b").is_err());
        assert!(validate_template("rtsp://{host}:{port}/live").is_ok());
    }

    #[test]
    fn no_credentials_means_no_userinfo() {
        let mut c = test_camera(Vendor::Dahua);
        c.username.clear();
        c.password = Secret::default();
        let u = build_rtsp_url(&c, StreamQuality::Sub).unwrap();
        assert!(u.expose().starts_with("rtsp://192.168.1.10:554/"));
    }

    #[test]
    fn scrub_removes_password_from_ffmpeg_output() {
        let c = test_camera(Vendor::Dahua);
        let u = build_rtsp_url(&c, StreamQuality::Sub).unwrap();
        let line = format!("[rtsp] could not open {}: 401", u.expose());
        let s = u.scrub(&line);
        assert!(!s.contains("p%40ss"), "{s}");
        assert!(!s.contains("p@ss"), "{s}");
    }

    #[test]
    fn invalid_host_rejected_by_builder() {
        let mut c = test_camera(Vendor::Dahua);
        c.host = "10.0.0.1/../evil".into();
        assert!(build_rtsp_url(&c, StreamQuality::Sub).is_err());
    }
}
