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
    let dt = DateTime::parse_from_rfc3339(&t)
        .map_err(|e| RecError::Parse(format!("localTime: {e}")))?;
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
                let naive = NaiveDateTime::parse_from_str(
                    v.trim_end_matches('Z'),
                    "%Y-%m-%dT%H:%M:%S",
                )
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
            .get(&format!("/cgi-bin/mediaFileFind.cgi?action=close&object={object}"))
            .await;
    }
    let _ = http
        .get(&format!("/cgi-bin/mediaFileFind.cgi?action=destroy&object={object}"))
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
        xml::text(utc, "Year").and_then(|v| v.parse().ok()).unwrap_or(0),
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
            let path = x.split_once("://").map_or(x.as_str(), |(_, r)| {
                r.find('/').map_or("/", |i| &r[i..])
            });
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
            .call("/onvif/device_service", "<tds:GetSystemDateAndTime/>", false)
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
