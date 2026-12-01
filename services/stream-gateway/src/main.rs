//! WatchMAN stream-gateway binary.

use stream_gateway::app::{Deps, start};
use stream_gateway::config::Config;

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let cfg = match Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            // logging is not initialised yet; emit one JSON line
            eprintln!(
                "{}",
                serde_json::json!({"level":"error","service":"stream-gateway","msg":format!("configuration error: {e}")})
            );
            return std::process::ExitCode::from(2);
        }
    };
    let _telemetry = match stream_gateway::telemetry::init(&cfg) {
        Ok(g) => g,
        Err(e) => {
            eprintln!("telemetry init failed: {e}");
            return std::process::ExitCode::from(2);
        }
    };
    tracing::info!(version = env!("CARGO_PKG_VERSION"), environment = %cfg.environment, "starting stream-gateway");

    let deps = match Deps::from_config(&cfg).await {
        Ok(d) => d,
        Err(e) => {
            tracing::error!(error = %format!("{e:#}"), "dependency initialisation failed");
            return std::process::ExitCode::from(1);
        }
    };
    let running = match start(cfg, deps).await {
        Ok(r) => r,
        Err(e) => {
            tracing::error!(error = %format!("{e:#}"), "startup failed");
            return std::process::ExitCode::from(1);
        }
    };
    shutdown_signal().await;
    running.shutdown().await;
    std::process::ExitCode::SUCCESS
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        () = ctrl_c => {},
        () = term => {},
    }
}
