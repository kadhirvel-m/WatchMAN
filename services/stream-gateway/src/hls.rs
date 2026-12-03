//! HLS (fMP4) packaging from the segment ring buffer.
//!
//! Live and recorded playback are served from the segments the supervisor
//! already writes (one DVR session per stream, V03): each MPEG-TS segment is
//! stream-copied into an fMP4 fragment on first request (`ffmpeg -c copy`,
//! tens of milliseconds), its decode time rewritten onto the gateway
//! timeline, and kept in a bounded in-memory LRU shared by every viewer.
//! Playlists are generated here, so no long-running packager exists and a
//! viewer never causes an extra upstream connection.

use crate::fmp4;
use crate::media::tools::run_tool;
use crate::segments::{MediaInfo, SegmentMeta};
use bytes::Bytes;
#[cfg(test)]
use chrono::TimeZone;
use chrono::{DateTime, Utc};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Timeline anchor for fragment decode times (2020-01-01T00:00:00Z).
pub const TIMELINE_ANCHOR_MS: i64 = 1_577_836_800_000;

/// A gap longer than this between two segments starts a new HLS
/// discontinuity (reconnect / outage).
pub const DISCONTINUITY_GAP_MS: i64 = 1000;

/// Init-segment signature: codec + resolution (`h264_1280x720`).
pub fn media_sig(m: &MediaInfo) -> String {
    let codec: String = m
        .codec
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(16)
        .collect();
    format!(
        "{}_{}x{}",
        if codec.is_empty() { "unknown" } else { &codec },
        m.width,
        m.height
    )
}

pub fn valid_sig(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 40
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == 'x')
}

/// One segment as listed in a media playlist.
#[derive(Debug, Clone, PartialEq)]
pub struct PlaylistSeg {
    pub seq: u64,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub sig: String,
}

impl PlaylistSeg {
    pub fn from_meta(m: &SegmentMeta) -> Self {
        Self {
            seq: m.seq,
            start: m.start,
            end: m.end,
            sig: media_sig(&m.media),
        }
    }
    pub fn duration_s(&self) -> f64 {
        ((self.end - self.start).num_milliseconds().max(1) as f64) / 1000.0
    }
}

/// Does `cur` start a new discontinuity after `prev`?
pub fn is_discontinuity(prev: &PlaylistSeg, cur: &PlaylistSeg) -> bool {
    (cur.start - prev.end).num_milliseconds() > DISCONTINUITY_GAP_MS || prev.sig != cur.sig
}

/// Keeps `EXT-X-DISCONTINUITY-SEQUENCE` monotonic for a sliding live window
/// even when old segments are evicted from the ring buffer.
#[derive(Debug, Default)]
pub struct DiscTracker {
    last: Option<PlaylistSeg>,
    count: u64,
    /// seq -> (discontinuities up to and including this segment, is_disc)
    marks: BTreeMap<u64, (u64, bool)>,
}

impl DiscTracker {
    pub fn observe(&mut self, segs: &[PlaylistSeg]) {
        for s in segs {
            if self.last.as_ref().is_some_and(|l| s.seq <= l.seq) {
                continue;
            }
            let disc = self.last.as_ref().is_some_and(|l| is_discontinuity(l, s));
            if disc {
                self.count += 1;
            }
            self.marks.insert(s.seq, (self.count, disc));
            self.last = Some(s.clone());
        }
        while self.marks.len() > 4096 {
            self.marks.pop_first();
        }
    }

    pub fn is_disc(&self, seq: u64) -> bool {
        self.marks.get(&seq).is_some_and(|m| m.1)
    }

    /// Discontinuities strictly before `seq`.
    pub fn sequence_before(&self, seq: u64) -> u64 {
        self.marks
            .get(&seq)
            .map_or(self.count, |(c, d)| c - u64::from(*d))
    }
}

pub enum PlaylistKind {
    /// Sliding window; `blocking` advertises LL-HLS blocking playlist reload.
    Live { blocking: bool },
    /// Complete (`EXT-X-ENDLIST`).
    Vod,
    /// Growing, ends with `EXT-X-ENDLIST` once `done`.
    Event { done: bool },
}

