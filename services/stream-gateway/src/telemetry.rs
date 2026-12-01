//! Structured JSON logging (contract fields `ts, level, service, msg,
//! tenant_id?, site_id?, camera_id?, trace_id?`) and OpenTelemetry tracing
//! with W3C `traceparent` propagation over NATS headers.

use crate::config::{Config, LogFormat, SERVICE_NAME};
use opentelemetry::propagation::{Extractor, Injector, TextMapPropagator};
use opentelemetry::trace::TraceContextExt;
use opentelemetry_sdk::propagation::TraceContextPropagator;
use opentelemetry_sdk::trace::SdkTracerProvider;
use serde_json::{Map, Value};
use std::fmt;
use std::io::Write;
use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::{Event, Subscriber};
use tracing_opentelemetry::OpenTelemetrySpanExt;
use tracing_subscriber::layer::{Context, SubscriberExt};
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::{EnvFilter, Layer};

#[derive(Default)]
struct JsonVisitor(Map<String, Value>);

impl Visit for JsonVisitor {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.0.insert(field.name().to_owned(), Value::from(value));
    }
    fn record_i64(&mut self, field: &Field, value: i64) {
        self.0.insert(field.name().to_owned(), Value::from(value));
    }
    fn record_u64(&mut self, field: &Field, value: u64) {
        self.0.insert(field.name().to_owned(), Value::from(value));
    }
    fn record_f64(&mut self, field: &Field, value: f64) {
        self.0.insert(field.name().to_owned(), Value::from(value));
    }
    fn record_bool(&mut self, field: &Field, value: bool) {
        self.0.insert(field.name().to_owned(), Value::from(value));
    }
    fn record_error(&mut self, field: &Field, value: &(dyn std::error::Error + 'static)) {
        self.0
            .insert(field.name().to_owned(), Value::from(value.to_string()));
    }
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        self.0
            .insert(field.name().to_owned(), Value::from(format!("{value:?}")));
    }
}

struct SpanFields(Map<String, Value>);

/// Minimal JSON-lines layer with the contract's field names.
pub struct JsonLogLayer<W: Fn() -> Box<dyn Write> + Send + Sync + 'static> {
    make_writer: W,
}

