//! Vendor recorder APIs: Hikvision/Prama ISAPI, Dahua/CP Plus CGI and ONVIF
//! (Device + Profile G recording search). Parsers are pure and tested with
//! recorded fixtures; fetchers go through [`RecorderHttp`] (auth + V02).

use super::client::{RecError, RecorderHttp};
use super::xml;
use super::{DiskInfo, DiskStatus, DvrClock, RecSpan};
use chrono::{DateTime, NaiveDate, NaiveDateTime, TimeZone, Utc};
use reqwest::Method;

// --------------------------------------------------------------------------
// Hikvision / Prama ISAPI
// --------------------------------------------------------------------------

pub fn hik_parse_storage(body: &str) -> Result<Vec<DiskInfo>, RecError> {
    if !body.contains("hddList") && !body.contains("storage") {
        return Err(RecError::Parse("no storage document".into()));
    }
    Ok(xml::blocks(body, "hdd")
        .into_iter()
        .map(|h| {
            let mb = |n: &str| {
                xml::text(h, n)
                    .and_then(|v| v.parse::<u64>().ok())
                    .map(|v| v * 1024 * 1024)
            };
            let status = xml::text(h, "status").unwrap_or_default();
            DiskInfo {
                id: xml::text(h, "id").unwrap_or_default(),
                status: match status.to_ascii_lowercase().as_str() {
                    "ok" | "idle" | "normal" => DiskStatus::Ok,
                    "unformatted" | "unrecordhostformatted" => DiskStatus::Unformatted,
                    "notexist" | "offline" | "nodisk" => DiskStatus::Missing,
                    "formating" | "formatting" | "reparing" | "repairing" => {
                        DiskStatus::Maintenance
                    }
                    _ => DiskStatus::Error,
                },
                raw_status: status,
                capacity_bytes: mb("capacity"),
                free_bytes: mb("freeSpace"),
            }
        })
        .collect())
}

/// `<localTime>2026-12-03T10:00:00+05:30</localTime>` -> true DVR instant.
pub fn hik_parse_time(body: &str) -> Result<(DateTime<Utc>, Option<String>), RecError> {
    let t = xml::text(body, "localTime").ok_or_else(|| RecError::Parse("no localTime".into()))?;
    let dt =
        DateTime::parse_from_rfc3339(&t).map_err(|e| RecError::Parse(format!("localTime: {e}")))?;
    Ok((dt.with_timezone(&Utc), xml::text(body, "timeMode")))
}

pub fn hik_parse_device(body: &str) -> (Option<String>, Option<String>) {
    (
        xml::text(body, "model"),
        xml::text(body, "firmwareVersion").map(|v| match xml::text(body, "firmwareReleasedDate") {
            Some(d) => format!("{v} {d}"),
            None => v,
        }),
    )
}

/// ISAPI track id for a channel: `<channel>01` main, `<channel>02` sub.
pub fn hik_track(channel: u32) -> u32 {
    channel * 100 + 1
}

pub fn hik_search_body(
    search_id: &str,
    tracks: &[u32],
    from: NaiveDateTime,
    to: NaiveDateTime,
    position: usize,
    max: usize,
) -> String {
    let tl: String = tracks
        .iter()
        .map(|t| format!("<trackID>{t}</trackID>"))
        .collect();
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><CMSearchDescription><searchID>{}</searchID>\
<trackIDList>{tl}</trackIDList><timeSpanList><timeSpan><startTime>{}</startTime><endTime>{}</endTime></timeSpan></timeSpanList>\
<maxResults>{max}</maxResults><searchResultPostion>{position}</searchResultPostion>\
<metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList></CMSearchDescription>",
        xml::escape(search_id),
        from.format("%Y-%m-%dT%H:%M:%SZ"),
        to.format("%Y-%m-%dT%H:%M:%SZ")
    )
}

