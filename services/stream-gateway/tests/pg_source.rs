//! Registry SQL contract test against the real Supabase migrations.
//! Runs only when `WM_TEST_DATABASE_URL` is set (see
//! `scripts/pg_contract_test.sh`, which provisions a throw-away cluster).

use stream_gateway::camera::{StreamQuality, Vendor};
use stream_gateway::rtsp_url::build_rtsp_url;
use stream_gateway::secret::Secret;
use stream_gateway::source::{CameraSource, PgSource};
use uuid::Uuid;

#[tokio::test]
async fn pg_source_reads_cameras_with_decrypted_credentials() {
    let Ok(url) = std::env::var("WM_TEST_DATABASE_URL") else {
        eprintln!("WM_TEST_DATABASE_URL not set; skipping (run scripts/pg_contract_test.sh)");
        return;
    };
    let kek = std::env::var("WM_TEST_SECRETS_KEK").ok().map(Secret::new);
    let src = PgSource::connect(&Secret::new(url), 2, kek).await.unwrap();
    assert!(src.ping().await);
    let all = src.load(None).await.unwrap();
    assert!(all.invalid.is_empty(), "{:?}", all.invalid);
    assert_eq!(all.cameras.len(), 3);

    let dvr = all
        .cameras
        .iter()
        .find(|c| c.id == Uuid::parse_str("40000000-0000-0000-0000-000000000001").unwrap())
        .unwrap();
    assert_eq!(dvr.vendor, Vendor::Dahua, "cpplus maps to dahua");
    assert_eq!(
        (dvr.channel, dvr.analysis_fps, dvr.record_main),
        (3, 3, true)
    );
    assert_eq!(dvr.recorder_max_sessions, Some(4));
    assert!(dvr.enabled);
    assert_eq!(
        build_rtsp_url(dvr, StreamQuality::Sub).unwrap().expose(),
        "rtsp://admin:p%40ss%3Aw0rd@10.8.0.5:554/cam/realmonitor?channel=3&subtype=1"
    );

    let ip = all.cameras.iter().find(|c| c.name == "IP cam").unwrap();
    assert_eq!(ip.vendor, Vendor::Generic);
    assert_eq!(
        build_rtsp_url(ip, StreamQuality::Sub).unwrap().expose(),
        "rtsp://viewer:x%20y@10.8.0.9:8554/sub"
    );

    let paused = all
        .cameras
        .iter()
        .find(|c| c.name == "Paused tenant cam")
        .unwrap();
    assert!(!paused.enabled, "paused tenant must not be streamed");

    // tenant scoping
    let a = src
        .load(Some(
            Uuid::parse_str("10000000-0000-0000-0000-000000000001").unwrap(),
        ))
        .await
        .unwrap();
    assert_eq!(a.cameras.len(), 2);
}