/// Render an fMP4 media playlist. `disc_before_first` is the discontinuity
/// sequence of the first listed segment; `disc_at(seq)` says whether a listed
/// segment starts a discontinuity.
pub fn media_playlist(
    segs: &[PlaylistSeg],
    kind: &PlaylistKind,
    disc_before_first: u64,
    disc_at: impl Fn(usize, &PlaylistSeg) -> bool,
    seg_uri: impl Fn(&PlaylistSeg) -> String,
    init_uri: impl Fn(&str) -> String,
) -> String {
    let target = segs
        .iter()
        .map(PlaylistSeg::duration_s)
        .fold(1.0_f64, f64::max)
        .ceil() as u64;
    let mut p = String::with_capacity(256 + segs.len() * 120);
    p.push_str("#EXTM3U\n#EXT-X-VERSION:7\n");
    let _ = writeln!(p, "#EXT-X-TARGETDURATION:{target}");
    p.push_str("#EXT-X-INDEPENDENT-SEGMENTS\n");
    match kind {
        PlaylistKind::Live { blocking: true } => {
            let _ = writeln!(
                p,
                "#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,HOLD-BACK={:.1}",
                target as f64 * 3.0
            );
        }
        PlaylistKind::Live { blocking: false } => {}
        PlaylistKind::Vod => p.push_str("#EXT-X-PLAYLIST-TYPE:VOD\n"),
        PlaylistKind::Event { .. } => p.push_str("#EXT-X-PLAYLIST-TYPE:EVENT\n"),
    }
    let _ = writeln!(
        p,
        "#EXT-X-MEDIA-SEQUENCE:{}",
        segs.first().map_or(0, |s| s.seq)
    );
    let _ = writeln!(p, "#EXT-X-DISCONTINUITY-SEQUENCE:{disc_before_first}");
    let mut map: Option<&str> = None;
    for (i, s) in segs.iter().enumerate() {
        if i > 0 && disc_at(i, s) {
            p.push_str("#EXT-X-DISCONTINUITY\n");
        }
        if map != Some(s.sig.as_str()) {
            let _ = writeln!(p, "#EXT-X-MAP:URI=\"{}\"", init_uri(&s.sig));
            map = Some(s.sig.as_str());
        }
        let _ = writeln!(
            p,
            "#EXT-X-PROGRAM-DATE-TIME:{}",
            s.start.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        );
        let _ = writeln!(p, "#EXTINF:{:.3},", s.duration_s());
        p.push_str(&seg_uri(s));
        p.push('\n');
    }
    if matches!(kind, PlaylistKind::Vod | PlaylistKind::Event { done: true }) {
        p.push_str("#EXT-X-ENDLIST\n");
    }
    p
}

#[derive(Debug, Clone)]
pub struct Variant {
    pub uri: String,
    pub bandwidth_bps: u64,
    pub width: u32,
    pub height: u32,
    pub name: &'static str,
}

/// Master playlist with one variant per available quality (player ABR picks).
pub fn master_playlist(variants: &[Variant]) -> String {
    let mut p = String::from("#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n");
    for v in variants {
        let _ = write!(
            p,
            "#EXT-X-STREAM-INF:BANDWIDTH={},AVERAGE-BANDWIDTH={}",
            (v.bandwidth_bps as f64 * 1.2) as u64,
            v.bandwidth_bps
        );
        if v.width > 0 && v.height > 0 {
            let _ = write!(p, ",RESOLUTION={}x{}", v.width, v.height);
        }
        let _ = writeln!(p, ",NAME=\"{}\"", v.name);
        p.push_str(&v.uri);
        p.push('\n');
    }
    p
}

pub fn remux_fmp4_args(ts: &Path, hevc: bool) -> Vec<OsString> {
    let mut a: Vec<OsString> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-i"]
        .iter()
        .map(OsString::from)
        .collect();
    a.push(ts.as_os_str().to_owned());
    for s in [
        "-map",
        "0:v:0",
        "-c",
        "copy",
        "-an",
        "-sn",
        "-dn",
        "-f",
        "mp4",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
    ] {
        a.push(s.into());
    }
    if hevc {
        a.push("-tag:v".into());
        a.push("hvc1".into());
    }
    a.push("pipe:1".into());
    a
}

