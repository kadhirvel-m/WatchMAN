//! Camera ownership across the stream-gateway StatefulSet (contract v1.1 R9).
//!
//! `owner(camera_id) = fnv1a32(camera_id) % N`, where `camera_id` is the
//! canonical lowercase hyphenated UUID string. This is byte-for-byte the
//! function NATS uses in the `WM_CMD` subject transform
//! (`{{partition(N,2)}}`), and the one vision-worker uses to address
//! `stream-gateway-<n>.stream-gateway-headless:8090`.

use uuid::Uuid;

const FNV_OFFSET: u32 = 0x811c_9dc5;
const FNV_PRIME: u32 = 0x0100_0193;

/// 32-bit FNV-1a.
pub fn fnv1a32(data: &[u8]) -> u32 {
    data.iter().fold(FNV_OFFSET, |h, b| {
        (h ^ u32::from(*b)).wrapping_mul(FNV_PRIME)
    })
}

/// Shard index that owns `camera_id` among `count` replicas.
pub fn owner_of(camera_id: &Uuid, count: u32) -> u32 {
    let mut buf = Uuid::encode_buffer();
    let s = camera_id.hyphenated().encode_lower(&mut buf);
    fnv1a32(s.as_bytes()) % count.max(1)
}

/// This replica's position in the StatefulSet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shard {
    pub index: u32,
    pub count: u32,
}

impl Shard {
    pub const SINGLE: Self = Self { index: 0, count: 1 };

    pub fn owns(&self, camera_id: &Uuid) -> bool {
        self.count <= 1 || owner_of(camera_id, self.count) == self.index
    }
}

/// Ordinal from a StatefulSet pod hostname (`stream-gateway-3` → 3).
pub fn ordinal_from_hostname(host: &str) -> Option<u32> {
    host.rsplit_once('-').and_then(|(_, n)| n.parse().ok())
}

/// Parse `wm.cmd.clip.request.<tenant>.<camera>[.<partition>]`.
pub fn parse_clip_subject(subject: &str) -> Option<(Uuid, Uuid, Option<u32>)> {
    let rest = subject.strip_prefix("wm.cmd.clip.request.")?;
    let mut it = rest.split('.');
    let tenant = Uuid::parse_str(it.next()?).ok()?;
    let camera = Uuid::parse_str(it.next()?).ok()?;
    let part = match it.next() {
        Some(p) => Some(p.parse().ok()?),
        None => None,
    };
    if it.next().is_some() {
        return None;
    }
    Some((tenant, camera, part))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv1a32_reference_vectors() {
        assert_eq!(fnv1a32(b""), 0x811c_9dc5);
        assert_eq!(fnv1a32(b"a"), 0xe40c_292c);
        assert_eq!(fnv1a32(b"foobar"), 0xbf9c_f968);
    }

    #[test]
    fn test_R9_ownership_is_a_partition() {
        let n = 3;
        for i in 0..200u128 {
            let id = Uuid::from_u128(i * 7_919 + 1);
            let owners: Vec<u32> = (0..n)
                .filter(|&k| Shard { index: k, count: n }.owns(&id))
                .collect();
            assert_eq!(owners.len(), 1, "exactly one owner for {id}");
            assert_eq!(owners[0], owner_of(&id, n));
        }
        assert!(Shard::SINGLE.owns(&Uuid::nil()));
    }

    #[test]
    fn test_R9_owner_matches_python_reference() {
        // Same vector as vision-worker tests/test_sharding.py.
        let id = Uuid::parse_str("3f2b8c1e-9a4d-4e6b-8f00-0123456789ab").unwrap();
        assert_eq!(fnv1a32(id.to_string().as_bytes()), 0x5be2_7270);
        assert_eq!(owner_of(&id, 4), 0);
        let upper = Uuid::parse_str("3F2B8C1E-9A4D-4E6B-8F00-0123456789AB").unwrap();
        assert_eq!(
            owner_of(&upper, 4),
            owner_of(&id, 4),
            "case-insensitive input"
        );
    }

    #[test]
    fn hostname_and_subject_parsing() {
        assert_eq!(ordinal_from_hostname("stream-gateway-2"), Some(2));
        assert_eq!(ordinal_from_hostname("localhost"), None);
        let t = "00000000-0000-0000-0000-000000000001";
        let c = "00000000-0000-0000-0000-000000000002";
        let (tt, cc, p) = parse_clip_subject(&format!("wm.cmd.clip.request.{t}.{c}.1")).unwrap();
        assert_eq!(
            (tt.to_string(), cc.to_string(), p),
            (t.into(), c.into(), Some(1))
        );
        assert!(parse_clip_subject(&format!("wm.cmd.clip.request.{t}.{c}")).is_some());
        assert!(parse_clip_subject("wm.cmd.clip.request").is_none());
        assert!(parse_clip_subject(&format!("wm.cmd.clip.request.{t}.{c}.1.x")).is_none());
    }
}