/// Parse a CMSearchResult. Returns spans and whether more results exist.
/// `local_times`: the (common) firmware quirk where `...Z` is DVR local time.
pub fn hik_parse_search(
    body: &str,
    clock: &DvrClock,
    local_times: bool,
) -> Result<(Vec<RecSpan>, bool), RecError> {
    let status = xml::text(body, "responseStatusStrg").unwrap_or_default();
    if status.eq_ignore_ascii_case("NO MATCHES") {
        return Ok((Vec::new(), false));
    }
    if !body.contains("CMSearchResult") {
        return Err(RecError::Parse("not a CMSearchResult".into()));
    }
    let more = status.eq_ignore_ascii_case("MORE");
    let mut out = Vec::new();
    for item in xml::blocks(body, "searchMatchItem") {
        let track: u32 = xml::text(item, "trackID")
            .and_then(|t| t.parse().ok())
            .unwrap_or(101);
        let (Some(s), Some(e)) = (xml::text(item, "startTime"), xml::text(item, "endTime")) else {
            continue;
        };
        let conv = |v: &str| -> Option<DateTime<Utc>> {
            if local_times {
                let naive =
                    NaiveDateTime::parse_from_str(v.trim_end_matches('Z'), "%Y-%m-%dT%H:%M:%S")
                        .ok()?;
                Some(clock.from_dvr_local(naive))
            } else {
                let t = DateTime::parse_from_rfc3339(v).ok()?.with_timezone(&Utc);
                Some(clock.from_dvr_utc(t))
            }
        };
        if let (Some(start), Some(end)) = (conv(&s), conv(&e))
            && end > start
        {
            out.push(RecSpan {
                channel: track / 100,
                start,
                end,
            });
        }
    }
    Ok((out, more))
}

pub async fn hik_search(
    http: &RecorderHttp,
    clock: &DvrClock,
    channels: &[u32],
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    local_times: bool,
) -> Result<Vec<RecSpan>, RecError> {
    let tracks: Vec<u32> = channels.iter().map(|c| hik_track(*c)).collect();
    let (f, t) = if local_times {
        (clock.to_dvr_local(from), clock.to_dvr_local(to))
    } else {
        (
            clock.to_dvr_utc(from).naive_utc(),
            clock.to_dvr_utc(to).naive_utc(),
        )
    };
    let search_id = uuid::Uuid::new_v4().to_string().to_uppercase();
    let mut out = Vec::new();
    let mut pos = 0;
    for _page in 0..10 {
        let body = hik_search_body(&search_id, &tracks, f, t, pos, 200);
        let r = http
            .request(
                Method::POST,
                "/ISAPI/ContentMgmt/search",
                Some(("application/xml", &body)),
            )
            .await?;
        check_status(r.status)?;
        let (spans, more) = hik_parse_search(&r.body, clock, local_times)?;
        pos += spans.len();
        let empty = spans.is_empty();
        out.extend(spans);
        if !more || empty {
            break;
        }
    }
    Ok(out)
}

// --------------------------------------------------------------------------
// Dahua / CP Plus CGI
// --------------------------------------------------------------------------

/// `key=value` lines (Dahua CGI text responses).
pub fn kv_lines(body: &str) -> Vec<(String, String)> {
    body.lines()
        .filter_map(|l| {
            let (k, v) = l.split_once('=')?;
            Some((k.trim().to_owned(), v.trim().to_owned()))
        })
        .collect()
}

pub fn dahua_parse_storage(body: &str) -> Result<Vec<DiskInfo>, RecError> {
    let kv = kv_lines(body);
    if kv.is_empty() {
        return Err(RecError::Parse("empty storage response".into()));
    }
    // list.info[0].Detail[0].TotalBytes=..., .UsedBytes, .IsError, list.info[0].State=Success
    let mut disks: std::collections::BTreeMap<String, (DiskInfo, u64)> = Default::default();
    for (k, v) in &kv {
        let Some(rest) = k.strip_prefix("list.info[") else {
            continue;
        };
        let Some((idx, field)) = rest.split_once("].") else {
            continue;
        };
        let (d, used) = disks.entry(idx.to_owned()).or_insert_with(|| {
            (
                DiskInfo {
                    id: idx.to_owned(),
                    status: DiskStatus::Ok,
                    raw_status: String::new(),
                    capacity_bytes: None,
                    free_bytes: None,
                },
                0,
            )
        });
        let num = v.parse::<f64>().ok().map_or(0, |x| x as u64);
        if field.ends_with("TotalBytes") {
            d.capacity_bytes = Some(d.capacity_bytes.unwrap_or(0) + num);
        } else if field.ends_with("UsedBytes") {
            *used += num;
        } else if field.ends_with("IsError") && v.eq_ignore_ascii_case("true") {
            d.status = DiskStatus::Error;
        } else if field == "State" {
            d.raw_status.clone_from(v);
            if !v.eq_ignore_ascii_case("success") && !v.eq_ignore_ascii_case("normal") {
                d.status = DiskStatus::Error;
            }
        }
    }
    Ok(disks
        .into_values()
        .map(|(mut d, used)| {
            d.free_bytes = d.capacity_bytes.map(|t| t.saturating_sub(used));
            d
        })
        .collect())
}

