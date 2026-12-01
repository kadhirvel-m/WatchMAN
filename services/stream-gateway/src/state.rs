//! Per-camera connection state machine (V01, V02, V03, V04, V09).
//!
//! Pure logic, no I/O: the supervisor feeds [`Event`]s and executes the
//! returned [`Decision`]. This makes every transition unit-testable.

use crate::backoff::Backoff;
use serde::Serialize;
use std::fmt;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CameraState {
    Connecting,
    Online,
    Degraded,
    Offline,
    AuthFailed,
    Unreachable,
    /// Disabled in config; no connection attempts.
    Disabled,
}

impl CameraState {
    pub const ALL: [CameraState; 7] = [
        Self::Connecting,
        Self::Online,
        Self::Degraded,
        Self::Offline,
        Self::AuthFailed,
        Self::Unreachable,
        Self::Disabled,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Connecting => "connecting",
            Self::Online => "online",
            Self::Degraded => "degraded",
            Self::Offline => "offline",
            Self::AuthFailed => "auth_failed",
            Self::Unreachable => "unreachable",
            Self::Disabled => "disabled",
        }
    }

    /// Mapping onto the `health.camera` contract enum
    /// (`online|degraded|offline|tampered|auth_failed|unreachable`).
    pub fn contract_status(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Degraded => "degraded",
            Self::AuthFailed => "auth_failed",
            Self::Unreachable => "unreachable",
            Self::Connecting | Self::Offline | Self::Disabled => "offline",
        }
    }
}

impl fmt::Display for CameraState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Why a pipeline attempt ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    /// RTSP 401/403 – wrong password or locked account.
    Auth,
    /// TCP refused / timeout / DNS / no route.
    Unreachable,
    /// RTSP 453 Not Enough Bandwidth / 503 – DVR session limit.
    Overloaded,
    /// RTSP 404 / bad channel.
    NotFound,
    /// Upstream ended the stream (EOF).
    StreamEnded,
    /// No frames for the stall timeout.
    Stalled,
    /// Identical frames / PTS not advancing.
    Frozen,
    /// Unsupported codec or a protocol/decoder error.
    Protocol,
    /// Local problem (ffmpeg missing, disk error).
    Internal,
}

impl FailureKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auth => "auth",
            Self::Unreachable => "unreachable",
            Self::Overloaded => "dvr_connection_limit",
            Self::NotFound => "stream_not_found",
            Self::StreamEnded => "stream_ended",
            Self::Stalled => "stalled",
            Self::Frozen => "frozen",
            Self::Protocol => "protocol_error",
            Self::Internal => "internal_error",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// A connection attempt begins.
    ConnectStarted,
    /// First frame/segment received.
    StreamUp,
    /// The attempt failed; `uptime` is how long the stream had been up.
    Failure {
        kind: FailureKind,
        detail: String,
        uptime: Duration,
    },
    /// Quality problem while still connected (bandwidth, frozen).
    Degraded(String),
    /// Quality problem cleared.
    Recovered,
    /// Camera config changed in the DB.
    ConfigChanged,
    /// Operator pressed reconnect.
    ManualReconnect,
    Disabled,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    /// Keep going.
    Continue,
    /// Start a new attempt after the delay.
    Retry {
        after: Duration,
        substream_only: bool,
    },
    /// V02: do not touch the DVR again until config change / operator.
    StopUntilConfigChange,
    Idle,
}

#[derive(Debug, Clone)]
pub struct Policy {
    pub auth_failure_limit: u32,
    pub unreachable_after: u32,
    pub substream_only_retry: Duration,
    /// A stream that stayed up this long resets the backoff.
    pub stable_after: Duration,
    /// Delay before reconnecting a frozen/stalled stream (first time).
    pub quick_reconnect: Duration,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            auth_failure_limit: 3,
            unreachable_after: 3,
            substream_only_retry: Duration::from_secs(30),
            stable_after: Duration::from_secs(30),
            quick_reconnect: Duration::from_secs(1),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Transition {
    pub from: CameraState,
    pub to: CameraState,
    pub decision: Decision,
}

impl Transition {
    pub fn changed(&self) -> bool {
        self.from != self.to
    }
}

#[derive(Debug)]
pub struct StateMachine {
    state: CameraState,
    reason: Option<String>,
    consecutive_failures: u32,
    auth_failures: u32,
    substream_only: bool,
    policy: Policy,
}

impl StateMachine {
    pub fn new(policy: Policy) -> Self {
        Self {
            state: CameraState::Connecting,
            reason: None,
            consecutive_failures: 0,
            auth_failures: 0,
            substream_only: false,
            policy,
        }
    }

    pub fn state(&self) -> CameraState {
        self.state
    }
    pub fn reason(&self) -> Option<&str> {
        self.reason.as_deref()
    }
    pub fn consecutive_failures(&self) -> u32 {
        self.consecutive_failures
    }
    pub fn auth_failures(&self) -> u32 {
        self.auth_failures
    }
    pub fn substream_only(&self) -> bool {
        self.substream_only
    }

