//! Decoded-frame fan-out: one decoder per camera, many subscribers.

use bytes::Bytes;
use chrono::{DateTime, Utc};
use std::hash::{DefaultHasher, Hasher};
use std::sync::RwLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::sync::broadcast;

#[derive(Clone, Debug)]
pub struct Frame {
    pub seq: u64,
    pub jpeg: Bytes,
    /// Gateway receive time (V07).
    pub received_at: DateTime<Utc>,
    pub width: u32,
    pub height: u32,
    /// Content hash used for frozen-stream detection (V04).
    pub hash: u64,
}

pub fn hash_bytes(b: &[u8]) -> u64 {
    let mut h = DefaultHasher::new();
    h.write(b);
    h.finish()
}

/// Broadcast hub. Slow subscribers lag and skip frames instead of
/// applying back-pressure to the decoder.
pub struct FrameHub {
    tx: broadcast::Sender<Frame>,
    latest: RwLock<Option<Frame>>,
    seq: AtomicU64,
}

impl FrameHub {
    pub fn new(capacity: usize) -> Self {
        let (tx, _) = broadcast::channel(capacity.max(1));
        Self {
            tx,
            latest: RwLock::new(None),
            seq: AtomicU64::new(0),
        }
    }

    pub fn publish(&self, jpeg: Bytes, received_at: DateTime<Utc>) -> Frame {
        let (width, height) = super::jpeg::dimensions(&jpeg).unwrap_or((0, 0));
        let frame = Frame {
            seq: self.seq.fetch_add(1, Ordering::Relaxed),
            hash: hash_bytes(&jpeg),
            jpeg,
            received_at,
            width,
            height,
        };
        if let Ok(mut l) = self.latest.write() {
            *l = Some(frame.clone());
        }
        // No receivers is fine.
        let _ = self.tx.send(frame.clone());
        frame
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Frame> {
        self.tx.subscribe()
    }

    pub fn latest(&self) -> Option<Frame> {
        self.latest.read().ok().and_then(|l| l.clone())
    }

    pub fn subscriber_count(&self) -> usize {
        self.tx.receiver_count()
    }
}

/// Per-subscriber frame-rate limiter.
#[derive(Debug)]
pub struct FpsThrottle {
    min_interval: chrono::Duration,
    last: Option<DateTime<Utc>>,
}

impl FpsThrottle {
    pub fn new(fps: u32) -> Self {
        let fps = fps.clamp(1, 30);
        // 5 % tolerance so a 5 fps source satisfies a 5 fps subscriber.
        let ms = (1000.0 / f64::from(fps) * 0.95) as i64;
        Self {
            min_interval: chrono::Duration::milliseconds(ms),
            last: None,
        }
    }

    pub fn accept(&mut self, ts: DateTime<Utc>) -> bool {
        match self.last {
            Some(prev) if ts - prev < self.min_interval => false,
            _ => {
                self.last = Some(ts);
                true
            }
        }
    }

    pub fn interval(&self) -> Duration {
        self.min_interval.to_std().unwrap_or_default()
    }
}

/// Downscale a JPEG to `width` (keeping aspect). Returns the input
/// unchanged if it is already narrower. CPU-bound: call from
/// `spawn_blocking`.
pub fn resize_jpeg(jpeg: &Bytes, width: u32, quality: u8) -> Result<Bytes, image::ImageError> {
    let img = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg)?;
    if width == 0 || img.width() <= width {
        return Ok(jpeg.clone());
    }
    let height =
        ((u64::from(img.height()) * u64::from(width)) / u64::from(img.width())).max(1) as u32;
    let resized = img.resize_exact(width, height, image::imageops::FilterType::Triangle);
    let mut out = Vec::with_capacity(jpeg.len() / 2);
    let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality.clamp(10, 95));
    resized.to_rgb8().write_with_encoder(enc)?;
    Ok(Bytes::from(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn t(ms: i64) -> DateTime<Utc> {
        Utc.timestamp_millis_opt(ms).unwrap()
    }

    #[test]
    fn throttle_limits_rate() {
        let mut th = FpsThrottle::new(2);
        let accepted: Vec<i64> = (0..20)
            .map(|i| i * 100)
            .filter(|ms| th.accept(t(*ms)))
            .collect();
        assert_eq!(accepted, vec![0, 500, 1000, 1500]);
    }

    #[test]
    fn hub_fans_out_and_keeps_latest() {
        let hub = FrameHub::new(4);
        let mut a = hub.subscribe();
        let mut b = hub.subscribe();
        hub.publish(Bytes::from_static(b"\xFF\xD8x\xFF\xD9"), t(1));
        assert_eq!(a.try_recv().unwrap().seq, 0);
        assert_eq!(b.try_recv().unwrap().seq, 0);
        assert_eq!(hub.latest().unwrap().received_at, t(1));
        assert_eq!(hub.subscriber_count(), 2);
    }

    #[test]
    fn slow_subscriber_lags_instead_of_blocking() {
        let hub = FrameHub::new(2);
        let mut r = hub.subscribe();
        for i in 0..5 {
            hub.publish(Bytes::from(vec![i as u8]), t(i));
        }
        assert!(matches!(
            r.try_recv(),
            Err(broadcast::error::TryRecvError::Lagged(3))
        ));
        assert_eq!(r.try_recv().unwrap().seq, 3);
    }

    #[test]
    fn resize_jpeg_downscales() {
        let img = image::RgbImage::from_pixel(64, 32, image::Rgb([200, 10, 10]));
        let mut buf = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 80)
            .encode_image(&img)
            .unwrap();
        let src = Bytes::from(buf);
        let out = resize_jpeg(&src, 16, 80).unwrap();
        assert_eq!(super::super::jpeg::dimensions(&out), Some((16, 8)));
        let same = resize_jpeg(&src, 128, 80).unwrap();
        assert_eq!(same, src);
    }
}