/// `result=2026-12-03 10:00:00` (DVR local time, no zone).
pub fn dahua_parse_time(body: &str, clock: &DvrClock) -> Result<DateTime<Utc>, RecError> {
    let v = kv_lines(body)
        .into_iter()
        .find(|(k, _)| k == "result")
        .map(|(_, v)| v)
        .ok_or_else(|| RecError::Parse("no result".into()))?;
    let naive = NaiveDateTime::parse_from_str(&v, "%Y-%m-%d %H:%M:%S")
        .map_err(|e| RecError::Parse(format!("time: {e}")))?;
    // Interpret with the site zone only (no stored offset): we are measuring it.
    Ok(DvrClock {
        clock_offset_ms: 0,
        ..*clock
    }
    .from_dvr_local(naive))
}

pub fn dahua_parse_find(body: &str, clock: &DvrClock) -> Vec<RecSpan> {
    let kv = kv_lines(body);
    let mut items: std::collections::BTreeMap<String, (Option<String>, Option<String>, u32)> =
        Default::default();
    for (k, v) in kv {
        let Some(rest) = k.strip_prefix("items[") else {
            continue;
        };
        let Some((idx, field)) = rest.split_once("].") else {
            continue;
        };
        let e = items.entry(idx.to_owned()).or_default();
        match field {
            "StartTime" => e.0 = Some(v),
            "EndTime" => e.1 = Some(v),
            "Channel" => e.2 = v.parse().unwrap_or(0),
            _ => {}
        }
    }
    items
        .into_values()
        .filter_map(|(s, e, ch)| {
            let p = |v: &str| NaiveDateTime::parse_from_str(v, "%Y-%m-%d %H:%M:%S").ok();
            let start = clock.from_dvr_local(p(s.as_deref()?)?);
            let end = clock.from_dvr_local(p(e.as_deref()?)?);
            (end > start).then_some(RecSpan {
                channel: ch,
                start,
                end,
            })
        })
        .collect()
}

fn dahua_ok(r: &super::client::Response) -> Result<(), RecError> {
    check_status(r.status)?;
    if r.body.trim_start().starts_with("Error") {
        return Err(RecError::Parse(r.body.chars().take(80).collect()));
    }
    Ok(())
}

pub async fn dahua_search(
    http: &RecorderHttp,
    clock: &DvrClock,
    channels: &[u32],
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<Vec<RecSpan>, RecError> {
    let r = http
        .get("/cgi-bin/mediaFileFind.cgi?action=factory.create")
        .await?;
    dahua_ok(&r)?;
    let object = kv_lines(&r.body)
        .into_iter()
        .find(|(k, _)| k == "result")
        .map(|(_, v)| v)
        .filter(|v| v.chars().all(|c| c.is_ascii_digit()))
        .ok_or_else(|| RecError::Parse("no finder object".into()))?;
    let fmt = |t: DateTime<Utc>| {
        clock
            .to_dvr_local(t)
            .format("%Y-%m-%d%%20%H:%M:%S")
            .to_string()
    };
    let mut out = Vec::new();
    let mut result = Ok(());
    for ch in channels {
        let find = format!(
            "/cgi-bin/mediaFileFind.cgi?action=findFile&object={object}&condition.Channel={ch}&condition.StartTime={}&condition.EndTime={}&condition.Types[0]=dav",
            fmt(from),
            fmt(to)
        );
        match http.get(&find).await {
            Ok(r) if r.status == 200 && r.body.trim().starts_with("OK") => {}
            // "Error" from findFile = no records for this channel
            Ok(r) if r.status == 200 => continue,
            Ok(r) => {
                result = check_status(r.status);
                break;
            }
            Err(e) => {
                result = Err(e);
                break;
            }
        }
        for _ in 0..20 {
            let r = http
                .get(&format!(
                    "/cgi-bin/mediaFileFind.cgi?action=findNextFile&object={object}&count=100"
                ))
                .await?;
            let spans = dahua_parse_find(&r.body, clock);
            let n = spans.len();
            out.extend(spans.into_iter().map(|mut s| {
                if s.channel == 0 {
                    s.channel = *ch;
                }
                s
            }));
            if n < 100 {
                break;
            }
        }
        let _ = http
            .get(&format!(
                "/cgi-bin/mediaFileFind.cgi?action=close&object={object}"
            ))
            .await;
    }
    let _ = http
        .get(&format!(
            "/cgi-bin/mediaFileFind.cgi?action=destroy&object={object}"
        ))
        .await;
    result.map(|()| out)
}

// --------------------------------------------------------------------------
// ONVIF (Device service + Profile G search service)
// --------------------------------------------------------------------------

pub fn onvif_envelope(header: &str, body: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><s:Envelope xmlns:s=\"http://www.w3.org/2003/05/soap-envelope\" \
xmlns:tds=\"http://www.onvif.org/ver10/device/wsdl\" xmlns:tse=\"http://www.onvif.org/ver10/search/wsdl\" \
xmlns:tt=\"http://www.onvif.org/ver10/schema\"><s:Header>{header}</s:Header><s:Body>{body}</s:Body></s:Envelope>"
    )
}