    fn set(&mut self, to: CameraState, reason: Option<String>) {
        self.state = to;
        self.reason = reason;
    }

    pub fn on_event(&mut self, ev: Event, backoff: &mut Backoff) -> Transition {
        let from = self.state;
        let decision = match ev {
            Event::ConnectStarted => {
                if matches!(self.state, CameraState::Disabled) {
                    self.set(CameraState::Connecting, None);
                }
                Decision::Continue
            }
            Event::StreamUp => {
                self.consecutive_failures = 0;
                self.auth_failures = 0;
                if self.substream_only {
                    // V03: still limited – report degraded but serve frames.
                    self.set(
                        CameraState::Degraded,
                        Some("dvr_connection_limit_substream_only".into()),
                    );
                } else {
                    self.set(CameraState::Online, None);
                }
                Decision::Continue
            }
            Event::Failure {
                kind,
                detail,
                uptime,
            } => {
                if uptime >= self.policy.stable_after {
                    backoff.reset();
                    self.consecutive_failures = 0;
                }
                self.consecutive_failures = self.consecutive_failures.saturating_add(1);
                let reason = if detail.is_empty() {
                    kind.as_str().to_owned()
                } else {
                    format!("{}: {}", kind.as_str(), truncate(&detail, 200))
                };
                match kind {
                    FailureKind::Auth => {
                        self.auth_failures = self.auth_failures.saturating_add(1);
                        self.set(CameraState::AuthFailed, Some(reason));
                        if self.auth_failures >= self.policy.auth_failure_limit {
                            Decision::StopUntilConfigChange
                        } else {
                            Decision::Retry {
                                after: backoff.next_delay(),
                                substream_only: self.substream_only,
                            }
                        }
                    }
                    FailureKind::Overloaded => {
                        self.substream_only = true;
                        self.set(CameraState::Degraded, Some(reason));
                        Decision::Retry {
                            after: self.policy.substream_only_retry,
                            substream_only: true,
                        }
                    }
                    FailureKind::Frozen | FailureKind::Stalled => {
                        let to = if self.consecutive_failures >= self.policy.unreachable_after
                            && kind == FailureKind::Stalled
                        {
                            CameraState::Offline
                        } else {
                            CameraState::Degraded
                        };
                        self.set(to, Some(reason));
                        let after = if self.consecutive_failures <= 1 {
                            self.policy.quick_reconnect
                        } else {
                            backoff.next_delay()
                        };
                        Decision::Retry {
                            after,
                            substream_only: self.substream_only,
                        }
                    }
                    FailureKind::Unreachable
                    | FailureKind::NotFound
                    | FailureKind::StreamEnded
                    | FailureKind::Protocol
                    | FailureKind::Internal => {
                        let to = if self.consecutive_failures >= self.policy.unreachable_after
                            && kind == FailureKind::Unreachable
                        {
                            CameraState::Unreachable
                        } else {
                            CameraState::Offline
                        };
                        self.set(to, Some(reason));
                        Decision::Retry {
                            after: backoff.next_delay(),
                            substream_only: self.substream_only,
                        }
                    }
                }
            }
            Event::Degraded(reason) => {
                if matches!(self.state, CameraState::Online | CameraState::Degraded) {
                    self.set(CameraState::Degraded, Some(reason));
                }
                Decision::Continue
            }
            Event::Recovered => {
                if self.state == CameraState::Degraded && !self.substream_only {
                    self.set(CameraState::Online, None);
                }
                Decision::Continue
            }
            Event::ConfigChanged | Event::ManualReconnect => {
                self.consecutive_failures = 0;
                self.auth_failures = 0;
                self.substream_only = false;
                backoff.reset();
                self.set(CameraState::Connecting, None);
                Decision::Retry {
                    after: Duration::ZERO,
                    substream_only: false,
                }
            }
            Event::Disabled => {
                self.set(CameraState::Disabled, Some("disabled_in_config".into()));
                Decision::Idle
            }
        };
        Transition {
            from,
            to: self.state,
            decision,
        }
    }
}

fn truncate(s: &str, max: usize) -> &str {
    match s.char_indices().nth(max) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backoff::BackoffPolicy;

    fn bo() -> Backoff {
        Backoff::with_seed(
            BackoffPolicy {
                jitter: 0.0,
                ..Default::default()
            },
            7,
        )
    }

    fn fail(kind: FailureKind) -> Event {
        Event::Failure {
            kind,
            detail: String::new(),
            uptime: Duration::ZERO,
        }
    }

    #[test]
    fn test_V02_auth_failure_stops_retrying_after_three() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        let t1 = sm.on_event(fail(FailureKind::Auth), &mut b);
        assert_eq!(t1.to, CameraState::AuthFailed);
        assert!(matches!(t1.decision, Decision::Retry { .. }));
        let t2 = sm.on_event(fail(FailureKind::Auth), &mut b);
        assert!(matches!(t2.decision, Decision::Retry { .. }));
        let t3 = sm.on_event(fail(FailureKind::Auth), &mut b);
        assert_eq!(t3.decision, Decision::StopUntilConfigChange);
        assert_eq!(sm.auth_failures(), 3);
    }

