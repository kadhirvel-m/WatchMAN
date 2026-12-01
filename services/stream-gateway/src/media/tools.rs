//! One-shot ffmpeg/ffprobe invocations (clip remux, probe, frame grab).

use std::ffi::OsString;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

#[derive(Debug, thiserror::Error)]
pub enum ToolError {
    #[error("failed to spawn {0}: {1}")]
    Spawn(String, std::io::Error),
    #[error("{0} timed out")]
    Timeout(String),
    #[error("{0} failed: {1}")]
    Failed(String, String),
}

/// Run a tool, capture stdout (bounded) and stderr tail.
pub async fn run_tool(
    bin: &Path,
    args: &[OsString],
    timeout: Duration,
    max_stdout: usize,
) -> Result<Vec<u8>, ToolError> {
    let name = bin
        .file_name()
        .map_or_else(|| "tool".into(), |n| n.to_string_lossy().into_owned());
    let mut child = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| ToolError::Spawn(name.clone(), e))?;
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let fut = async {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let read_out = async {
            if let Some(s) = stdout.as_mut() {
                let _ = s.take(max_stdout as u64).read_to_end(&mut out).await;
            }
        };
        let read_err = async {
            if let Some(s) = stderr.as_mut() {
                let _ = s.take(64 * 1024).read_to_end(&mut err).await;
            }
        };
        tokio::join!(read_out, read_err);
        let status = child.wait().await;
        (status, out, err)
    };
    match tokio::time::timeout(timeout, fut).await {
        Err(_) => Err(ToolError::Timeout(name)),
        Ok((Ok(st), out, _)) if st.success() => Ok(out),
        Ok((st, _, err)) => {
            let tail: String = String::from_utf8_lossy(&err)
                .lines()
                .rev()
                .take(3)
                .collect::<Vec<_>>()
                .join(" | ");
            let code = st.map(|s| s.to_string()).unwrap_or_else(|e| e.to_string());
            Err(ToolError::Failed(
                name,
                format!("{code}: {}", crate::secret::scrub_userinfo(&tail)),
            ))
        }
    }
}

fn os(v: &[&str]) -> Vec<OsString> {
    v.iter().map(OsString::from).collect()
}

/// Concat-demux segments listed in `list` and remux to MP4 (faststart).
pub fn remux_args(
    list: &Path,
    out: &Path,
    trim_start: Duration,
    duration: Duration,
    hevc: bool,
) -> Vec<OsString> {
    let mut a = os(&[
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
    ]);
    if !trim_start.is_zero() {
        a.push("-ss".into());
        a.push(format!("{:.3}", trim_start.as_secs_f64()).into());
    }
    a.push("-i".into());
    a.push(list.as_os_str().to_owned());
    a.extend(os(&["-t"]));
    a.push(format!("{:.3}", duration.as_secs_f64().max(0.1)).into());
    a.extend(os(&[
        "-map",
        "0:v:0",
        "-c",
        "copy",
        "-an",
        "-movflags",
        "+faststart",
    ]));
    if hevc {
        a.extend(os(&["-tag:v", "hvc1"]));
    }
    a.extend(os(&["-f", "mp4"]));
    a.push(out.as_os_str().to_owned());
    a
}

pub fn probe_duration_args(file: &Path) -> Vec<OsString> {
    let mut a = os(&[
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=nw=1:nk=1",
    ]);
    a.push(file.as_os_str().to_owned());
    a
}

/// Grab the first video frame of `file` as JPEG on stdout.
pub fn frame_grab_args(file: &Path, qscale: u32) -> Vec<OsString> {
    let mut a = os(&["-hide_banner", "-nostdin", "-loglevel", "error", "-i"]);
    a.push(file.as_os_str().to_owned());
    a.extend(os(&[
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-c:v",
        "mjpeg",
        "-q:v",
    ]));
    a.push(qscale.to_string().into());
    a.extend(os(&["-f", "image2pipe", "pipe:1"]));
    a
}

pub async fn probe_duration(ffprobe: &Path, file: &Path) -> Option<f64> {
    let out = run_tool(
        ffprobe,
        &probe_duration_args(file),
        Duration::from_secs(15),
        4096,
    )
    .await
    .ok()?;
    String::from_utf8_lossy(&out).trim().parse().ok()
}

pub async fn grab_frame(ffmpeg: &Path, file: &Path, qscale: u32) -> Result<Vec<u8>, ToolError> {
    run_tool(
        ffmpeg,
        &frame_grab_args(file, qscale),
        Duration::from_secs(15),
        16 * 1024 * 1024,
    )
    .await
}

/// Escape a path for an ffconcat `file '...'` line.
pub fn ffconcat_quote(name: &str) -> String {
    name.replace('\'', "'\\''")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remux_args_trim_and_hevc() {
        let a: Vec<String> = remux_args(
            Path::new("/j/list.ffconcat"),
            Path::new("/j/out.mp4"),
            Duration::from_millis(1500),
            Duration::from_secs(10),
            true,
        )
        .into_iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
        let j = a.join(" ");
        assert!(j.contains("-f concat -safe 0 -ss 1.500 -i /j/list.ffconcat -t 10.000"));
        assert!(j.contains("-c copy -an -movflags +faststart -tag:v hvc1 -f mp4 /j/out.mp4"));
    }

    #[test]
    fn quote() {
        assert_eq!(ffconcat_quote("a'b.ts"), "a'\\''b.ts");
    }
}
