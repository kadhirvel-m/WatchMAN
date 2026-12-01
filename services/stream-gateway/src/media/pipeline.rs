//! Runs one supervised ffmpeg child process and streams its outputs into
//! a [`PipelineSink`].

use super::ffmpeg::{
    InputSource, PipelineSpec, StderrLine, StderrParser, build_args, classify_failure,
};
use super::jpeg::JpegSplitter;
use crate::segments::MediaInfo;
use crate::state::FailureKind;
use bytes::Bytes;
use chrono::{DateTime, Utc};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

/// Receives pipeline outputs. Implementations must be cheap and
/// non-blocking (they run on the reader tasks).
pub trait PipelineSink: Send + Sync + 'static {
    fn on_frame(&self, jpeg: Bytes, received_at: DateTime<Utc>);
    fn on_segment(&self, file: PathBuf, pts_duration: Duration, received_at: DateTime<Utc>);
    fn on_media(&self, media: MediaInfo, fps: Option<f64>);
    fn on_progress(&self, out_time_us: Option<i64>, speed: Option<f64>);
}

#[derive(Debug, Clone, PartialEq)]
pub struct PipelineExit {
    pub kind: FailureKind,
    pub detail: String,
    /// True when we stopped it (shutdown, reconnect, watchdog).
    pub cancelled: bool,
}

const TAIL_LINES: usize = 40;
const SIGINT_GRACE: Duration = Duration::from_secs(5);

pub async fn run_pipeline(
    ffmpeg: &Path,
    spec: &PipelineSpec,
    sink: Arc<dyn PipelineSink>,
    cancel: CancellationToken,
) -> PipelineExit {
    let url = spec.input.url().clone();
    let incoming = spec.record.as_ref().map(|r| r.incoming_dir.clone());
    if let Some(dir) = &incoming
        && let Err(e) = prepare_incoming(dir).await
    {
        return PipelineExit {
            kind: FailureKind::Internal,
            detail: format!("cannot prepare segment dir: {e}"),
            cancelled: false,
        };
    }

    let mut cmd = Command::new(ffmpeg);
    cmd.args(build_args(spec))
        .stdin(Stdio::null())
        .stdout(if spec.decode.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return PipelineExit {
                kind: FailureKind::Internal,
                detail: format!("failed to spawn ffmpeg ({}): {e}", ffmpeg.display()),
                cancelled: false,
            };
        }
    };
    tracing::debug!(input = %url, pid = child.id(), "ffmpeg started");

    // stdout → JPEG frames
    let stdout_task = child.stdout.take().map(|mut out| {
        let sink = sink.clone();
        tokio::spawn(async move {
            let mut splitter = JpegSplitter::new();
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match out.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        for jpeg in splitter.push(&buf[..n]) {
                            sink.on_frame(jpeg, Utc::now());
                        }
                    }
                }
            }
        })
    });

    // stderr → segments, progress, media info, logs
    let stderr_task = child.stderr.take().map(|err| {
        let sink = sink.clone();
        let url = url.clone();
        let incoming = incoming.clone();
        tokio::spawn(async move {
            let mut tail: VecDeque<String> = VecDeque::with_capacity(TAIL_LINES);
            let mut parser = StderrParser::new();
            let mut reader = BufReader::new(err);
            let mut raw = Vec::with_capacity(512);
            let mut out_time: Option<i64> = None;
            let mut speed: Option<f64> = None;
            loop {
                raw.clear();
                match read_line_limited(&mut reader, &mut raw, 8192).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let line = String::from_utf8_lossy(&raw);
                match parser.parse(&line) {
                    StderrLine::SegmentDone { file, start, end } => {
                        if let Some(dir) = &incoming {
                            let dur = Duration::from_secs_f64((end - start).clamp(0.0, 3600.0));
                            sink.on_segment(dir.join(file), dur, Utc::now());
                        }
                    }
                    StderrLine::Progress(k, v) => match k.as_str() {
                        "out_time_us" => out_time = v.parse().ok(),
                        "speed" => speed = v.trim_end_matches('x').trim().parse().ok(),
                        "progress" => {
                            sink.on_progress(out_time.take(), speed.take());
                        }
                        _ => {}
                    },
                    StderrLine::InputVideo { media, fps } => sink.on_media(media, fps),
                    StderrLine::Log(l) => {
                        let clean = url.scrub(&l);
                        if clean.trim().is_empty() {
                            continue;
                        }
                        tracing::trace!(ffmpeg = %clean);
                        if tail.len() == TAIL_LINES {
                            tail.pop_front();
                        }
                        tail.push_back(clean);
                    }
                }
            }
            tail.into_iter().collect::<Vec<_>>()
        })
    });

    let (status, cancelled) = tokio::select! {
        s = child.wait() => (s.ok(), false),
        () = cancel.cancelled() => {
            graceful_stop(&mut child).await;
            (None, true)
        }
    };

    let tail = match stderr_task {
        Some(t) => tokio::time::timeout(Duration::from_secs(3), t)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_default(),
        None => Vec::new(),
    };
    if let Some(t) = stdout_task {
        // give the reader a moment to flush the last frame, then stop it
        let _ = tokio::time::timeout(Duration::from_secs(1), t).await;
    }

    if cancelled {
        return PipelineExit {
            kind: FailureKind::StreamEnded,
            detail: "stopped".into(),
            cancelled: true,
        };
    }
    let exit_ok = status.is_some_and(|s| s.success());
    let (kind, detail) = classify_failure(&tail, exit_ok);
    PipelineExit {
        kind,
        detail,
        cancelled: false,
    }
}