/// WS-Security UsernameToken with PasswordDigest = b64(sha1(nonce+created+pass)).
pub fn onvif_security(user: &str, pass: &str, nonce: &[u8], created: &str) -> String {
    use base64::Engine as _;
    use sha1::{Digest as _, Sha1};
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut h = Sha1::new();
    h.update(nonce);
    h.update(created.as_bytes());
    h.update(pass.as_bytes());
    let digest = b64.encode(h.finalize());
    format!(
        "<Security s:mustUnderstand=\"1\" xmlns=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd\">\
<UsernameToken><Username>{}</Username><Password Type=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest\">{digest}</Password>\
<Nonce EncodingType=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary\">{}</Nonce>\
<Created xmlns=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd\">{created}</Created></UsernameToken></Security>",
        xml::escape(user),
        b64.encode(nonce)
    )
}

pub fn onvif_parse_datetime(body: &str) -> Result<DateTime<Utc>, RecError> {
    let utc = xml::blocks(body, "UTCDateTime")
        .into_iter()
        .next()
        .ok_or_else(|| RecError::Parse("no UTCDateTime".into()))?;
    let n = |k: &str| -> Option<u32> { xml::text(utc, k)?.parse().ok() };
    let date = NaiveDate::from_ymd_opt(
        xml::text(utc, "Year")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0),
        n("Month").unwrap_or(0),
        n("Day").unwrap_or(0),
    )
    .and_then(|d| d.and_hms_opt(n("Hour")?, n("Minute")?, n("Second")?))
    .ok_or_else(|| RecError::Parse("bad UTCDateTime".into()))?;
    Ok(Utc.from_utc_datetime(&date))
}

pub fn onvif_parse_device(body: &str) -> (Option<String>, Option<String>) {
    (xml::text(body, "Model"), xml::text(body, "FirmwareVersion"))
}

/// Search-service XAddr path from `GetServicesResponse`.
pub fn onvif_search_xaddr(body: &str) -> Option<String> {
    xml::blocks(body, "Service").into_iter().find_map(|s| {
        let ns = xml::text(s, "Namespace")?;
        if ns.contains("/search/wsdl") {
            let x = xml::text(s, "XAddr")?;
            // keep only the path (the host is pinned by our client)
            let path = x
                .split_once("://")
                .map_or(x.as_str(), |(_, r)| r.find('/').map_or("/", |i| &r[i..]));
            Some(path.to_owned())
        } else {
            None
        }
    })
}

/// One ONVIF recording (from `GetRecordingSearchResults`).
#[derive(Debug, Clone, PartialEq)]
pub struct OnvifRecording {
    pub token: String,
    pub source_id: String,
    pub earliest: Option<DateTime<Utc>>,
    pub latest: Option<DateTime<Utc>>,
    pub recording: bool,
}