    #[test]
    fn test_V02_config_change_resumes_after_auth_stop() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        for _ in 0..3 {
            sm.on_event(fail(FailureKind::Auth), &mut b);
        }
        let t = sm.on_event(Event::ConfigChanged, &mut b);
        assert_eq!(t.to, CameraState::Connecting);
        assert_eq!(
            t.decision,
            Decision::Retry {
                after: Duration::ZERO,
                substream_only: false
            }
        );
        assert_eq!(sm.auth_failures(), 0);
    }

    #[test]
    fn test_V01_unreachable_after_three_failures_with_growing_backoff() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        let mut delays = vec![];
        let mut states = vec![];
        for _ in 0..4 {
            let t = sm.on_event(fail(FailureKind::Unreachable), &mut b);
            states.push(t.to);
            if let Decision::Retry { after, .. } = t.decision {
                delays.push(after.as_secs());
            }
        }
        assert_eq!(
            states,
            vec![
                CameraState::Offline,
                CameraState::Offline,
                CameraState::Unreachable,
                CameraState::Unreachable
            ]
        );
        assert_eq!(delays, vec![1, 2, 4, 8]);
    }

    #[test]
    fn test_V01_stream_up_resets_counters() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        sm.on_event(fail(FailureKind::Unreachable), &mut b);
        let t = sm.on_event(Event::StreamUp, &mut b);
        assert_eq!(t.to, CameraState::Online);
        assert_eq!(sm.consecutive_failures(), 0);
    }

    #[test]
    fn stable_stream_resets_backoff_on_next_failure() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        for _ in 0..5 {
            sm.on_event(fail(FailureKind::StreamEnded), &mut b);
        }
        sm.on_event(Event::StreamUp, &mut b);
        let t = sm.on_event(
            Event::Failure {
                kind: FailureKind::StreamEnded,
                detail: "eof".into(),
                uptime: Duration::from_secs(600),
            },
            &mut b,
        );
        assert_eq!(
            t.decision,
            Decision::Retry {
                after: Duration::from_secs(1),
                substream_only: false
            }
        );
        assert_eq!(sm.reason(), Some("stream_ended: eof"));
    }

    #[test]
    fn test_V03_connection_limit_switches_to_substream_only_and_retries_in_30s() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        let t = sm.on_event(fail(FailureKind::Overloaded), &mut b);
        assert_eq!(t.to, CameraState::Degraded);
        assert_eq!(
            t.decision,
            Decision::Retry {
                after: Duration::from_secs(30),
                substream_only: true
            }
        );
        let up = sm.on_event(Event::StreamUp, &mut b);
        assert_eq!(up.to, CameraState::Degraded, "still limited");
        assert!(sm.substream_only());
        sm.on_event(Event::ManualReconnect, &mut b);
        assert!(!sm.substream_only());
    }

    #[test]
    fn test_V04_frozen_stream_is_degraded_and_reconnects_quickly() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        sm.on_event(Event::StreamUp, &mut b);
        let t = sm.on_event(fail(FailureKind::Frozen), &mut b);
        assert_eq!(t.to, CameraState::Degraded);
        assert_eq!(
            t.decision,
            Decision::Retry {
                after: Duration::from_secs(1),
                substream_only: false
            }
        );
    }

    #[test]
    fn test_V09_degraded_and_recovered_events() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        sm.on_event(Event::StreamUp, &mut b);
        let t = sm.on_event(Event::Degraded("low_bandwidth".into()), &mut b);
        assert_eq!(t.to, CameraState::Degraded);
        assert_eq!(sm.reason(), Some("low_bandwidth"));
        let t = sm.on_event(Event::Recovered, &mut b);
        assert_eq!(t.to, CameraState::Online);
    }

    #[test]
    fn degraded_ignored_when_not_connected() {
        let mut sm = StateMachine::new(Policy::default());
        let mut b = bo();
        sm.on_event(fail(FailureKind::Unreachable), &mut b);
        let t = sm.on_event(Event::Degraded("x".into()), &mut b);
        assert_eq!(t.to, CameraState::Offline);
    }

    #[test]
    fn contract_status_mapping() {
        assert_eq!(CameraState::Connecting.contract_status(), "offline");
        assert_eq!(CameraState::AuthFailed.contract_status(), "auth_failed");
        assert_eq!(CameraState::Unreachable.contract_status(), "unreachable");
    }
}
