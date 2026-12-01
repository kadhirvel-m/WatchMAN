//! Exponential backoff with bounded jitter (V01: 1s → 2s → … → 60s cap).

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct BackoffPolicy {
    pub initial: Duration,
    pub max: Duration,
    pub multiplier: f64,
    /// Relative jitter, e.g. 0.2 = ±20 %. The result never exceeds `max`.
    pub jitter: f64,
}

impl Default for BackoffPolicy {
    fn default() -> Self {
        Self {
            initial: Duration::from_secs(1),
            max: Duration::from_secs(60),
            multiplier: 2.0,
            jitter: 0.2,
        }
    }
}

#[derive(Debug)]
pub struct Backoff {
    policy: BackoffPolicy,
    attempt: u32,
    rng: StdRng,
}

impl Backoff {
    pub fn new(policy: BackoffPolicy) -> Self {
        Self {
            policy,
            attempt: 0,
            rng: StdRng::from_os_rng(),
        }
    }

    /// Deterministic constructor for tests.
    pub fn with_seed(policy: BackoffPolicy, seed: u64) -> Self {
        Self {
            policy,
            attempt: 0,
            rng: StdRng::seed_from_u64(seed),
        }
    }

    pub fn attempt(&self) -> u32 {
        self.attempt
    }

    pub fn reset(&mut self) {
        self.attempt = 0;
    }

    /// Un-jittered delay for the given attempt number.
    pub fn base_delay(&self, attempt: u32) -> Duration {
        let exp = self.policy.multiplier.powi(attempt.min(32) as i32);
        let secs = (self.policy.initial.as_secs_f64() * exp).min(self.policy.max.as_secs_f64());
        Duration::from_secs_f64(secs)
    }

    /// Next delay; advances the attempt counter.
    pub fn next_delay(&mut self) -> Duration {
        let base = self.base_delay(self.attempt);
        self.attempt = self.attempt.saturating_add(1);
        let j = self.policy.jitter.clamp(0.0, 1.0);
        let factor = if j > 0.0 {
            1.0 + self.rng.random_range(-j..=j)
        } else {
            1.0
        };
        let secs = (base.as_secs_f64() * factor)
            .min(self.policy.max.as_secs_f64())
            .max(0.0);
        Duration::from_secs_f64(secs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_V01_backoff_doubles_and_caps_at_60s() {
        let b = Backoff::with_seed(BackoffPolicy::default(), 1);
        let secs: Vec<u64> = (0..9).map(|a| b.base_delay(a).as_secs()).collect();
        assert_eq!(secs, vec![1, 2, 4, 8, 16, 32, 60, 60, 60]);
    }

    #[test]
    fn test_V01_jitter_is_bounded_and_never_exceeds_cap() {
        let mut b = Backoff::with_seed(BackoffPolicy::default(), 42);
        for attempt in 0..50u32 {
            let base = b.base_delay(attempt).as_secs_f64();
            let d = b.next_delay().as_secs_f64();
            assert!(d <= 60.0 + 1e-9, "attempt {attempt}: {d}");
            assert!(
                d >= base * 0.8 - 1e-9,
                "attempt {attempt}: {d} < 0.8*{base}"
            );
            assert!(d <= base * 1.2 + 1e-9);
        }
    }

    #[test]
    fn jitter_spreads_values() {
        let mut a = Backoff::with_seed(BackoffPolicy::default(), 1);
        let mut b = Backoff::with_seed(BackoffPolicy::default(), 2);
        let va: Vec<_> = (0..5).map(|_| a.next_delay()).collect();
        let vb: Vec<_> = (0..5).map(|_| b.next_delay()).collect();
        assert_ne!(va, vb);
    }

    #[test]
    fn reset_restarts_sequence() {
        let mut b = Backoff::with_seed(
            BackoffPolicy {
                jitter: 0.0,
                ..Default::default()
            },
            0,
        );
        b.next_delay();
        b.next_delay();
        assert_eq!(b.next_delay(), Duration::from_secs(4));
        b.reset();
        assert_eq!(b.next_delay(), Duration::from_secs(1));
    }
}
