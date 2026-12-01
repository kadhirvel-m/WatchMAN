//! ffmpeg command construction and stderr parsing (pure functions).
//!
//! ffmpeg is used as a supervised child process (never linked), so the
//! gateway binary itself carries no (L)GPL code. Production images should
//! use an LGPL-only ffmpeg build (see README).

use crate::camera::RtspTransport;
use crate::secret::SecretUrl;
use crate::segments::MediaInfo;
use crate::state::FailureKind;
use std::ffi::OsString;
use std::path::PathBuf;
use std::time::Duration;

#[derive(Debug, Clone)]
pub enum InputSource {
    Rtsp {
        url: SecretUrl,
        transport: RtspTransport,
        timeout: Duration,
    },
    /// Local file or any ffmpeg URL (tests, replay). `realtime` reads at
    /// native frame rate; `looped` loops forever.
    File {
        url: SecretUrl,
        realtime: bool,
        looped: bool,
    },
}

impl InputSource {
    pub fn url(&self) -> &SecretUrl {
        match self {
            Self::Rtsp { url, .. } | Self::File { url, .. } => url,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RecordSpec {
    /// Directory where ffmpeg writes in-progress segments.
    pub incoming_dir: PathBuf,
    pub segment_seconds: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DecodeSpec {
    pub fps: u32,
    pub max_width: u32,
    pub jpeg_qscale: u32,
    /// V09 level 2: decode keyframes only.
    pub keyframes_only: bool,
}

#[derive(Debug, Clone)]
pub struct PipelineSpec {
    pub input: InputSource,
    pub record: Option<RecordSpec>,
    pub decode: Option<DecodeSpec>,
    pub stats_period: Duration,
}

/// Prefix of in-progress segment files.
pub const INCOMING_PREFIX: &str = "seg_";

/// Build ffmpeg arguments. Frames go to stdout; logs, progress and the
/// segment list (csv) all go to stderr, one record per line.
pub fn build_args(spec: &PipelineSpec) -> Vec<OsString> {
    let mut a: Vec<OsString> = Vec::new();
    let mut push = |s: &str| a.push(OsString::from(s));
    push("-hide_banner");
    push("-nostdin");
    push("-loglevel");
    push("level+info");
    push("-nostats");
    push("-progress");
    push("pipe:2");
    push("-stats_period");
    let period = format!("{:.1}", spec.stats_period.as_secs_f64().max(0.5));
    push(&period);

    if let Some(d) = &spec.decode
        && d.keyframes_only
    {
        push("-skip_frame");
        push("nokey");
    }
    match &spec.input {
        InputSource::Rtsp {
            transport, timeout, ..
        } => {
            push("-rtsp_transport");
            push(match transport {
                RtspTransport::Tcp => "tcp",
                RtspTransport::Udp => "udp",
            });
            push("-allowed_media_types");
            push("video");
            push("-timeout");
            let us = timeout.as_micros().to_string();
            push(&us);
            push("-fflags");
            push("+genpts+discardcorrupt");
            push("-analyzeduration");
            push("3000000");
            push("-probesize");
            push("2000000");
        }
        InputSource::File {
            realtime, looped, ..
        } => {
            if *realtime {
                push("-re");
            }
            if *looped {
                push("-stream_loop");
                push("-1");
            }
        }
    }
    push("-i");
    a.push(OsString::from(spec.input.url().expose()));

    if let Some(r) = &spec.record {
        for s in [
            "-map",
            "0:v:0",
            "-c:v",
            "copy",
            "-an",
            "-sn",
            "-dn",
            "-f",
            "segment",
            "-segment_time",
        ] {
            a.push(s.into());
        }
        a.push(r.segment_seconds.to_string().into());
        for s in [
            "-segment_format",
            "mpegts",
            "-segment_list",
            "pipe:2",
            "-segment_list_type",
            "csv",
            "-break_non_keyframes",
            "0",
        ] {
            a.push(s.into());
        }
        let mut pattern = r.incoming_dir.clone().into_os_string();
        pattern.push(format!("/{INCOMING_PREFIX}%09d.ts"));
        a.push(pattern);
    }

    if let Some(d) = &spec.decode {
        let fps = d.fps.clamp(1, 30);
        // `select` drops frames without duplicating them (unlike `fps`),
        // so a stalled input never produces fake "frozen" duplicates.
        let vf = if d.keyframes_only {
            format!("scale='min({},iw)':-2", d.max_width)
        } else {
            format!(
                "select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,{:.4})',scale='min({},iw)':-2",
                1.0 / f64::from(fps) * 0.95,
                d.max_width
            )
        };
        for s in ["-map", "0:v:0", "-an", "-vf"] {
            a.push(s.into());
        }
        a.push(vf.into());
        for s in ["-fps_mode", "passthrough", "-c:v", "mjpeg", "-q:v"] {
            a.push(s.into());
        }
        a.push(d.jpeg_qscale.to_string().into());
        for s in ["-f", "image2pipe", "pipe:1"] {
            a.push(s.into());
        }
    }
    a
}

/// One parsed stderr line.
#[derive(Debug, Clone, PartialEq)]
pub enum StderrLine {
    /// `seg_000000001.ts,0.000000,2.080000`
    SegmentDone { file: String, start: f64, end: f64 },
    /// A `-progress` key/value pair.
    Progress(String, String),
    /// Input stream description.
    InputVideo { media: MediaInfo, fps: Option<f64> },
    /// Any other log line (already scrubbed of secrets by the caller).
    Log(String),
}

#[derive(Debug, Default)]
pub struct StderrParser {
    in_input_section: bool,
}

const PROGRESS_KEYS: &[&str] = &[
    "frame",
    "fps",
    "bitrate",
    "total_size",
    "out_time_us",
    "out_time_ms",
    "out_time",
    "dup_frames",
    "drop_frames",
    "speed",
    "progress",
];

impl StderrParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn parse(&mut self, raw: &str) -> StderrLine {
        let line = raw.trim_end();
        // strip a "[level] " prefix produced by -loglevel level+…
        let body = strip_level(line);
        if let Some(seg) = parse_segment_line(body) {
            return seg;
        }
        if let Some((k, v)) = body.split_once('=')
            && (PROGRESS_KEYS.contains(&k) || k.starts_with("stream_"))
            && !k.contains(' ')
        {
            return StderrLine::Progress(k.to_owned(), v.trim().to_owned());
        }
        let trimmed = body.trim_start();
        if trimmed.starts_with("Input #") {
            self.in_input_section = true;
        } else if trimmed.starts_with("Output #") || trimmed.starts_with("Stream mapping") {
            self.in_input_section = false;
        } else if self.in_input_section
            && trimmed.starts_with("Stream #")
            && let Some((media, fps)) = parse_video_stream(trimmed)
        {
            return StderrLine::InputVideo { media, fps };
        }
        StderrLine::Log(line.to_owned())
    }
}

fn strip_level(line: &str) -> &str {
    let t = line.trim_start();
    for lvl in [
        "[info] ",
        "[warning] ",
        "[error] ",
        "[fatal] ",
        "[panic] ",
        "[verbose] ",
        "[debug] ",
    ] {
        if let Some(rest) = t.strip_prefix(lvl) {
            return rest;
        }
    }
    // "[segment @ 0x..] [info] ..." – keep as is
    line
}

fn parse_segment_line(line: &str) -> Option<StderrLine> {
    let mut parts = line.split(',');
    let file = parts.next()?;
    let start: f64 = parts.next()?.trim().parse().ok()?;
    let end: f64 = parts.next()?.trim().parse().ok()?;
    if parts.next().is_some()
        || !file.starts_with(INCOMING_PREFIX)
        || !file.ends_with(".ts")
        || file.contains('/')
        || end < start
        || start.is_nan()
    {
        return None;
    }
    Some(StderrLine::SegmentDone {
        file: file.to_owned(),
        start,
        end,
    })
}

/// Parse `Stream #0:0[0x1](und): Video: h264 (High) (...), yuv420p(progressive), 640x360 [SAR 1:1 DAR 16:9], 80 kb/s, 25 fps, 25 tbr, ...`
pub fn parse_video_stream(line: &str) -> Option<(MediaInfo, Option<f64>)> {
    let idx = line.find("Video: ")?;
    let rest = &line[idx + "Video: ".len()..];
    let codec = rest
        .split([' ', ','])
        .next()
        .filter(|c| !c.is_empty())?
        .to_owned();
    let mut width = 0;
    let mut height = 0;
    let mut fps = None;
    for part in split_top_level(rest) {
        let p = part.trim();
        if width == 0 {
            let first = p.split_whitespace().next().unwrap_or("");
            if let Some((w, h)) = first.split_once('x')
                && let (Ok(w), Ok(h)) = (w.parse::<u32>(), h.parse::<u32>())
            {
                width = w;
                height = h;
            }
        }
        if let Some(f) = p.strip_suffix(" fps") {
            // e.g. "25k fps" does not parse and is ignored
            fps = f.trim().parse::<f64>().ok();
        }
    }
    Some((
        MediaInfo {
            codec,
            width,
            height,
        },
        fps,
    ))
}

/// Split on commas that are not inside parentheses.
fn split_top_level(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    for (i, c) in s.char_indices() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            ',' if depth <= 0 => {
                out.push(&s[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(&s[start..]);
    out
}

/// Classify why ffmpeg exited from the tail of its log.
pub fn classify_failure(tail: &[String], exit_ok: bool) -> (FailureKind, String) {
    let joined = tail.join("\n");
    let l = joined.to_ascii_lowercase();
    let pick = |needle: &str| -> Option<String> {
        tail.iter()
            .rev()
            .find(|t| t.to_ascii_lowercase().contains(needle))
            .map(|t| t.trim().chars().take(200).collect())
    };
    let rules: &[(&[&str], FailureKind)] = &[
        (
            &["401 unauthorized", "403 forbidden", "authorization failed"],
            FailureKind::Auth,
        ),
        (
            &[
                "453 not enough bandwidth",
                "503 service unavailable",
                "too many connections",
                "maximum number of",
            ],
            FailureKind::Overloaded,
        ),
        (
            &["404 not found", "461 unsupported transport"],
            FailureKind::NotFound,
        ),
        (
            &[
                "connection refused",
                "connection timed out",
                "no route to host",
                "network is unreachable",
                "host is unreachable",
                "name or service not known",
                "temporary failure in name resolution",
                "operation timed out",
                "connection reset by peer",
                "broken pipe",
                "i/o error",
                "error number -110",
            ],
            FailureKind::Unreachable,
        ),
        (
            &[
                "invalid data found",
                "could not find codec parameters",
                "decoder (codec",
                "unsupported codec",
                "error while decoding",
                "conversion failed",
            ],
            FailureKind::Protocol,
        ),
        (&["no such file or directory"], FailureKind::NotFound),
    ];
    for (needles, kind) in rules {
        for n in *needles {
            if l.contains(n) {
                return (*kind, pick(n).unwrap_or_default());
            }
        }
    }
    if exit_ok {
        (FailureKind::StreamEnded, "upstream ended the stream".into())
    } else {
        let last = tail
            .iter()
            .rev()
            .find(|t| !t.trim().is_empty())
            .map(|t| t.trim().chars().take(200).collect())
            .unwrap_or_else(|| "ffmpeg exited".to_owned());
        (FailureKind::StreamEnded, last)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file_input() -> InputSource {
        InputSource::File {
            url: SecretUrl::public("/tmp/x.mp4"),
            realtime: true,
            looped: true,
        }
    }

    fn strs(v: &[OsString]) -> Vec<String> {
        v.iter().map(|s| s.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn args_record_and_decode() {
        let spec = PipelineSpec {
            input: file_input(),
            record: Some(RecordSpec {
                incoming_dir: "/data/cam/sub/incoming".into(),
                segment_seconds: 2,
            }),
            decode: Some(DecodeSpec {
                fps: 5,
                max_width: 1280,
                jpeg_qscale: 5,
                keyframes_only: false,
            }),
            stats_period: Duration::from_secs(2),
        };
        let a = strs(&build_args(&spec));
        let joined = a.join(" ");
        assert!(joined.contains("-re -stream_loop -1 -i /tmp/x.mp4"));
        assert!(joined.contains("-c:v copy -an -sn -dn -f segment -segment_time 2"));
        assert!(joined.contains("-segment_list pipe:2 -segment_list_type csv"));
        assert!(a.contains(&"/data/cam/sub/incoming/seg_%09d.ts".to_string()));
        assert!(joined.contains("-f image2pipe pipe:1"));
        assert!(joined.contains("gte(t-prev_selected_t\\,0.1900)"));
        assert!(!joined.contains("skip_frame"));
    }

    #[test]
    fn args_rtsp_keyframes_only_without_record() {
        let spec = PipelineSpec {
            input: InputSource::Rtsp {
                url: SecretUrl::public("rtsp://h/x"),
                transport: RtspTransport::Tcp,
                timeout: Duration::from_secs(10),
            },
            record: None,
            decode: Some(DecodeSpec {
                fps: 5,
                max_width: 640,
                jpeg_qscale: 5,
                keyframes_only: true,
            }),
            stats_period: Duration::from_secs(2),
        };
        let a = strs(&build_args(&spec));
        let joined = a.join(" ");
        assert!(joined.contains(
            "-skip_frame nokey -rtsp_transport tcp -allowed_media_types video -timeout 10000000"
        ));
        assert!(!joined.contains("segment"));
        let skip = a.iter().position(|s| s == "-skip_frame").unwrap();
        let i = a.iter().position(|s| s == "-i").unwrap();
        assert!(skip < i, "decoder option must precede -i");
    }

    #[test]
    fn parses_segment_line() {
        let mut p = StderrParser::new();
        assert_eq!(
            p.parse("seg_000000003.ts,6.240000,8.320000"),
            StderrLine::SegmentDone {
                file: "seg_000000003.ts".into(),
                start: 6.24,
                end: 8.32
            }
        );
        assert!(matches!(p.parse("../evil.ts,0,1"), StderrLine::Log(_)));
    }

    #[test]
    fn parses_progress() {
        let mut p = StderrParser::new();
        assert_eq!(
            p.parse("out_time_us=1560000"),
            StderrLine::Progress("out_time_us".into(), "1560000".into())
        );
        assert_eq!(
            p.parse("speed=1.53x"),
            StderrLine::Progress("speed".into(), "1.53x".into())
        );
    }

    #[test]
    fn parses_input_video_only_in_input_section() {
        let mut p = StderrParser::new();
        let line = "  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 640x360 [SAR 1:1 DAR 16:9], 80 kb/s, 25 fps, 25 tbr, 12800 tbn (default)";
        assert!(matches!(p.parse(line), StderrLine::Log(_)));
        p.parse("Input #0, rtsp, from 'rtsp://***@h/x':");
        match p.parse(line) {
            StderrLine::InputVideo { media, fps } => {
                assert_eq!(media.codec, "h264");
                assert_eq!((media.width, media.height), (640, 360));
                assert_eq!(fps, Some(25.0));
            }
            other => panic!("{other:?}"),
        }
        p.parse("Output #0, segment, to 'x':");
        assert!(matches!(p.parse(line), StderrLine::Log(_)));
    }

    #[test]
    fn parses_hevc_stream() {
        let (m, fps) = parse_video_stream(
            "Stream #0:0: Video: hevc (Main), yuvj420p(pc, bt709), 1920x1080, 12.50 fps, 12.50 tbr, 90k tbn",
        )
        .unwrap();
        assert_eq!(m.codec, "hevc");
        assert_eq!((m.width, m.height), (1920, 1080));
        assert_eq!(fps, Some(12.5));
    }

    #[test]
    fn test_V02_classifies_401_as_auth() {
        let tail = vec![
            "[rtsp @ 0x5] method DESCRIBE failed: 401 Unauthorized".to_string(),
            "rtsp://***@10.0.0.1:554/x: Server returned 401 Unauthorized (authorization failed)"
                .to_string(),
        ];
        assert_eq!(classify_failure(&tail, false).0, FailureKind::Auth);
    }

    #[test]
    fn test_V03_classifies_453_and_503_as_overloaded() {
        for l in [
            "method DESCRIBE failed: 453 Not Enough Bandwidth",
            "method SETUP failed: 503 Service Unavailable",
        ] {
            assert_eq!(
                classify_failure(&[l.to_string()], false).0,
                FailureKind::Overloaded
            );
        }
    }

    #[test]
    fn test_V01_classifies_network_errors_as_unreachable() {
        for l in [
            "rtsp://***@10.0.0.1:554/x: Connection refused",
            "rtsp://***@10.0.0.1:554/x: Connection timed out",
            "Failed to resolve hostname dvr.example: Name or service not known",
            "rtsp://***@10.0.0.1:554/x: No route to host",
        ] {
            assert_eq!(
                classify_failure(&[l.to_string()], false).0,
                FailureKind::Unreachable,
                "{l}"
            );
        }
    }

    #[test]
    fn classifies_other_cases() {
        assert_eq!(
            classify_failure(&["Server returned 404 Not Found".into()], false).0,
            FailureKind::NotFound
        );
        assert_eq!(
            classify_failure(
                &["x: Invalid data found when processing input".into()],
                false
            )
            .0,
            FailureKind::Protocol
        );
        assert_eq!(classify_failure(&[], true).0, FailureKind::StreamEnded);
    }
}
