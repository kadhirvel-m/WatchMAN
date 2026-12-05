//! WatchMAN stream-gateway library crate (the binary is a thin wrapper).
// Test names carry failure-mode IDs (e.g. test_V02_...) per the brief.
#![cfg_attr(test, allow(non_snake_case))]

pub mod app;
pub mod backoff;
pub mod bandwidth;
pub mod bus;
pub mod camera;
pub mod circuit;
pub mod clips;
pub mod config;
pub mod dest_guard;
pub mod deterrence;
pub mod disk;
pub mod emergency;
pub mod escrow;
pub mod ext_metrics;
pub mod fmp4;
pub mod hls;
pub mod http;
pub mod live;
pub mod media;
pub mod media_http;
pub mod media_token;
pub mod metrics;
pub mod nats;
pub mod playback;
pub mod recorder;
pub mod registry;
pub mod rtsp_url;
pub mod runtime;
pub mod secret;
pub mod segments;
pub mod shard;
pub mod source;
pub mod spool;
pub mod state;
pub mod storage;
pub mod stream_state;
pub mod supervisor;
pub mod telemetry;
