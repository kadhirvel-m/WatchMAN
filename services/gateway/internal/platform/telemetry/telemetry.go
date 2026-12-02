// Package telemetry wires OpenTelemetry tracing and Prometheus metrics.
package telemetry

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
	"go.opentelemetry.io/otel/trace"
)

// SetupTracing configures a global tracer provider. When endpoint is empty a
// no-export provider is installed (spans still carry trace ids for logs).
func SetupTracing(ctx context.Context, service, version, endpoint string, sampleRatio float64) (func(context.Context) error, error) {
	res := resource.NewSchemaless(semconv.ServiceName(service), semconv.ServiceVersion(version))
	opts := []sdktrace.TracerProviderOption{
		sdktrace.WithResource(res),
		sdktrace.WithSampler(sdktrace.ParentBased(sdktrace.TraceIDRatioBased(sampleRatio))),
	}
	if endpoint != "" {
		eopts := []otlptracehttp.Option{}
		ep := endpoint
		if strings.HasPrefix(ep, "http://") {
			eopts = append(eopts, otlptracehttp.WithInsecure())
		}
		ep = strings.TrimPrefix(strings.TrimPrefix(ep, "http://"), "https://")
		eopts = append(eopts, otlptracehttp.WithEndpoint(strings.TrimSuffix(ep, "/")))
		exp, err := otlptracehttp.New(ctx, eopts...)
		if err != nil {
			return nil, fmt.Errorf("otlp exporter: %w", err)
		}
		opts = append(opts, sdktrace.WithBatcher(exp, sdktrace.WithBatchTimeout(5*time.Second)))
	}
	tp := sdktrace.NewTracerProvider(opts...)
	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}))
	return tp.Shutdown, nil
}

// Tracer returns the named tracer.
func Tracer(name string) trace.Tracer { return otel.Tracer(name) }

// TraceID returns the current span's trace id (or "").
func TraceID(ctx context.Context) string {
	sc := trace.SpanContextFromContext(ctx)
	if sc.HasTraceID() {
		return sc.TraceID().String()
	}
	return ""
}

// Metrics holds the service's Prometheus collectors.
type Metrics struct {
	Registry         *prometheus.Registry
	HTTPRequests     *prometheus.CounterVec
	HTTPDuration     *prometheus.HistogramVec
	ConsumerMsgs     *prometheus.CounterVec
	ConsumerLatency  *prometheus.HistogramVec
	AlertsRaised     *prometheus.CounterVec
	AlertsSuppressed *prometheus.CounterVec
	Published        *prometheus.CounterVec
	RateLimited      *prometheus.CounterVec
	RateFallbacks    *prometheus.CounterVec
	AuthFailures     *prometheus.CounterVec
	// Contract v1.1 R8 (fixed names, no namespace).
	AlertDeliveryLatency *prometheus.HistogramVec
	AlertFeedback        *prometheus.CounterVec
	// Documents counts generated PDFs by kind and outcome (generated|cached|error).
	Documents *prometheus.CounterVec
	// Upstream counts proxied calls to internal services by target and outcome.
	Upstream *prometheus.CounterVec
}

// NewMetrics registers all collectors on a fresh registry.
func NewMetrics(namespace string) *Metrics {
	r := prometheus.NewRegistry()
	r.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	m := &Metrics{
		Registry:         r,
		HTTPRequests:     prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "http_requests_total", Help: "HTTP requests by route, method and status."}, []string{"route", "method", "status"}),
		HTTPDuration:     prometheus.NewHistogramVec(prometheus.HistogramOpts{Namespace: namespace, Name: "http_request_duration_seconds", Help: "HTTP latency.", Buckets: prometheus.DefBuckets}, []string{"route", "method"}),
		ConsumerMsgs:     prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "consumer_messages_total", Help: "NATS messages processed by consumer and outcome."}, []string{"consumer", "outcome"}),
		ConsumerLatency:  prometheus.NewHistogramVec(prometheus.HistogramOpts{Namespace: namespace, Name: "consumer_handle_seconds", Help: "NATS handler latency.", Buckets: prometheus.DefBuckets}, []string{"consumer"}),
		AlertsRaised:     prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "alerts_raised_total", Help: "Alerts raised by severity."}, []string{"severity"}),
		AlertsSuppressed: prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "alerts_suppressed_total", Help: "Alerts suppressed by reason."}, []string{"reason"}),
		Published:        prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "nats_published_total", Help: "Messages published by subject prefix and outcome."}, []string{"subject", "outcome"}),
		RateLimited:      prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "rate_limited_total", Help: "Requests rejected by rate limiter."}, []string{"scope"}),
		RateFallbacks:    prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "rate_limit_shared_fallbacks_total", Help: "Shared (NATS KV) rate-limit checks answered by the local limiter."}, []string{"scope"}),
		AuthFailures:     prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "auth_failures_total", Help: "Authentication failures by reason."}, []string{"reason"}),
	}
	m.AlertDeliveryLatency = prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: "wm_alert_delivery_latency_seconds",
		Help:    "Alert creation to provider-confirmed delivery, by severity and channel.",
		Buckets: []float64{1, 2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 300, 600}}, []string{"severity", "channel"})
	m.AlertFeedback = prometheus.NewCounterVec(prometheus.CounterOpts{Name: "wm_alert_feedback_total",
		Help: "Alert feedback actions (ack, false_alarm, real_incident, escalate, resolve) by channel."}, []string{"action", "via"})
	m.Documents = prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "documents_total", Help: "Generated PDF documents by kind and outcome."}, []string{"kind", "outcome"})
	m.Upstream = prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: namespace, Name: "upstream_calls_total", Help: "Proxied internal calls (stream-gateway, ai-brain, prometheus) by target and outcome."}, []string{"target", "outcome"})
	r.MustRegister(m.AlertDeliveryLatency, m.AlertFeedback, m.Documents, m.Upstream)
	r.MustRegister(m.HTTPRequests, m.HTTPDuration, m.ConsumerMsgs, m.ConsumerLatency, m.AlertsRaised, m.AlertsSuppressed, m.Published, m.RateLimited, m.RateFallbacks, m.AuthFailures)
	return m
}

// Handler exposes /metrics.
func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.Registry, promhttp.HandlerOpts{Registry: m.Registry})
}