async fn prepare_incoming(dir: &Path) -> std::io::Result<()> {
    tokio::fs::create_dir_all(dir).await?;
    let mut rd = tokio::fs::read_dir(dir).await?;
    while let Some(e) = rd.next_entry().await? {
        if e.file_type().await?.is_file() {
            let _ = tokio::fs::remove_file(e.path()).await;
        }
    }
    Ok(())
}

/// SIGINT lets ffmpeg finalise the current segment; SIGKILL after a grace.
async fn graceful_stop(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        let pid = nix::unistd::Pid::from_raw(pid as i32);
        let _ = nix::sys::signal::kill(pid, nix::sys::signal::Signal::SIGINT);
        if tokio::time::timeout(SIGINT_GRACE, child.wait())
            .await
            .is_ok()
        {
            return;
        }
    }
    let _ = child.kill().await;
}

/// `read_until('\n')` with a cap so a misbehaving child cannot make us
/// buffer unbounded data. Also splits on '\r' (ffmpeg progress lines).
async fn read_line_limited<R: tokio::io::AsyncBufRead + Unpin>(
    r: &mut R,
    out: &mut Vec<u8>,
    max: usize,
) -> std::io::Result<usize> {
    let mut total = 0;
    loop {
        let buf = r.fill_buf().await?;
        if buf.is_empty() {
            return Ok(total);
        }
        let mut consumed = 0;
        let mut done = false;
        for &b in buf {
            consumed += 1;
            if b == b'\n' || b == b'\r' {
                done = true;
                break;
            }
            if out.len() < max {
                out.push(b);
            }
        }
        r.consume(consumed);
        total += consumed;
        if done {
            return Ok(total);
        }
    }
}

/// Helper for tests/tools: an input that reads a local file in real time.
pub fn file_input(path: &Path, looped: bool) -> InputSource {
    InputSource::File {
        url: crate::secret::SecretUrl::public(path.to_string_lossy().into_owned()),
        realtime: true,
        looped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn read_line_limited_caps_and_splits() {
        let data: &[u8] = b"abc\rdef\nxxxxxxxxxx\n";
        let mut r = BufReader::new(data);
        let mut out = Vec::new();
        read_line_limited(&mut r, &mut out, 100).await.unwrap();
        assert_eq!(out, b"abc");
        out.clear();
        read_line_limited(&mut r, &mut out, 100).await.unwrap();
        assert_eq!(out, b"def");
        out.clear();
        read_line_limited(&mut r, &mut out, 4).await.unwrap();
        assert_eq!(out, b"xxxx");
    }

    #[tokio::test]
    async fn missing_binary_is_internal_failure() {
        struct Nop;
        impl PipelineSink for Nop {
            fn on_frame(&self, _: Bytes, _: DateTime<Utc>) {}
            fn on_segment(&self, _: PathBuf, _: Duration, _: DateTime<Utc>) {}
            fn on_media(&self, _: MediaInfo, _: Option<f64>) {}
            fn on_progress(&self, _: Option<i64>, _: Option<f64>) {}
        }
        let spec = PipelineSpec {
            input: file_input(Path::new("/nonexistent.mp4"), false),
            record: None,
            decode: None,
            stats_period: Duration::from_secs(1),
        };
        let exit = run_pipeline(
            Path::new("/nonexistent/ffmpeg"),
            &spec,
            Arc::new(Nop),
            CancellationToken::new(),
        )
        .await;
        assert_eq!(exit.kind, FailureKind::Internal);
    }
}