pub fn onvif_parse_recordings(body: &str, clock: &DvrClock) -> Vec<OnvifRecording> {
    let p = |v: Option<String>| -> Option<DateTime<Utc>> {
        let t = DateTime::parse_from_rfc3339(&v?).ok()?.with_timezone(&Utc);
        Some(clock.from_dvr_utc(t))
    };
    xml::blocks(body, "RecordingInformation")
        .into_iter()
        .map(|r| OnvifRecording {
            token: xml::text(r, "RecordingToken").unwrap_or_default(),
            source_id: xml::text(r, "SourceId").unwrap_or_default(),
            earliest: p(xml::text(r, "EarliestRecording")),
            latest: p(xml::text(r, "LatestRecording")),
            recording: xml::text(r, "RecordingStatus")
                .is_some_and(|s| s.eq_ignore_ascii_case("recording")),
        })
        .collect()
}

pub struct Onvif<'a> {
    pub http: &'a RecorderHttp,
    pub user: &'a str,
    pub pass: &'a str,
}

impl Onvif<'_> {
    async fn call(&self, path: &str, body: &str, auth: bool) -> Result<String, RecError> {
        let header = if auth && !self.user.is_empty() {
            let nonce: [u8; 16] = rand::random();
            let created = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            onvif_security(self.user, self.pass, &nonce, &created)
        } else {
            String::new()
        };
        let env = onvif_envelope(&header, body);
        let r = self
            .http
            .request(
                Method::POST,
                path,
                Some(("application/soap+xml; charset=utf-8", &env)),
            )
            .await?;
        if r.status == 400 || r.status == 500 {
            let b = r.body.to_ascii_lowercase();
            if b.contains("notauthorized") || b.contains("not authorized") {
                return Err(RecError::Auth);
            }
            if b.contains("actionnotsupported") || b.contains("not supported") {
                return Err(RecError::Unsupported);
            }
        }
        check_status(r.status)?;
        Ok(r.body)
    }

    pub async fn system_time(&self) -> Result<DateTime<Utc>, RecError> {
        let b = self
            .call(
                "/onvif/device_service",
                "<tds:GetSystemDateAndTime/>",
                false,
            )
            .await?;
        onvif_parse_datetime(&b)
    }

    pub async fn device_info(&self) -> Result<(Option<String>, Option<String>), RecError> {
        let b = self
            .call("/onvif/device_service", "<tds:GetDeviceInformation/>", true)
            .await?;
        Ok(onvif_parse_device(&b))
    }

    pub async fn recordings(&self, clock: &DvrClock) -> Result<Vec<OnvifRecording>, RecError> {
        let services = self
            .call(
                "/onvif/device_service",
                "<tds:GetServices><tds:IncludeCapability>false</tds:IncludeCapability></tds:GetServices>",
                true,
            )
            .await?;
        let xaddr = onvif_search_xaddr(&services).ok_or(RecError::Unsupported)?;
        let find = self
            .call(
                &xaddr,
                "<tse:FindRecordings><tse:Scope/><tse:MaxMatches>64</tse:MaxMatches><tse:KeepAliveTime>PT10S</tse:KeepAliveTime></tse:FindRecordings>",
                true,
            )
            .await?;
        let token = xml::text(&find, "SearchToken").ok_or(RecError::Unsupported)?;
        let body = format!(
            "<tse:GetRecordingSearchResults><tse:SearchToken>{}</tse:SearchToken><tse:MinResults>1</tse:MinResults><tse:MaxResults>64</tse:MaxResults><tse:WaitTime>PT5S</tse:WaitTime></tse:GetRecordingSearchResults>",
            xml::escape(&token)
        );
        let res = self.call(&xaddr, &body, true).await?;
        Ok(onvif_parse_recordings(&res, clock))
    }
}

pub fn check_status(status: u16) -> Result<(), RecError> {
    match status {
        200..=299 => Ok(()),
        404 | 405 | 501 => Err(RecError::Unsupported),
        401 => Err(RecError::Auth),
        s => Err(RecError::Http(s)),
    }
}

#[cfg(test)]
mod tests {
    //! Fixtures captured from (redacted) Hikvision DS-7608NI, CP Plus
    //! CP-UVR-0801E1 (Dahua OEM) and a generic ONVIF Profile G NVR.
    use super::*;

    const IST: DvrClock = DvrClock {
        utc_offset_minutes: 330,
        clock_offset_ms: 0,
    };