/// One remuxed segment.
#[derive(Debug, Clone)]
pub struct Fragment {
    pub init: Bytes,
    pub media: Bytes,
}

#[derive(Debug, thiserror::Error)]
pub enum PackError {
    #[error("remux failed: {0}")]
    Remux(String),
    #[error("fmp4: {0}")]
    Fmp4(#[from] fmp4::Fmp4Error),
}

/// Remux `ts` into an fMP4 fragment whose first decode time is `start`
/// on the gateway timeline.
pub async fn package_segment(
    ffmpeg: &Path,
    ts: &Path,
    start: DateTime<Utc>,
    seq: u64,
    hevc: bool,
) -> Result<Fragment, PackError> {
    let out = run_tool(
        ffmpeg,
        &remux_fmp4_args(ts, hevc),
        Duration::from_secs(20),
        96 * 1024 * 1024,
    )
    .await
    .map_err(|e| PackError::Remux(e.to_string()))?;
    let (init, mut media) = fmp4::split_init(&out)?;
    let ts_scale = u64::from(fmp4::timescale(&init)?);
    let rel_ms = u64::try_from((start.timestamp_millis() - TIMELINE_ANCHOR_MS).max(0)).unwrap_or(0);
    let target = rel_ms.saturating_mul(ts_scale) / 1000;
    let first = first_tfdt(&media).unwrap_or(0);
    fmp4::retime(&mut media, target.saturating_sub(first), seq as u32)?;
    Ok(Fragment {
        init: Bytes::from(init),
        media: Bytes::from(media),
    })
}

fn first_tfdt(media: &[u8]) -> Option<u64> {
    let pos = media.windows(4).position(|w| w == b"tfdt")?;
    let body = pos + 4;
    let version = *media.get(body)?;
    if version == 1 {
        let b = media.get(body + 4..body + 12)?;
        Some(u64::from_be_bytes(b.try_into().ok()?))
    } else {
        let b = media.get(body + 4..body + 8)?;
        Some(u64::from(u32::from_be_bytes(b.try_into().ok()?)))
    }
}

/// Cache key: (owner id = camera or playback id, quality/namespace, seq).
pub type FragKey = (uuid::Uuid, &'static str, u64);

/// Bounded LRU of packaged fragments + de-duplication of concurrent remuxes.
pub struct FragmentCache {
    max_bytes: u64,
    inner: Mutex<CacheInner>,
    locks: Mutex<HashMap<FragKey, Arc<tokio::sync::Mutex<()>>>>,
}

#[derive(Default)]
struct CacheInner {
    map: HashMap<FragKey, Fragment>,
    order: VecDeque<FragKey>,
    bytes: u64,
    /// Init sections per (owner, namespace, sig).
    inits: HashMap<(uuid::Uuid, &'static str, String), Bytes>,
}

impl FragmentCache {
    pub fn new(max_bytes: u64) -> Self {
        Self {
            max_bytes: max_bytes.max(1024 * 1024),
            inner: Mutex::new(CacheInner::default()),
            locks: Mutex::new(HashMap::new()),
        }
    }

    pub fn get(&self, k: &FragKey) -> Option<Fragment> {
        self.inner.lock().ok()?.map.get(k).cloned()
    }

    pub fn init(&self, owner: uuid::Uuid, ns: &'static str, sig: &str) -> Option<Bytes> {
        self.inner
            .lock()
            .ok()?
            .inits
            .get(&(owner, ns, sig.to_owned()))
            .cloned()
    }

    pub fn bytes(&self) -> u64 {
        self.inner.lock().map(|i| i.bytes).unwrap_or(0)
    }

    pub fn insert(&self, k: FragKey, sig: &str, f: Fragment) {
        let Ok(mut i) = self.inner.lock() else { return };
        i.inits
            .entry((k.0, k.1, sig.to_owned()))
            .or_insert_with(|| f.init.clone());
        let size = f.media.len() as u64;
        if i.map.insert(k, f).is_none() {
            i.order.push_back(k);
            i.bytes += size;
        }
        while i.bytes > self.max_bytes {
            let Some(old) = i.order.pop_front() else {
                break;
            };
            if let Some(f) = i.map.remove(&old) {
                i.bytes = i.bytes.saturating_sub(f.media.len() as u64);
            }
        }
    }

    /// Drop everything owned by `owner` (session/camera gone).
    pub fn purge_owner(&self, owner: uuid::Uuid) {
        if let Ok(mut i) = self.inner.lock() {
            let keys: Vec<FragKey> = i.map.keys().filter(|k| k.0 == owner).copied().collect();
            for k in keys {
                if let Some(f) = i.map.remove(&k) {
                    i.bytes = i.bytes.saturating_sub(f.media.len() as u64);
                }
            }
            i.order.retain(|k| k.0 != owner);
            i.inits.retain(|k, _| k.0 != owner);
        }
    }

    /// Get or build a fragment (one remux per key even with many viewers).
    pub async fn get_or_package(
        &self,
        ffmpeg: &Path,
        key: FragKey,
        src: &SegmentSource,
    ) -> Result<(Fragment, bool), PackError> {
        if let Some(f) = self.get(&key) {
            return Ok((f, true));
        }
        let lock = self
            .locks
            .lock()
            .map(|mut l| l.entry(key).or_default().clone())
            .map_err(|_| PackError::Remux("cache lock poisoned".into()))?;
        let _g = lock.lock().await;
        if let Some(f) = self.get(&key) {
            return Ok((f, true));
        }
        let res = package_segment(ffmpeg, &src.path, src.start, key.2, src.hevc).await;
        if let Ok(mut l) = self.locks.lock() {
            l.remove(&key);
        }
        let f = res?;
        self.insert(key, &src.sig, f.clone());
        Ok((f, false))
    }
}

/// Everything needed to package one ring-buffer segment.
#[derive(Debug, Clone)]
pub struct SegmentSource {
    pub path: PathBuf,
    pub start: DateTime<Utc>,
    pub sig: String,
    pub hevc: bool,
}

impl SegmentSource {
    pub fn from_meta(m: &SegmentMeta) -> Self {
        Self {
            path: m.path.clone(),
            start: m.start,
            sig: media_sig(&m.media),
            hevc: is_hevc(&m.media.codec),
        }
    }
}

pub fn is_hevc(codec: &str) -> bool {
    let c = codec.to_ascii_lowercase();
    c.contains("hevc") || c.contains("265")
}

/// Millisecond timestamp helper (tests).
#[cfg(test)]
pub fn ts(ms: i64) -> DateTime<Utc> {
    Utc.timestamp_millis_opt(ms).single().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(seq: u64, start_ms: i64, end_ms: i64, sig: &str) -> PlaylistSeg {
        PlaylistSeg {
            seq,
            start: ts(start_ms),
            end: ts(end_ms),
            sig: sig.into(),
        }
    }

    #[test]
    fn live_playlist_has_map_pdt_and_blocking_reload() {
        let segs = vec![
            seg(10, 1_700_000_000_000, 1_700_000_002_000, "h264_640x360"),
            seg(11, 1_700_000_002_000, 1_700_000_004_100, "h264_640x360"),
        ];
        let p = media_playlist(
            &segs,
            &PlaylistKind::Live { blocking: true },
            3,
            |_, _| false,
            |s| format!("live/sub/{}.m4s", s.seq),
            |sig| format!("live/sub/init-{sig}.mp4"),
        );
        assert!(p.starts_with("#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:3\n"));
        assert!(p.contains("#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,HOLD-BACK=9.0"));
        assert!(p.contains("#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-DISCONTINUITY-SEQUENCE:3\n"));
        assert_eq!(
            p.matches("#EXT-X-MAP:URI=\"live/sub/init-h264_640x360.mp4\"")
                .count(),
            1
        );
        assert!(p.contains(
            "#EXT-X-PROGRAM-DATE-TIME:2023-11-14T22:13:20.000Z\n#EXTINF:2.000,\nlive/sub/10.m4s\n"
        ));
        assert!(p.contains("#EXTINF:2.100,\nlive/sub/11.m4s\n"));
        assert!(!p.contains("ENDLIST"));
    }

    #[test]
    fn vod_playlist_marks_discontinuity_and_new_map_and_ends() {
        let segs = vec![
            seg(1, 0, 2000, "h264_640x360"),
            seg(2, 9000, 11000, "h264_1280x720"),
        ];
        let p = media_playlist(
            &segs,
            &PlaylistKind::Vod,
            0,
            |i, s| i > 0 && is_discontinuity(&segs[i - 1], s),
            |s| format!("seg/{}.m4s", s.seq),
            |sig| format!("init-{sig}.mp4"),
        );
        assert!(p.contains("#EXT-X-PLAYLIST-TYPE:VOD"));
        assert!(p.contains("#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI=\"init-h264_1280x720.mp4\""));
        assert!(p.ends_with("#EXT-X-ENDLIST\n"));
    }

    #[test]
    fn disc_tracker_is_monotonic_across_eviction() {
        let mut t = DiscTracker::default();
        let a = vec![
            seg(1, 0, 2000, "a"),
            seg(2, 2000, 4000, "a"),
            seg(3, 9000, 11000, "a"), // gap -> disc 1
        ];
        t.observe(&a);
        assert!(t.is_disc(3));
        assert_eq!(t.sequence_before(3), 0);
        assert_eq!(t.sequence_before(2), 0);
        // window slides: 1..3 evicted, new segments arrive incl. a sig change
        t.observe(&[seg(3, 9000, 11000, "a"), seg(4, 11000, 13000, "b")]);
        assert!(t.is_disc(4));
        assert_eq!(t.sequence_before(4), 1);
        t.observe(&[seg(5, 13000, 15000, "b")]);
        assert_eq!(t.sequence_before(5), 2);
        assert!(!t.is_disc(5));
    }

    #[test]
    fn master_lists_variants() {
        let m = master_playlist(&[
            Variant {
                uri: "live/sub.m3u8".into(),
                bandwidth_bps: 500_000,
                width: 640,
                height: 360,
                name: "sub",
            },
            Variant {
                uri: "live/main.m3u8".into(),
                bandwidth_bps: 0,
                width: 0,
                height: 0,
                name: "main",
            },
        ]);
        assert!(m.contains(
            "#EXT-X-STREAM-INF:BANDWIDTH=600000,AVERAGE-BANDWIDTH=500000,RESOLUTION=640x360,NAME=\"sub\"\nlive/sub.m3u8\n"
        ));
        assert!(m.contains("NAME=\"main\"\nlive/main.m3u8\n"));
    }

    #[test]
    fn sig_and_cache_bounds() {
        let m = MediaInfo {
            codec: "h.264".into(),
            width: 640,
            height: 360,
        };
        assert_eq!(media_sig(&m), "h264_640x360");
        assert!(valid_sig("h264_640x360"));
        assert!(!valid_sig("../x"));
        let c = FragmentCache::new(1024 * 1024);
        let owner = uuid::Uuid::new_v4();
        for i in 0..5u64 {
            c.insert(
                (owner, "sub", i),
                "s",
                Fragment {
                    init: Bytes::from_static(b"init"),
                    media: Bytes::from(vec![0u8; 400 * 1024]),
                },
            );
        }
        assert!(c.bytes() <= 1024 * 1024);
        assert!(c.get(&(owner, "sub", 0)).is_none(), "oldest evicted");
        assert!(c.get(&(owner, "sub", 4)).is_some());
        assert_eq!(c.init(owner, "sub", "s").as_deref(), Some(&b"init"[..]));
        c.purge_owner(owner);
        assert_eq!(c.bytes(), 0);
        assert!(c.init(owner, "sub", "s").is_none());
    }
}
