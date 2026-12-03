//! Minimal ISO-BMFF helpers for HLS fMP4 (CMAF-style) segments.
//!
//! ffmpeg remuxes each ring-buffer MPEG-TS segment (stream copy, no
//! re-encode) into a fragmented MP4 (`ftyp moov [moof mdat]+`). This module
//! splits that output into the init section (`ftyp`+`moov`, served once as
//! `EXT-X-MAP`) and the media section, and rewrites the fragment decode
//! times (`tfdt`) onto the gateway timeline (V07: gateway receive time is the
//! truth), so consecutive segments cut by independent ffmpeg runs form one
//! continuous timeline in the player.

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum Fmp4Error {
    #[error("truncated or malformed box structure")]
    Malformed,
    #[error("missing {0} box")]
    Missing(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct BoxHdr {
    start: usize,
    header: usize,
    size: usize,
    kind: [u8; 4],
}

fn read_box(buf: &[u8], at: usize) -> Result<BoxHdr, Fmp4Error> {
    let h = buf.get(at..at + 8).ok_or(Fmp4Error::Malformed)?;
    let size32 = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as usize;
    let kind = [h[4], h[5], h[6], h[7]];
    let (size, header) = match size32 {
        0 => (buf.len() - at, 8),
        1 => {
            let l = buf.get(at + 8..at + 16).ok_or(Fmp4Error::Malformed)?;
            let mut b = [0u8; 8];
            b.copy_from_slice(l);
            (
                usize::try_from(u64::from_be_bytes(b)).map_err(|_| Fmp4Error::Malformed)?,
                16,
            )
        }
        n => (n, 8),
    };
    if size < header || at.checked_add(size).is_none_or(|e| e > buf.len()) {
        return Err(Fmp4Error::Malformed);
    }
    Ok(BoxHdr {
        start: at,
        header,
        size,
        kind,
    })
}

fn children(buf: &[u8], from: usize, to: usize) -> Result<Vec<BoxHdr>, Fmp4Error> {
    let mut out = Vec::new();
    let mut at = from;
    while at < to {
        let b = read_box(&buf[..to], at)?;
        at += b.size;
        out.push(b);
    }
    Ok(out)
}

/// Split ffmpeg's fragmented MP4 into `(init, media)`.
pub fn split_init(buf: &[u8]) -> Result<(Vec<u8>, Vec<u8>), Fmp4Error> {
    let top = children(buf, 0, buf.len())?;
    let moov = top
        .iter()
        .position(|b| &b.kind == b"moov")
        .ok_or(Fmp4Error::Missing("moov"))?;
    if !top.iter().any(|b| &b.kind == b"moof") {
        return Err(Fmp4Error::Missing("moof"));
    }
    let init_end = top[moov].start + top[moov].size;
    let mut media = Vec::with_capacity(buf.len() - init_end);
    for b in &top[moov + 1..] {
        // keep fragments only (drop trailing mfra/free boxes)
        if matches!(
            &b.kind,
            b"moof" | b"mdat" | b"styp" | b"sidx" | b"prft" | b"emsg"
        ) {
            media.extend_from_slice(&buf[b.start..b.start + b.size]);
        }
    }
    Ok((buf[..init_end].to_vec(), media))
}

/// Media timescale of the first track (`moov/trak/mdia/mdhd`).
pub fn timescale(init: &[u8]) -> Result<u32, Fmp4Error> {
    let find = |buf: &[u8], from: usize, to: usize, kind: &[u8; 4]| -> Result<BoxHdr, Fmp4Error> {
        children(buf, from, to)?
            .into_iter()
            .find(|b| &b.kind == kind)
            .ok_or(Fmp4Error::Missing("mdhd"))
    };
    let moov = find(init, 0, init.len(), b"moov")?;
    let trak = find(
        init,
        moov.start + moov.header,
        moov.start + moov.size,
        b"trak",
    )?;
    let mdia = find(
        init,
        trak.start + trak.header,
        trak.start + trak.size,
        b"mdia",
    )?;
    let mdhd = find(
        init,
        mdia.start + mdia.header,
        mdia.start + mdia.size,
        b"mdhd",
    )?;
    let body = mdhd.start + mdhd.header;
    let version = *init.get(body).ok_or(Fmp4Error::Malformed)?;
    // full box: version(1) flags(3) then creation/modification (4 or 8 each)
    let off = body + 4 + if version == 1 { 16 } else { 8 };
    let t = init.get(off..off + 4).ok_or(Fmp4Error::Malformed)?;
    let ts = u32::from_be_bytes([t[0], t[1], t[2], t[3]]);
    if ts == 0 {
        return Err(Fmp4Error::Malformed);
    }
    Ok(ts)
}

/// Rewrite every fragment: `tfdt.baseMediaDecodeTime += offset` (ticks) and
/// `mfhd.sequence_number = seq`. `tfdt` version 0 is widened in place only if
/// the result fits 32 bits; otherwise an error is returned (ffmpeg writes v1).
pub fn retime(media: &mut [u8], offset_ticks: u64, seq: u32) -> Result<usize, Fmp4Error> {
    let top = children(media, 0, media.len())?;
    let mut patched = 0;
    for moof in top.iter().filter(|b| &b.kind == b"moof") {
        for child in children(media, moof.start + moof.header, moof.start + moof.size)? {
            match &child.kind {
                b"mfhd" => {
                    let off = child.start + child.header + 4;
                    let slot = media.get_mut(off..off + 4).ok_or(Fmp4Error::Malformed)?;
                    slot.copy_from_slice(&seq.to_be_bytes());
                }
                b"traf" => {
                    for t in children(media, child.start + child.header, child.start + child.size)?
                    {
                        if &t.kind != b"tfdt" {
                            continue;
                        }
                        let body = t.start + t.header;
                        let version = *media.get(body).ok_or(Fmp4Error::Malformed)?;
                        let off = body + 4;
                        if version == 1 {
                            let slot = media.get_mut(off..off + 8).ok_or(Fmp4Error::Malformed)?;
                            let mut b = [0u8; 8];
                            b.copy_from_slice(slot);
                            let v = u64::from_be_bytes(b).saturating_add(offset_ticks);
                            slot.copy_from_slice(&v.to_be_bytes());
                        } else {
                            let slot = media.get_mut(off..off + 4).ok_or(Fmp4Error::Malformed)?;
                            let v =
                                u64::from(u32::from_be_bytes([slot[0], slot[1], slot[2], slot[3]]))
                                    .saturating_add(offset_ticks);
                            let v = u32::try_from(v).map_err(|_| Fmp4Error::Malformed)?;
                            slot.copy_from_slice(&v.to_be_bytes());
                        }
                        patched += 1;
                    }
                }
                _ => {}
            }
        }
    }
    if patched == 0 {
        return Err(Fmp4Error::Missing("tfdt"));
    }
    Ok(patched)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn bx(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut v = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        v.extend_from_slice(kind);
        v.extend_from_slice(body);
        v
    }

    /// Synthetic `ftyp moov(trak(mdia(mdhd))) moof(mfhd traf(tfdt v1)) mdat`.
    pub(crate) fn sample(timescale: u32, tfdt: u64) -> Vec<u8> {
        let mut mdhd = vec![0u8; 4]; // version 0 + flags
        mdhd.extend_from_slice(&[0u8; 8]); // creation + modification
        mdhd.extend_from_slice(&timescale.to_be_bytes());
        mdhd.extend_from_slice(&[0u8; 8]);
        let moov = bx(b"moov", &bx(b"trak", &bx(b"mdia", &bx(b"mdhd", &mdhd))));
        let mut tf = vec![1u8, 0, 0, 0];
        tf.extend_from_slice(&tfdt.to_be_bytes());
        let mut mf = vec![0u8; 4];
        mf.extend_from_slice(&7u32.to_be_bytes());
        let moof = bx(
            b"moof",
            &[bx(b"mfhd", &mf), bx(b"traf", &bx(b"tfdt", &tf))].concat(),
        );
        [
            bx(b"ftyp", b"isom\0\0\0\0"),
            moov,
            moof,
            bx(b"mdat", b"framedata"),
            bx(b"mfra", b"x"),
        ]
        .concat()
    }

    fn read_tfdt(media: &[u8]) -> u64 {
        let pos = media.windows(4).position(|w| w == b"tfdt").unwrap();
        let mut b = [0u8; 8];
        b.copy_from_slice(&media[pos + 8..pos + 16]);
        u64::from_be_bytes(b)
    }

    #[test]
    fn split_timescale_and_retime() {
        let buf = sample(90_000, 1000);
        let (init, mut media) = split_init(&buf).unwrap();
        assert!(init.starts_with(&[0, 0, 0, 16]));
        assert_eq!(&init[4..8], b"ftyp");
        assert_eq!(&media[4..8], b"moof");
        assert!(
            !media.windows(4).any(|w| w == b"mfra"),
            "trailing boxes dropped"
        );
        assert_eq!(timescale(&init).unwrap(), 90_000);
        assert_eq!(retime(&mut media, 90_000 * 3600, 42).unwrap(), 1);
        assert_eq!(read_tfdt(&media), 1000 + 90_000 * 3600);
        let pos = media.windows(4).position(|w| w == b"mfhd").unwrap();
        assert_eq!(&media[pos + 8..pos + 12], &42u32.to_be_bytes());
    }

    #[test]
    fn malformed_inputs_are_errors_not_panics() {
        assert!(split_init(b"").is_err());
        assert!(split_init(&[0, 0, 0, 99, b'm', b'o', b'o', b'v']).is_err());
        let buf = sample(90_000, 0);
        for cut in [3, 9, 30, buf.len() - 3] {
            let _ = split_init(&buf[..cut]);
            let _ = timescale(&buf[..cut]);
            let mut m = buf[..cut].to_vec();
            let _ = retime(&mut m, 1, 1);
        }
        let mut no_frag = sample(90_000, 0);
        no_frag.truncate(no_frag.windows(4).position(|w| w == b"moof").unwrap() - 4);
        assert_eq!(split_init(&no_frag), Err(Fmp4Error::Missing("moof")));
    }
}
