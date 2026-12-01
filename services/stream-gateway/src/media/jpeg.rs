//! Split a concatenated JPEG byte stream (ffmpeg `image2pipe` + mjpeg)
//! into individual images, and read basic JPEG headers.

use bytes::{Buf, Bytes, BytesMut};

/// Upper bound for a single JPEG; anything larger is treated as garbage.
pub const MAX_JPEG_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Default)]
pub struct JpegSplitter {
    buf: BytesMut,
    /// Position from which to continue searching for EOI.
    scan_from: usize,
    pub dropped_bytes: u64,
}

impl JpegSplitter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed bytes; returns complete JPEG images.
    pub fn push(&mut self, data: &[u8]) -> Vec<Bytes> {
        self.buf.extend_from_slice(data);
        let mut out = Vec::new();
        loop {
            // Align to SOI.
            match find(&self.buf, &[0xFF, 0xD8]) {
                Some(0) => {}
                Some(p) => {
                    self.dropped_bytes += p as u64;
                    self.buf.advance(p);
                    self.scan_from = 0;
                }
                None => {
                    // keep a trailing 0xFF that may start an SOI
                    let keep = usize::from(self.buf.last() == Some(&0xFF));
                    let drop = self.buf.len() - keep;
                    self.dropped_bytes += drop as u64;
                    self.buf.advance(drop);
                    self.scan_from = 0;
                    return out;
                }
            }
            let start = self.scan_from.max(2);
            match find(&self.buf[start..], &[0xFF, 0xD9]) {
                Some(p) => {
                    let end = start + p + 2;
                    out.push(self.buf.split_to(end).freeze());
                    self.scan_from = 0;
                }
                None => {
                    if self.buf.len() > MAX_JPEG_BYTES {
                        self.dropped_bytes += self.buf.len() as u64;
                        self.buf.clear();
                        self.scan_from = 0;
                    } else {
                        // resume one byte early in case 0xFF ended the chunk
                        self.scan_from = self.buf.len().saturating_sub(1).max(2);
                    }
                    return out;
                }
            }
        }
    }
}

fn find(hay: &[u8], needle: &[u8; 2]) -> Option<usize> {
    hay.windows(2).position(|w| w == needle)
}

/// Read width/height from the SOF marker of a baseline/progressive JPEG.
pub fn dimensions(jpeg: &[u8]) -> Option<(u32, u32)> {
    if jpeg.len() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return None;
    }
    let mut i = 2usize;
    while i + 4 <= jpeg.len() {
        if jpeg[i] != 0xFF {
            return None;
        }
        let marker = jpeg[i + 1];
        if marker == 0xFF {
            i += 1;
            continue;
        }
        let len = usize::from(u16::from_be_bytes([jpeg[i + 2], jpeg[i + 3]]));
        let is_sof = matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_sof {
            if i + 9 > jpeg.len() {
                return None;
            }
            let h = u16::from_be_bytes([jpeg[i + 5], jpeg[i + 6]]);
            let w = u16::from_be_bytes([jpeg[i + 7], jpeg[i + 8]]);
            return Some((u32::from(w), u32::from(h)));
        }
        if marker == 0xDA {
            return None;
        }
        i += 2 + len;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_jpeg(body: &[u8]) -> Vec<u8> {
        let mut v = vec![0xFF, 0xD8];
        // SOF0: len 17, precision 8, h=0x0120 (288), w=0x0160 (352)
        v.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0x20, 0x01, 0x60, 0x03]);
        v.extend_from_slice(&[0; 9]);
        v.extend_from_slice(body);
        v.extend_from_slice(&[0xFF, 0xD9]);
        v
    }

    #[test]
    fn splits_concatenated_images_across_chunks() {
        let a = fake_jpeg(b"aaaa");
        let b = fake_jpeg(&[0x00, 0xFF, 0x00, 0x12]);
        let mut stream = a.clone();
        stream.extend_from_slice(&b);
        let mut s = JpegSplitter::new();
        let mut out = Vec::new();
        for chunk in stream.chunks(3) {
            out.extend(s.push(chunk));
        }
        assert_eq!(out.len(), 2);
        assert_eq!(&out[0][..], &a[..]);
        assert_eq!(&out[1][..], &b[..]);
        assert_eq!(s.dropped_bytes, 0);
    }

    #[test]
    fn skips_garbage_before_soi() {
        let a = fake_jpeg(b"x");
        let mut stream = b"garbage".to_vec();
        stream.extend_from_slice(&a);
        let mut s = JpegSplitter::new();
        let out = s.push(&stream);
        assert_eq!(out.len(), 1);
        assert_eq!(s.dropped_bytes, 7);
    }

    #[test]
    fn eoi_split_across_chunk_boundary() {
        let a = fake_jpeg(b"zz");
        let mut s = JpegSplitter::new();
        let (x, y) = a.split_at(a.len() - 1);
        assert!(s.push(x).is_empty());
        assert_eq!(s.push(y).len(), 1);
    }

    #[test]
    fn reads_dimensions() {
        assert_eq!(dimensions(&fake_jpeg(b"")), Some((352, 288)));
        assert_eq!(dimensions(b"nope"), None);
    }
}