    fn t(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    const HIK_STORAGE: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<storage version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<hddList size="2">
<hdd version="2.0"><id>1</id><hddName>hdd1</hddName><hddPath></hddPath><hddType>SATA</hddType>
<status>ok</status><capacity>1907729</capacity><freeSpace>20480</freeSpace><property>RW</property></hdd>
<hdd version="2.0"><id>2</id><hddName>hdd2</hddName><hddType>SATA</hddType>
<status>error</status><capacity>953869</capacity><freeSpace>0</freeSpace><property>RW</property></hdd>
</hddList><nasList size="0"></nasList></storage>"#;

    const HIK_TIME: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Time version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<timeMode>manual</timeMode><localTime>2026-12-03T10:02:00+05:30</localTime><timeZone>CST-5:30:00</timeZone></Time>"#;

    const HIK_DEVICE: &str = r#"<DeviceInfo version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<deviceName>Network Video Recorder</deviceName><model>DS-7608NI-K2</model>
<firmwareVersion>V4.30.085</firmwareVersion><firmwareReleasedDate>build 210415</firmwareReleasedDate></DeviceInfo>"#;

    const HIK_SEARCH: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<CMSearchResult version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<searchID>C7B0D3D4-0001</searchID><responseStatus>true</responseStatus>
<responseStatusStrg>MORE</responseStatusStrg><numOfMatches>2</numOfMatches>
<matchList>
<searchMatchItem><sourceID>{0000000000-0000-0000-0000-000000000000}</sourceID><trackID>301</trackID>
<timeSpan><startTime>2026-12-03T09:00:00Z</startTime><endTime>2026-12-03T09:30:00Z</endTime></timeSpan>
<mediaSegmentDescriptor><contentType>video</contentType><codecType>H.264-BP</codecType>
<playbackURI>rtsp://10.0.0.5/Streaming/tracks/301/?starttime=20261203T090000Z&amp;endtime=20261203T093000Z</playbackURI>
</mediaSegmentDescriptor></searchMatchItem>
<searchMatchItem><trackID>301</trackID>
<timeSpan><startTime>2026-12-03T09:31:00Z</startTime><endTime>2026-12-03T10:00:00Z</endTime></timeSpan></searchMatchItem>
</matchList></CMSearchResult>"#;

    #[test]
    fn test_BL02_hik_storage_fixture() {
        let d = hik_parse_storage(HIK_STORAGE).unwrap();
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].status, DiskStatus::Ok);
        assert_eq!(d[0].capacity_bytes, Some(1_907_729 * 1024 * 1024));
        assert_eq!(d[0].free_bytes, Some(20_480 * 1024 * 1024));
        assert_eq!(d[1].status, DiskStatus::Error);
        assert!(hik_parse_storage("<html>login</html>").is_err());
    }

    #[test]
    fn test_BL02_hik_time_and_device_fixture() {
        let (now, mode) = hik_parse_time(HIK_TIME).unwrap();
        assert_eq!(now, t("2026-12-03T04:32:00Z"));
        assert_eq!(mode.as_deref(), Some("manual"));
        let (model, fw) = hik_parse_device(HIK_DEVICE);
        assert_eq!(model.as_deref(), Some("DS-7608NI-K2"));
        assert_eq!(fw.as_deref(), Some("V4.30.085 build 210415"));
    }

    #[test]
    fn test_V07_hik_search_local_time_quirk_and_skew() {
        // "Z" timestamps are really IST wall clock; DVR runs 90 s fast.
        let clock = DvrClock {
            clock_offset_ms: 90_000,
            ..IST
        };
        let (spans, more) = hik_parse_search(HIK_SEARCH, &clock, true).unwrap();
        assert!(more);
        assert_eq!(spans.len(), 2);
        assert_eq!(spans[0].channel, 3);
        assert_eq!(spans[0].start, t("2026-12-03T03:28:30Z"));
        assert_eq!(spans[0].end, t("2026-12-03T03:58:30Z"));
        // firmware that really sends UTC
        let (spans, _) = hik_parse_search(HIK_SEARCH, &IST, false).unwrap();
        assert_eq!(spans[0].start, t("2026-12-03T09:00:00Z"));
        let none =
            "<CMSearchResult><responseStatusStrg>NO MATCHES</responseStatusStrg></CMSearchResult>";
        assert!(hik_parse_search(none, &IST, true).unwrap().0.is_empty());
    }

    #[test]
    fn hik_search_body_shape() {
        let n = NaiveDate::from_ymd_opt(2026, 12, 3)
            .unwrap()
            .and_hms_opt(9, 0, 0)
            .unwrap();
        let b = hik_search_body("id<1>", &[301], n, n, 40, 40);
        assert!(b.contains("<trackID>301</trackID>"));
        assert!(b.contains("<startTime>2026-12-03T09:00:00Z</startTime>"));
        assert!(b.contains("<searchResultPostion>40</searchResultPostion>"));
        assert!(b.contains("id&lt;1&gt;"));
        assert_eq!(hik_track(3), 301);
    }

    const DAHUA_STORAGE: &str = "list.info[0].Detail[0].IsError=false\r
