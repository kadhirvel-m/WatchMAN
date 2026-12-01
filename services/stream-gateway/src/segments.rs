//! Rolling segment ring buffer + index (V07, V10, V11).
//!
//! Segments are stream-copied MPEG-TS files written by ffmpeg. When a
//! segment completes the gateway stamps it with *its own* receive time
//! (V07: DVR clocks are not trusted) and renames it to
//! `<start_ms>_<end_ms>_<seq>_<codec>_<w>x<h>.ts`, so the index can be
//! rebuilt from the directory after a restart.

use crate::camera::StreamQuality;
use chrono::{DateTime, TimeZone, Utc};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, PartialEq)]
pub struct MediaInfo {
    pub codec: String,
    pub width: u32,
    pub height: u32,
}

impl MediaInfo {
    pub fn unknown() -> Self {
        Self {
            codec: "unknown".into(),
            width: 0,
            height: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SegmentMeta {
    pub seq: u64,
    pub path: PathBuf,
    /// Gateway receive time of the first frame (approx.).
    pub start: DateTime<Utc>,
    /// Gateway receive time when the segment was closed.
    pub end: DateTime<Utc>,
    pub bytes: u64,
    pub media: MediaInfo,
}

impl SegmentMeta {
    pub fn duration(&self) -> Duration {
        (self.end - self.start).to_std().unwrap_or_default()
    }

    pub fn file_name(&self) -> String {
        segment_file_name(self.start, self.end, self.seq, &self.media)
    }
}

pub fn segment_file_name(
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    seq: u64,
    media: &MediaInfo,
) -> String {
    let codec: String = media
        .codec
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(16)
        .collect();
    format!(
        "{}_{}_{}_{}_{}x{}.ts",
        start.timestamp_millis(),
        end.timestamp_millis(),
        seq,
        if codec.is_empty() { "unknown" } else { &codec },
        media.width,
        media.height
    )
}

/// Parse a file name produced by [`segment_file_name`].
pub fn parse_segment_file_name(
    name: &str,
) -> Option<(DateTime<Utc>, DateTime<Utc>, u64, MediaInfo)> {
    let stem = name.strip_suffix(".ts")?;
    let mut parts = stem.split('_');
    let start_ms: i64 = parts.next()?.parse().ok()?;
    let end_ms: i64 = parts.next()?.parse().ok()?;
    let seq: u64 = parts.next()?.parse().ok()?;
    let codec = parts.next()?.to_owned();
    let (w, h) = parts.next()?.split_once('x')?;
    if parts.next().is_some() || end_ms < start_ms {
        return None;
    }
    Some((
        Utc.timestamp_millis_opt(start_ms).single()?,
        Utc.timestamp_millis_opt(end_ms).single()?,
        seq,
        MediaInfo {
            codec,
            width: w.parse().ok()?,
            height: h.parse().ok()?,
        },
    ))
}

/// Compute gateway-time bounds of a just-completed segment.
///
/// `received_at` is when ffmpeg reported the segment closed and
/// `pts_duration` the media duration. Small overlaps with the previous
/// segment (scheduling jitter) are clamped so the index stays monotonic;
/// real gaps (reconnects) are preserved.
pub fn stamp_segment(
    prev_end: Option<DateTime<Utc>>,
    received_at: DateTime<Utc>,
    pts_duration: Duration,
) -> (DateTime<Utc>, DateTime<Utc>) {
    let dur = chrono::Duration::from_std(pts_duration.min(Duration::from_secs(600)))
        .unwrap_or_else(|_| chrono::Duration::zero());
    let mut start = received_at - dur;
    let end = received_at;
    if let Some(prev) = prev_end {
        let overlap = prev - start;
        if overlap > chrono::Duration::zero() {
            start = if prev < end { prev } else { end };
        } else if (start - prev) < chrono::Duration::milliseconds(250) {
            // tiny gap from jitter: close it
            start = prev;
        }
    }
    (start, end)
}

/// Result of selecting segments for a clip window.
#[derive(Debug, Clone, PartialEq)]
pub struct Selection {
    pub segments: Vec<SegmentMeta>,
    /// Wall-clock time of the window actually covered by `segments`.
    pub covered: Duration,
    pub requested: Duration,
    /// Seconds to skip at the start of the concatenated timeline.
    pub trim_start: Duration,
    /// Output duration in the concatenated timeline.
    pub output_duration: Duration,
    /// Uncovered intervals (gaps) inside the window.
    pub gaps: Vec<(DateTime<Utc>, DateTime<Utc>)>,
    /// True if the window spans a codec/resolution change (V08) and only
    /// the largest homogeneous run was kept.
    pub media_changed: bool,
}

impl Selection {
    pub fn coverage_ratio(&self) -> f64 {
        if self.requested.is_zero() {
            return 0.0;
        }
        self.covered.as_secs_f64() / self.requested.as_secs_f64()
    }
}

#[derive(Debug)]
pub struct SegmentIndex {
    quality: StreamQuality,
    quota_bytes: u64,
    total_bytes: u64,
    segs: VecDeque<SegmentMeta>,
    next_seq: u64,
}

impl SegmentIndex {
    pub fn new(quality: StreamQuality, quota_bytes: u64) -> Self {
        Self {
            quality,
            quota_bytes: quota_bytes.max(1),
            total_bytes: 0,
            segs: VecDeque::new(),
            next_seq: 0,
        }
    }

    pub fn quality(&self) -> StreamQuality {
        self.quality
    }
    pub fn quota_bytes(&self) -> u64 {
        self.quota_bytes
    }
    pub fn set_quota_bytes(&mut self, q: u64) -> Vec<SegmentMeta> {
        self.quota_bytes = q.max(1);
        self.enforce_quota()
    }
    pub fn total_bytes(&self) -> u64 {
        self.total_bytes
    }
    pub fn len(&self) -> usize {
        self.segs.len()
    }
    pub fn is_empty(&self) -> bool {
        self.segs.is_empty()
    }
    pub fn usage_ratio(&self) -> f64 {
        self.total_bytes as f64 / self.quota_bytes as f64
    }
    pub fn oldest(&self) -> Option<&SegmentMeta> {
        self.segs.front()
    }
    pub fn newest(&self) -> Option<&SegmentMeta> {
        self.segs.back()
    }
    pub fn next_seq(&mut self) -> u64 {
        let s = self.next_seq;
        self.next_seq += 1;
        s
    }
    pub fn iter(&self) -> impl Iterator<Item = &SegmentMeta> {
        self.segs.iter()
    }

    /// Insert a completed segment; returns segments evicted to respect
    /// the hard quota (oldest first). The caller deletes their files.
    pub fn push(&mut self, seg: SegmentMeta) -> Vec<SegmentMeta> {
        self.next_seq = self.next_seq.max(seg.seq + 1);
        self.total_bytes = self.total_bytes.saturating_add(seg.bytes);
        // keep ordered by start time (normally appended at the back)
        let pos = self
            .segs
            .iter()
            .rposition(|s| s.start <= seg.start)
            .map_or(0, |p| p + 1);
        self.segs.insert(pos, seg);
        self.enforce_quota()
    }

    fn enforce_quota(&mut self) -> Vec<SegmentMeta> {
        let mut evicted = Vec::new();
        // Never evict the newest segment: it is needed for snapshots and the
        // quota is sized for many segments anyway.
        while self.total_bytes > self.quota_bytes && self.segs.len() > 1 {
            if let Some(old) = self.segs.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
                evicted.push(old);
            }
        }
        evicted
    }

    /// Evict the oldest segments until at least `bytes` have been freed
    /// (used for global disk-pressure emergency eviction).
    pub fn evict_bytes(&mut self, bytes: u64) -> Vec<SegmentMeta> {
        let mut freed = 0u64;
        let mut evicted = Vec::new();
        while freed < bytes && self.segs.len() > 1 {
            if let Some(old) = self.segs.pop_front() {
                freed += old.bytes;
                self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
                evicted.push(old);
            }
        }
        evicted
    }

    /// Select segments covering `[from, to)` (V10, V08).
    pub fn select(&self, from: DateTime<Utc>, to: DateTime<Utc>) -> Selection {
        let requested = (to - from).to_std().unwrap_or_default();
        let overlapping: Vec<&SegmentMeta> = self
            .segs
            .iter()
            .filter(|s| s.end > from && s.start < to)
            .collect();

        // Split into homogeneous runs (same codec + resolution).
        let mut runs: Vec<Vec<&SegmentMeta>> = Vec::new();
        for s in overlapping {
            match runs.last_mut() {
                Some(run) if run.last().is_some_and(|l| l.media == s.media) => run.push(s),
                _ => runs.push(vec![s]),
            }
        }
        let media_changed = runs.len() > 1;
        let overlap_of = |s: &SegmentMeta| -> Duration {
            let a = s.start.max(from);
            let b = s.end.min(to);
            (b - a).to_std().unwrap_or_default()
        };
        let best = runs
            .into_iter()
            .max_by_key(|run| run.iter().map(|s| overlap_of(s)).sum::<Duration>())
            .unwrap_or_default();

        let segments: Vec<SegmentMeta> = best.iter().map(|s| (*s).clone()).collect();
        let covered: Duration = segments.iter().map(overlap_of).sum();

        let (trim_start, output_duration) = match (segments.first(), segments.last()) {
            (Some(first), Some(last)) => {
                let trim = (from - first.start).to_std().unwrap_or_default();
                let total: Duration = segments.iter().map(SegmentMeta::duration).sum();
                let tail = (last.end - to).to_std().unwrap_or_default();
                (trim, total.saturating_sub(trim).saturating_sub(tail))
            }
            _ => (Duration::ZERO, Duration::ZERO),
        };

        // Gaps inside the requested window not covered by the chosen run.
        let mut gaps = Vec::new();
        let mut cursor = from;
        for s in &segments {
            let s_start = s.start.max(from);
            if s_start - cursor > chrono::Duration::milliseconds(500) {
                gaps.push((cursor, s_start));
            }
            cursor = cursor.max(s.end.min(to));
        }
        if to - cursor > chrono::Duration::milliseconds(500) {
            gaps.push((cursor, to));
        }

        Selection {
            segments,
            covered,
            requested,
            trim_start,
            output_duration,
            gaps,
            media_changed,
        }
    }

    /// Rebuild the index from segment files in `dir` (after restart).
    /// Files that do not parse are removed (incomplete writes).
    pub fn rebuild_from_dir(&mut self, dir: &Path) -> std::io::Result<Vec<SegmentMeta>> {
        let mut found = Vec::new();
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            if !entry.file_type()?.is_file() {
                continue;
            }
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            match parse_segment_file_name(name) {
                Some((start, end, seq, media)) => {
                    let bytes = entry.metadata()?.len();
                    found.push(SegmentMeta {
                        seq,
                        path: entry.path(),
                        start,
                        end,
                        bytes,
                        media,
                    });
                }
                None => {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
        found.sort_by_key(|s| (s.start, s.seq));
        let mut evicted = Vec::new();
        for s in found {
            evicted.extend(self.push(s));
        }
        Ok(evicted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(ms: i64) -> DateTime<Utc> {
        Utc.timestamp_millis_opt(1_700_000_000_000 + ms).unwrap()
    }

    fn h264() -> MediaInfo {
        MediaInfo {
            codec: "h264".into(),
            width: 704,
            height: 576,
        }
    }

    fn seg(seq: u64, start_ms: i64, end_ms: i64, bytes: u64) -> SegmentMeta {
        SegmentMeta {
            seq,
            path: PathBuf::from(format!("/tmp/{seq}.ts")),
            start: t(start_ms),
            end: t(end_ms),
            bytes,
            media: h264(),
        }
    }

    #[test]
    fn test_V11_ring_buffer_quota_evicts_oldest_first() {
        let mut idx = SegmentIndex::new(StreamQuality::Sub, 1000);
        for i in 0..5 {
            let ev = idx.push(seg(i, i as i64 * 2000, (i as i64 + 1) * 2000, 300));
            if i < 3 {
                assert!(ev.is_empty());
            } else {
                assert_eq!(ev.len(), 1);
                assert_eq!(ev[0].seq, i - 3);
            }
        }
        assert_eq!(idx.total_bytes(), 900);
        assert!(idx.total_bytes() <= idx.quota_bytes());
        assert_eq!(idx.oldest().unwrap().seq, 2);
    }

    #[test]
    fn test_V11_quota_shrink_evicts_and_keeps_newest() {
        let mut idx = SegmentIndex::new(StreamQuality::Sub, 10_000);
        for i in 0..4 {
            idx.push(seg(i, i as i64 * 2000, (i as i64 + 1) * 2000, 1000));
        }
        let ev = idx.set_quota_bytes(1);
        assert_eq!(ev.len(), 3);
        assert_eq!(idx.len(), 1);
        assert_eq!(idx.newest().unwrap().seq, 3);
    }

    #[test]
    fn test_V11_emergency_evict_bytes() {
        let mut idx = SegmentIndex::new(StreamQuality::Sub, 10_000);
        for i in 0..5 {
            idx.push(seg(i, i as i64 * 2000, (i as i64 + 1) * 2000, 1000));
        }
        let ev = idx.evict_bytes(1500);
        assert_eq!(ev.iter().map(|s| s.seq).collect::<Vec<_>>(), vec![0, 1]);
        assert_eq!(idx.total_bytes(), 3000);
    }

    #[test]
    fn test_V07_stamp_uses_gateway_time_and_clamps_overlap() {
        let (s, e) = stamp_segment(None, t(10_000), Duration::from_millis(2000));
        assert_eq!((s, e), (t(8_000), t(10_000)));
        // overlap with previous (jitter) is clamped to previous end
        let (s2, e2) = stamp_segment(Some(t(10_000)), t(11_900), Duration::from_millis(2000));
        assert_eq!((s2, e2), (t(10_000), t(11_900)));
        // tiny gap is closed
        let (s3, _) = stamp_segment(Some(t(10_000)), t(12_100), Duration::from_millis(2000));
        assert_eq!(s3, t(10_000));
        // real gap (reconnect) preserved
        let (s4, _) = stamp_segment(Some(t(10_000)), t(30_000), Duration::from_millis(2000));
        assert_eq!(s4, t(28_000));
    }

    #[test]
    fn test_V07_dvr_pts_jump_does_not_affect_index() {
        // A DVR that resets its clock produces absurd PTS durations; we cap it.
        let (s, e) = stamp_segment(None, t(10_000), Duration::from_secs(86_400));
        assert_eq!(e, t(10_000));
        assert_eq!((e - s).num_seconds(), 600);
    }

    #[test]
    fn file_name_roundtrip() {
        let s = seg(42, 0, 2000, 10);
        let name = s.file_name();
        let (a, b, seq, m) = parse_segment_file_name(&name).unwrap();
        assert_eq!((a, b, seq, m), (s.start, s.end, 42, h264()));
        assert!(parse_segment_file_name("seg_000001.ts").is_none());
        assert!(parse_segment_file_name("1_0_1_h264_1x1.ts").is_none());
    }

    #[test]
    fn test_V10_clip_range_selection_full_coverage() {
        let mut idx = SegmentIndex::new(StreamQuality::Sub, u64::MAX);
        for i in 0..10 {
            idx.push(seg(i, i as i64 * 2000, (i as i64 + 1) * 2000, 1));
        }
        let sel = idx.select(t(3_000), t(9_000));
        assert_eq!(
            sel.segments.iter().map(|s| s.seq).collect::<Vec<_>>(),
            vec![1, 2, 3, 4]
        );
        assert_eq!(sel.covered, Duration::from_secs(6));
        assert_eq!(sel.trim_start, Duration::from_secs(1));
        assert_eq!(sel.output_duration, Duration::from_secs(6));
        assert!(sel.gaps.is_empty());
        assert!((sel.coverage_ratio() - 1.0).abs() < 1e-9);
    }

    #[test]
    fn test_V10_partial_when_window_extends_past_buffer() {
        let mut idx = SegmentIndex::new(StreamQuality::Sub, u64::MAX);
        for i in 0..3 {
            idx.push(seg(i, i as i64 * 2000, (i as i64 + 1) * 2000, 1));
        }
        let sel = idx.select(t(4_000), t(10_000));
        assert_eq!(sel.segments.len(), 1);
        assert_eq!(sel.covered, Duration::from_secs(2));
        assert_eq!(sel.gaps, vec![(t(6_000), t(10_000))]);
        assert!(sel.coverage_ratio() < 0.5);
    }

    #[test]
    fn test_V10_failed_when_window_not_in_buffer() {
        let mut idx = SegmentIndex::new(StreamQuality::Sub, u64::MAX);
        idx.push(seg(0, 0, 2000, 1));
        let sel = idx.select(t(100_000), t(110_000));
        assert!(sel.segments.is_empty());
        assert_eq!(sel.covered, Duration::ZERO);
        assert_eq!(sel.gaps.len(), 1);
    }

    #[test]
    fn selection_reports_internal_gap() {
        let mut idx = SegmentIndex::new(StreamQuality::Sub, u64::MAX);
        idx.push(seg(0, 0, 2000, 1));
        idx.push(seg(1, 6000, 8000, 1));
        let sel = idx.select(t(0), t(8000));
        assert_eq!(sel.gaps, vec![(t(2000), t(6000))]);
        assert_eq!(sel.covered, Duration::from_secs(4));
        assert_eq!(sel.output_duration, Duration::from_secs(4));
    }

    #[test]
    fn test_V08_selection_keeps_largest_homogeneous_run() {
        let mut idx = SegmentIndex::new(StreamQuality::Sub, u64::MAX);
        idx.push(seg(0, 0, 2000, 1));
        let mut hevc = seg(1, 2000, 4000, 1);
        hevc.media = MediaInfo {
            codec: "hevc".into(),
            width: 1920,
            height: 1080,
        };
        idx.push(hevc.clone());
        let mut hevc2 = seg(2, 4000, 6000, 1);
        hevc2.media = hevc.media.clone();
        idx.push(hevc2);
        let sel = idx.select(t(0), t(6000));
        assert!(sel.media_changed);
        assert_eq!(
            sel.segments.iter().map(|s| s.seq).collect::<Vec<_>>(),
            vec![1, 2]
        );
    }

    #[test]
    fn rebuild_from_dir_restores_index_and_removes_junk() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..3u64 {
            let s = seg(i, i as i64 * 2000, (i as i64 + 1) * 2000, 0);
            std::fs::write(dir.path().join(s.file_name()), vec![0u8; 100]).unwrap();
        }
        std::fs::write(dir.path().join("partial.ts"), b"x").unwrap();
        let mut idx = SegmentIndex::new(StreamQuality::Sub, 250);
        let evicted = idx.rebuild_from_dir(dir.path()).unwrap();
        assert_eq!(evicted.len(), 1);
        assert_eq!(idx.len(), 2);
        assert_eq!(idx.next_seq(), 3);
        assert!(!dir.path().join("partial.ts").exists());
    }
}