impl<S, W> Layer<S> for JsonLogLayer<W>
where
    S: Subscriber + for<'a> LookupSpan<'a>,
    W: Fn() -> Box<dyn Write> + Send + Sync + 'static,
{
    fn on_new_span(&self, attrs: &Attributes<'_>, id: &Id, ctx: Context<'_, S>) {
        let mut v = JsonVisitor::default();
        attrs.record(&mut v);
        if let Some(span) = ctx.span(id) {
            span.extensions_mut().insert(SpanFields(v.0));
        }
    }

    fn on_record(&self, id: &Id, values: &Record<'_>, ctx: Context<'_, S>) {
        if let Some(span) = ctx.span(id) {
            let mut ext = span.extensions_mut();
            if let Some(fields) = ext.get_mut::<SpanFields>() {
                let mut v = JsonVisitor(std::mem::take(&mut fields.0));
                values.record(&mut v);
                fields.0 = v.0;
            }
        }
    }

    fn on_event(&self, event: &Event<'_>, ctx: Context<'_, S>) {
        let mut out = Map::new();
        out.insert(
            "ts".into(),
            Value::from(crate::runtime::rfc3339_ms(chrono::Utc::now())),
        );
        out.insert(
            "level".into(),
            Value::from(event.metadata().level().as_str().to_ascii_lowercase()),
        );
        out.insert("service".into(), Value::from(SERVICE_NAME));
        if let Some(scope) = ctx.event_scope(event) {
            for span in scope.from_root() {
                if let Some(f) = span.extensions().get::<SpanFields>() {
                    for (k, v) in &f.0 {
                        out.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        let mut v = JsonVisitor::default();
        event.record(&mut v);
        let msg = v.0.remove("message").unwrap_or(Value::from(""));
        for (k, val) in v.0 {
            out.insert(k, val);
        }
        out.insert("msg".into(), msg);
        out.insert("target".into(), Value::from(event.metadata().target()));
        if let Ok(mut line) = serde_json::to_vec(&Value::Object(out)) {
            line.push(b'\n');
            let mut w = (self.make_writer)();
            let _ = w.write_all(&line);
        }
    }
}

pub struct TelemetryGuard {
    provider: Option<SdkTracerProvider>,
}

impl Drop for TelemetryGuard {
    fn drop(&mut self) {
        if let Some(p) = self.provider.take() {
            let _ = p.shutdown();
        }
    }
}

/// Install logging + tracing. Call once from `main`.
pub fn init(cfg: &Config) -> anyhow::Result<TelemetryGuard> {
    opentelemetry::global::set_text_map_propagator(TraceContextPropagator::new());
    // ffmpeg/hyper/sqlx noise stays at warn unless explicitly requested
    let filter = EnvFilter::try_new(format!(
        "{lvl},h2=warn,hyper=warn,sqlx=warn,async_nats=warn,reqwest=warn,tower_http=info",
        lvl = cfg.log_level
    ))?;

    let (otel_layer, provider) = match &cfg.otel_endpoint {
        Some(ep) => {
            use opentelemetry::trace::TracerProvider as _;
            use opentelemetry_otlp::WithExportConfig;
            let exporter = opentelemetry_otlp::SpanExporter::builder()
                .with_http()
                .with_endpoint(format!("{}/v1/traces", ep.trim_end_matches('/')))
                .build()?;
            let provider = SdkTracerProvider::builder()
                .with_batch_exporter(exporter)
                .with_resource(
                    opentelemetry_sdk::Resource::builder()
                        .with_service_name(SERVICE_NAME)
                        .build(),
                )
                .build();
            let tracer = provider.tracer(SERVICE_NAME);
            opentelemetry::global::set_tracer_provider(provider.clone());
            (
                Some(tracing_opentelemetry::layer().with_tracer(tracer)),
                Some(provider),
            )
        }
        None => (None, None),
    };

    let registry = tracing_subscriber::registry().with(filter).with(otel_layer);
    match cfg.log_format {
        LogFormat::Json => registry
            .with(JsonLogLayer {
                make_writer: || Box::new(std::io::stdout()) as Box<dyn Write>,
            })
            .try_init()?,
        LogFormat::Text => registry
            .with(tracing_subscriber::fmt::layer().with_target(false))
            .try_init()?,
    }
    Ok(TelemetryGuard { provider })
}

/// Generate a random W3C trace id (32 hex).
pub fn new_trace_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// `traceparent` for the current span, or a fresh random one.
pub fn current_traceparent() -> (String, String) {
    let cx = tracing::Span::current().context();
    let sc = cx.span().span_context().clone();
    if sc.is_valid() {
        let tid = sc.trace_id().to_string();
        let tp = format!(
            "00-{}-{}-{:02x}",
            tid,
            sc.span_id(),
            sc.trace_flags().to_u8()
        );
        return (tid, tp);
    }
    let tid = new_trace_id();
    let span_id = &uuid::Uuid::new_v4().simple().to_string()[..16];
    let tp = format!("00-{tid}-{span_id}-01");
    (tid, tp)
}

/// Extract trace id from a `traceparent` value.
pub fn trace_id_from_traceparent(tp: &str) -> Option<String> {
    let mut parts = tp.split('-');
    let _ver = parts.next()?;
    let tid = parts.next()?;
    (tid.len() == 32 && tid.chars().all(|c| c.is_ascii_hexdigit())).then(|| tid.to_owned())
}

struct HeaderExtractor<'a>(&'a [(String, String)]);
impl Extractor for HeaderExtractor<'_> {
    fn get(&self, key: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }
    fn keys(&self) -> Vec<&str> {
        self.0.iter().map(|(k, _)| k.as_str()).collect()
    }
}

/// Make `span` a child of the remote context carried in `headers`.
pub fn set_remote_parent(span: &tracing::Span, headers: &[(String, String)]) {
    let cx = TraceContextPropagator::new().extract(&HeaderExtractor(headers));
    if cx.span().span_context().is_valid() {
        span.set_parent(cx);
    }
}

struct VecInjector<'a>(&'a mut Vec<(String, String)>);
impl Injector for VecInjector<'_> {
    fn set(&mut self, key: &str, value: String) {
        self.0.push((key.to_owned(), value));
    }
}

/// Headers carrying the current trace context (falls back to random).
pub fn trace_headers() -> (String, Vec<(String, String)>) {
    let mut headers = Vec::new();
    let cx = tracing::Span::current().context();
    if cx.span().span_context().is_valid() {
        TraceContextPropagator::new().inject_context(&cx, &mut VecInjector(&mut headers));
        let tid = cx.span().span_context().trace_id().to_string();
        return (tid, headers);
    }
    let (tid, tp) = current_traceparent();
    headers.push(("traceparent".into(), tp));
    (tid, headers)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn traceparent_helpers() {
        let (tid, tp) = current_traceparent();
        assert_eq!(tid.len(), 32);
        assert_eq!(trace_id_from_traceparent(&tp), Some(tid));
        assert_eq!(trace_id_from_traceparent("garbage"), None);
    }

    #[test]
    fn json_layer_emits_contract_fields() {
        let buf: Arc<Mutex<Vec<u8>>> = Arc::default();
        struct W(Arc<Mutex<Vec<u8>>>);
        impl Write for W {
            fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(b);
                Ok(b.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let b2 = buf.clone();
        let sub = tracing_subscriber::registry().with(JsonLogLayer {
            make_writer: move || Box::new(W(b2.clone())) as Box<dyn Write>,
        });
        tracing::subscriber::with_default(sub, || {
            let span = tracing::info_span!("cam", camera_id = "c1", tenant_id = "t1");
            let _g = span.enter();
            tracing::warn!(fps = 5u64, "hello");
        });
        let line = String::from_utf8(buf.lock().unwrap().clone()).unwrap();
        let v: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(v["level"], "warn");
        assert_eq!(v["service"], "stream-gateway");
        assert_eq!(v["msg"], "hello");
        assert_eq!(v["camera_id"], "c1");
        assert_eq!(v["tenant_id"], "t1");
        assert_eq!(v["fps"], 5);
        assert!(v["ts"].as_str().unwrap().ends_with('Z'));
    }
}
