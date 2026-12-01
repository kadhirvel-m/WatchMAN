//! Bounded on-disk spool for outbound messages while NATS is down (P04).
//!
//! One file per message (`<seq>.msg`, JSON), written atomically
//! (tmp + fsync + rename). When the byte budget is exceeded the oldest
//! messages are dropped (and counted). Replay is strictly FIFO.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpooledMessage {
    pub subject: String,
    pub msg_id: Option<String>,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    /// UTF-8 JSON payload.
    pub payload: String,
}

#[derive(Debug, thiserror::Error)]
pub enum SpoolError {
    #[error("spool io: {0}")]
    Io(#[from] std::io::Error),
    #[error("spool encode: {0}")]
    Encode(#[from] serde_json::Error),
    #[error("message larger than spool capacity")]
    TooLarge,
}

#[derive(Debug)]
struct Entry {
    seq: u64,
    bytes: u64,
}

#[derive(Debug)]
pub struct Spool {
    dir: PathBuf,
    max_bytes: u64,
    entries: VecDeque<Entry>,
    total_bytes: u64,
    next_seq: u64,
    dropped: u64,
}

impl Spool {
    pub fn open(dir: &Path, max_bytes: u64) -> Result<Self, SpoolError> {
        fs::create_dir_all(dir)?;
        let mut entries = Vec::new();
        for e in fs::read_dir(dir)? {
            let e = e?;
            let name = e.file_name();
            let Some(name) = name.to_str() else { continue };
            if let Some(seq) = name
                .strip_suffix(".msg")
                .and_then(|s| s.parse::<u64>().ok())
            {
                entries.push(Entry {
                    seq,
                    bytes: e.metadata()?.len(),
                });
            } else if name.ends_with(".tmp") {
                let _ = fs::remove_file(e.path());
            }
        }
        entries.sort_by_key(|e| e.seq);
        let total_bytes = entries.iter().map(|e| e.bytes).sum();
        let next_seq = entries.last().map_or(0, |e| e.seq + 1);
        Ok(Self {
            dir: dir.to_path_buf(),
            max_bytes: max_bytes.max(1),
            entries: entries.into(),
            total_bytes,
            next_seq,
            dropped: 0,
        })
    }

    fn path(&self, seq: u64) -> PathBuf {
        self.dir.join(format!("{seq:020}.msg"))
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
    pub fn bytes(&self) -> u64 {
        self.total_bytes
    }
    pub fn dropped(&self) -> u64 {
        self.dropped
    }

    /// Append; returns the number of old messages dropped to make room.
    pub fn push(&mut self, msg: &SpooledMessage) -> Result<u64, SpoolError> {
        let data = serde_json::to_vec(msg)?;
        let size = data.len() as u64;
        if size > self.max_bytes {
            return Err(SpoolError::TooLarge);
        }
        let mut dropped = 0;
        while self.total_bytes + size > self.max_bytes {
            match self.entries.pop_front() {
                Some(old) => {
                    let _ = fs::remove_file(self.path(old.seq));
                    self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
                    dropped += 1;
                }
                None => break,
            }
        }
        self.dropped += dropped;
        let seq = self.next_seq;
        self.next_seq += 1;
        let final_path = self.path(seq);
        let tmp = final_path.with_extension("tmp");
        {
            let mut f = fs::File::create(&tmp)?;
            f.write_all(&data)?;
            f.sync_all()?;
        }
        fs::rename(&tmp, &final_path)?;
        self.entries.push_back(Entry { seq, bytes: size });
        self.total_bytes += size;
        Ok(dropped)
    }

    /// Oldest messages first (up to `n`), with their sequence numbers.
    pub fn peek(&self, n: usize) -> Vec<(u64, SpooledMessage)> {
        let mut out = Vec::new();
        for e in self.entries.iter().take(n) {
            match fs::read(self.path(e.seq))
                .ok()
                .and_then(|d| serde_json::from_slice::<SpooledMessage>(&d).ok())
            {
                Some(m) => out.push((e.seq, m)),
                None => {
                    // corrupt entry: surface as an empty message so the
                    // caller acks (removes) it
                    out.push((
                        e.seq,
                        SpooledMessage {
                            subject: String::new(),
                            msg_id: None,
                            headers: vec![],
                            payload: String::new(),
                        },
                    ));
                }
            }
        }
        out
    }

    /// Remove a delivered message (must be the oldest for FIFO).
    pub fn ack(&mut self, seq: u64) {
        if let Some(pos) = self.entries.iter().position(|e| e.seq == seq)
            && let Some(e) = self.entries.remove(pos)
        {
            let _ = fs::remove_file(self.path(e.seq));
            self.total_bytes = self.total_bytes.saturating_sub(e.bytes);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(i: usize) -> SpooledMessage {
        SpooledMessage {
            subject: format!("wm.health.camera.t{i}"),
            msg_id: Some(format!("id-{i}")),
            headers: vec![("traceparent".into(), "00-abc-def-01".into())],
            payload: format!("{{\"i\":{i}}}"),
        }
    }

    #[test]
    fn test_P04_spool_persists_and_replays_fifo_across_restart() {
        let dir = tempfile::tempdir().unwrap();
        {
            let mut s = Spool::open(dir.path(), 1 << 20).unwrap();
            for i in 0..3 {
                s.push(&msg(i)).unwrap();
            }
            assert_eq!(s.len(), 3);
        }
        let mut s = Spool::open(dir.path(), 1 << 20).unwrap();
        let batch = s.peek(10);
        assert_eq!(
            batch
                .iter()
                .map(|(_, m)| m.msg_id.clone().unwrap())
                .collect::<Vec<_>>(),
            vec!["id-0", "id-1", "id-2"]
        );
        assert_eq!(batch[0].1, msg(0));
        s.ack(batch[0].0);
        assert_eq!(s.len(), 2);
        s.push(&msg(9)).unwrap();
        let ids: Vec<_> = s
            .peek(10)
            .into_iter()
            .map(|(_, m)| m.msg_id.unwrap())
            .collect();
        assert_eq!(ids, vec!["id-1", "id-2", "id-9"]);
    }

    #[test]
    fn test_P04_spool_is_bounded_and_drops_oldest() {
        let dir = tempfile::tempdir().unwrap();
        let one = serde_json::to_vec(&msg(0)).unwrap().len() as u64;
        let mut s = Spool::open(dir.path(), one * 3 + 2).unwrap();
        let mut dropped = 0;
        for i in 0..5 {
            dropped += s.push(&msg(i)).unwrap();
        }
        assert_eq!(dropped, 2);
        assert_eq!(s.dropped(), 2);
        assert_eq!(s.len(), 3);
        assert!(s.bytes() <= one * 3 + 2);
        let ids: Vec<_> = s
            .peek(10)
            .into_iter()
            .map(|(_, m)| m.msg_id.unwrap())
            .collect();
        assert_eq!(ids, vec!["id-2", "id-3", "id-4"]);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    }

    #[test]
    fn spool_rejects_oversized_message() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = Spool::open(dir.path(), 10).unwrap();
        assert!(matches!(s.push(&msg(0)), Err(SpoolError::TooLarge)));
    }
}