list.info[0].Detail[0].Path=/dev/sda1\r
list.info[0].Detail[0].TotalBytes=1000169537536.000000\r
list.info[0].Detail[0].Type=ReadWrite\r
list.info[0].Detail[0].UsedBytes=990169537536.000000\r
list.info[0].Name=/dev/sda\r
list.info[0].State=Success\r
list.info[1].Detail[0].IsError=true\r
list.info[1].Detail[0].TotalBytes=0.000000\r
list.info[1].Detail[0].UsedBytes=0.000000\r
list.info[1].State=Error\r
";

    const DAHUA_FIND: &str = "found=2\r
items[0].Channel=2\r
items[0].Cluster=27393\r
items[0].Duration=1800\r
items[0].EndTime=2026-12-03 09:30:00\r
items[0].FilePath=/mnt/dvr/2026-12-03/001/dav/09/09.00.00-09.30.00[R][0@0][0].dav\r
items[0].StartTime=2026-12-03 09:00:00\r
items[0].Type=dav\r
items[1].Channel=2\r
items[1].EndTime=2026-12-03 10:00:00\r
items[1].StartTime=2026-12-03 09:30:00\r
";

    #[test]
    fn test_BL02_dahua_storage_fixture() {
        let d = dahua_parse_storage(DAHUA_STORAGE).unwrap();
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].status, DiskStatus::Ok);
        assert_eq!(d[0].capacity_bytes, Some(1_000_169_537_536));
        assert_eq!(d[0].free_bytes, Some(10_000_000_000));
        assert_eq!(d[1].status, DiskStatus::Error);
        assert!(dahua_parse_storage("").is_err());
    }

    #[test]
    fn test_V07_dahua_time_and_find_fixture() {
        let now = dahua_parse_time("result=2026-12-03 10:02:00\r\n", &IST).unwrap();
        assert_eq!(now, t("2026-12-03T04:32:00Z"));
        let clock = DvrClock {
            clock_offset_ms: -30_000, // DVR 30 s slow
            ..IST
        };
        let spans = dahua_parse_find(DAHUA_FIND, &clock);
        assert_eq!(spans.len(), 2);
        assert_eq!(spans[0].channel, 2);
        assert_eq!(spans[0].start, t("2026-12-03T03:30:30Z"));
        assert_eq!(spans[1].end, t("2026-12-03T04:30:30Z"));
        assert_eq!(kv_lines("a=b\r\nnoeq\r\n").len(), 1);
    }

    const ONVIF_TIME: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
<SOAP-ENV:Body><tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime>
<tt:DateTimeType>Manual</tt:DateTimeType><tt:DaylightSavings>false</tt:DaylightSavings>
<tt:TimeZone><tt:TZ>IST-5:30</tt:TZ></tt:TimeZone>
<tt:UTCDateTime><tt:Time><tt:Hour>4</tt:Hour><tt:Minute>32</tt:Minute><tt:Second>5</tt:Second></tt:Time>
<tt:Date><tt:Year>2026</tt:Year><tt:Month>12</tt:Month><tt:Day>3</tt:Day></tt:Date></tt:UTCDateTime>
<tt:LocalDateTime><tt:Time><tt:Hour>10</tt:Hour><tt:Minute>2</tt:Minute><tt:Second>5</tt:Second></tt:Time>
<tt:Date><tt:Year>2026</tt:Year><tt:Month>12</tt:Month><tt:Day>3</tt:Day></tt:Date></tt:LocalDateTime>
</tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse></SOAP-ENV:Body></SOAP-ENV:Envelope>"#;

    const ONVIF_SERVICES: &str = r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>
