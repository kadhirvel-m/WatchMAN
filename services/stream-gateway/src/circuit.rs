//! A small circuit breaker (closed → open → half-open) used around
//! external dependencies (Supabase Storage, Postgres).

use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CircuitState {
    Closed,
    Open,
    HalfOpen,
}

#[derive(Debug)]
pub struct CircuitBreaker {
    failure_threshold: u32,
    base_cooldown: Duration,
    max_cooldown: Duration,
    consecutive_failures: u32,
    cooldown: Duration,
    opened_at: Option<Instant>,
    half_open_in_flight: bool,
}

impl CircuitBreaker {
    pub fn new(failure_threshold: u32, base_cooldown: Duration, max_cooldown: Duration) -> Self {
        Self {
            failure_threshold: failure_threshold.max(1),
            base_cooldown,
            max_cooldown,
            consecutive_failures: 0,
            cooldown: base_cooldown,
            opened_at: None,
            half_open_in_flight: false,
        }
    }

    pub fn state_at(&self, now: Instant) -> CircuitState {
        match self.opened_at {
            None => CircuitState::Closed,
            Some(t) if now.duration_since(t) >= self.cooldown => CircuitState::HalfOpen,
            Some(_) => CircuitState::Open,
        }
    }

    pub fn state(&self) -> CircuitState {
        self.state_at(Instant::now())
    }

    /// Ask permission to perform a call.
    pub fn try_acquire_at(&mut self, now: Instant) -> bool {
        match self.state_at(now) {
            CircuitState::Closed => true,
            CircuitState::Open => false,
            CircuitState::HalfOpen => {
                if self.half_open_in_flight {
                    false
                } else {
                    self.half_open_in_flight = true;
                    true
                }
            }
        }
    }

    pub fn try_acquire(&mut self) -> bool {
        self.try_acquire_at(Instant::now())
    }

    pub fn on_success(&mut self) {
        self.consecutive_failures = 0;
        self.cooldown = self.base_cooldown;
        self.opened_at = None;
        self.half_open_in_flight = false;
    }

    pub fn on_failure_at(&mut self, now: Instant) {
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        let was_half_open = self.half_open_in_flight;
        self.half_open_in_flight = false;
        if was_half_open {
            self.cooldown = (self.cooldown * 2).min(self.max_cooldown);
            self.opened_at = Some(now);
        } else if self.consecutive_failures >= self.failure_threshold {
            self.opened_at = Some(now);
        }
    }

    pub fn on_failure(&mut self) {
        self.on_failure_at(Instant::now());
    }

    /// Time until the breaker lets a trial call through.
    pub fn remaining_at(&self, now: Instant) -> Duration {
        match self.opened_at {
            Some(t) => self.cooldown.saturating_sub(now.duration_since(t)),
            None => Duration::ZERO,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_after_threshold_and_half_opens_after_cooldown() {
        let mut cb = CircuitBreaker::new(3, Duration::from_secs(10), Duration::from_secs(60));
        let t0 = Instant::now();
        for _ in 0..2 {
            assert!(cb.try_acquire_at(t0));
            cb.on_failure_at(t0);
        }
        assert_eq!(cb.state_at(t0), CircuitState::Closed);
        assert!(cb.try_acquire_at(t0));
        cb.on_failure_at(t0);
        assert_eq!(cb.state_at(t0), CircuitState::Open);
        assert!(!cb.try_acquire_at(t0 + Duration::from_secs(5)));
        let t1 = t0 + Duration::from_secs(10);
        assert_eq!(cb.state_at(t1), CircuitState::HalfOpen);
        assert!(cb.try_acquire_at(t1));
        assert!(!cb.try_acquire_at(t1), "only one trial in half-open");
        cb.on_failure_at(t1);
        assert_eq!(
            cb.state_at(t1 + Duration::from_secs(10)),
            CircuitState::Open
        );
        assert_eq!(cb.remaining_at(t1), Duration::from_secs(20));
        let t2 = t1 + Duration::from_secs(20);
        assert!(cb.try_acquire_at(t2));
        cb.on_success();
        assert_eq!(cb.state_at(t2), CircuitState::Closed);
    }
}
