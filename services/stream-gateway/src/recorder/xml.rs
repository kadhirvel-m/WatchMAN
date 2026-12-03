//! Tiny, tolerant XML helpers for recorder APIs (ISAPI, ONVIF SOAP).
//!
//! Only element text extraction by *local* name (namespace prefixes are
//! ignored) is needed; no DTDs or entities beyond the five predefined ones
//! are processed, so there is no XXE surface.

/// Inner text of every element whose local name is `name` (in document order).
pub fn texts(xml: &str, name: &str) -> Vec<String> {
    blocks(xml, name).into_iter().map(unescape).collect()
}

/// First element text.
pub fn text(xml: &str, name: &str) -> Option<String> {
    blocks(xml, name).into_iter().next().map(unescape)
}

/// Raw inner content of every element with local name `name`.
pub fn blocks<'a>(xml: &'a str, name: &str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut i = 0;
    let bytes = xml.as_bytes();
    while let Some(off) = xml[i..].find('<') {
        let start = i + off;
        let rest = &xml[start + 1..];
        if rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('!') {
            i = start + 1;
            continue;
        }
        let end_name = rest
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
            .unwrap_or(rest.len());
        let qname = &rest[..end_name];
        let local = qname.rsplit(':').next().unwrap_or(qname);
        let Some(gt) = rest.find('>') else { break };
        let self_closing = gt > 0 && bytes.get(start + gt) == Some(&b'/');
        if local == name {
            let content_start = start + 1 + gt + 1;
            if self_closing {
                out.push("");
                i = content_start;
                continue;
            }
            // find the matching close tag (same qualified name), allowing nesting
            let open_pat = format!("<{qname}");
            let close_pat = format!("</{qname}");
            let mut depth = 1;
            let mut j = content_start;
            let mut found = None;
            while depth > 0 {
                let next_open = xml[j..].find(&open_pat).map(|p| j + p);
                let Some(next_close) = xml[j..].find(&close_pat).map(|p| j + p) else {
                    break;
                };
                match next_open {
                    Some(o) if o < next_close => {
                        depth += 1;
                        j = o + open_pat.len();
                    }
                    _ => {
                        depth -= 1;
                        if depth == 0 {
                            found = Some(next_close);
                        }
                        j = next_close + close_pat.len();
                    }
                }
            }
            match found {
                Some(c) => {
                    out.push(&xml[content_start..c]);
                    i = c;
                }
                None => break,
            }
        } else {
            i = start + 1;
        }
    }
    out
}

pub fn unescape(s: &str) -> String {
    s.trim()
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

pub fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_by_local_name_with_nesting() {
        let x = r#"<?xml version="1.0"?><s:Envelope xmlns:s="x"><s:Body>
            <tt:A><tt:B>1</tt:B><tt:A><tt:B>inner</tt:B></tt:A></tt:A>
            <B attr="1">2 &amp; 3</B><B/></s:Body></s:Envelope>"#;
        assert_eq!(texts(x, "B"), vec!["1", "inner", "2 & 3", ""]);
        assert_eq!(blocks(x, "A").len(), 1, "outer A only (inner is nested)");
        assert!(blocks(x, "A")[0].contains("inner"));
        assert_eq!(text(x, "Missing"), None);
        assert_eq!(escape("<a&'\">"), "&lt;a&amp;&apos;&quot;&gt;");
    }

    #[test]
    fn malformed_does_not_panic() {
        for x in ["<a>", "<a><b>", "</a>", "<", "<a/", "<a b='>'>x</a>"] {
            let _ = texts(x, "a");
            let _ = texts(x, "b");
        }
    }
}