<tds:GetServicesResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
<tds:Service><tds:Namespace>http://www.onvif.org/ver10/device/wsdl</tds:Namespace><tds:XAddr>http://192.168.1.20/onvif/device_service</tds:XAddr></tds:Service>
<tds:Service><tds:Namespace>http://www.onvif.org/ver10/search/wsdl</tds:Namespace><tds:XAddr>http://192.168.1.20:8899/onvif/search_service</tds:XAddr></tds:Service>
</tds:GetServicesResponse></s:Body></s:Envelope>"#;

    const ONVIF_RECORDINGS: &str = r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tse="http://www.onvif.org/ver10/search/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><s:Body>
<tse:GetRecordingSearchResultsResponse><tse:ResultList><tt:SearchState>Completed</tt:SearchState>
<tt:RecordingInformation><tt:RecordingToken>REC_CH1</tt:RecordingToken>
<tt:Source><tt:SourceId>VideoSource_1</tt:SourceId><tt:Name>CH1</tt:Name></tt:Source>
<tt:EarliestRecording>2026-11-20T00:00:00Z</tt:EarliestRecording><tt:LatestRecording>2026-12-03T04:31:00Z</tt:LatestRecording>
<tt:Content>CH1</tt:Content><tt:RecordingStatus>Recording</tt:RecordingStatus></tt:RecordingInformation>
<tt:RecordingInformation><tt:RecordingToken>REC_CH2</tt:RecordingToken>
<tt:Source><tt:SourceId>VideoSource_2</tt:SourceId></tt:Source>
<tt:EarliestRecording>2026-11-25T00:00:00Z</tt:EarliestRecording><tt:LatestRecording>2026-12-01T12:00:00Z</tt:LatestRecording>
<tt:RecordingStatus>Stopped</tt:RecordingStatus></tt:RecordingInformation>
</tse:ResultList></tse:GetRecordingSearchResultsResponse></s:Body></s:Envelope>"#;

    #[test]
    fn test_BL02_onvif_fixtures() {
        assert_eq!(
            onvif_parse_datetime(ONVIF_TIME).unwrap(),
            t("2026-12-03T04:32:05Z")
        );
        assert_eq!(
            onvif_search_xaddr(ONVIF_SERVICES).as_deref(),
            Some("/onvif/search_service")
        );
        let clock = DvrClock {
            clock_offset_ms: 60_000,
            ..IST
        };
        let r = onvif_parse_recordings(ONVIF_RECORDINGS, &clock);
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].token, "REC_CH1");
        assert!(r[0].recording);
        assert_eq!(r[0].latest, Some(t("2026-12-03T04:30:00Z")));
        assert!(!r[1].recording);
        let (model, _) = onvif_parse_device(
            "<tds:GetDeviceInformationResponse><tds:Model>NVR-8CH</tds:Model><tds:FirmwareVersion>3.1</tds:FirmwareVersion></tds:GetDeviceInformationResponse>",
        );
        assert_eq!(model.as_deref(), Some("NVR-8CH"));
    }

    #[test]
    fn onvif_ws_security_digest_is_deterministic() {
        // PasswordDigest = base64(sha1(nonce + created + password))
        let h = onvif_security("admin", "pass", b"0123456789abcdef", "2026-12-03T04:32:05Z");
        assert!(h.contains("<Username>admin</Username>"));
        assert!(h.contains("PasswordDigest"));
        let h2 = onvif_security("admin", "pass", b"0123456789abcdef", "2026-12-03T04:32:05Z");
        assert_eq!(h, h2);
        let h3 = onvif_security(
            "admin",
            "other",
            b"0123456789abcdef",
            "2026-12-03T04:32:05Z",
        );
        assert_ne!(h, h3);
    }

    #[test]
    fn status_mapping() {
        assert!(check_status(200).is_ok());
        assert!(matches!(check_status(401), Err(RecError::Auth)));
        assert!(matches!(check_status(404), Err(RecError::Unsupported)));
        assert!(matches!(check_status(500), Err(RecError::Http(500))));
    }
}
