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

// SetupTracing installs a tracer provider (exporting when endpoint is set).
func SetupTracing(ctx context.Context, service, version, endpoint string, ratio float64) (func(context.Context) error, error) {
	opts := []sdktrace.TracerProviderOption{sdktrace.WithResource(resource.NewSchemaless(semconv.ServiceName(service), semconv.ServiceVersion(version))),
		sdktrace.WithSampler(sdktrace.ParentBased(sdktrace.TraceIDRatioBased(ratio)))}
	if endpoint != "" {
		eo := []otlptracehttp.Option{}
		if strings.HasPrefix(endpoint, "http://") {
			eo = append(eo, otlptracehttp.WithInsecure())
		}
		ep := strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(endpoint, "http://"), "https://"), "/")
		exp, err := otlptracehttp.New(ctx, append(eo, otlptracehttp.WithEndpoint(ep))...)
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

// Tracer returns a named tracer.
func Tracer(name string) trace.Tracer { return otel.Tracer(name) }

// Metrics are the notifier's Prometheus collectors.
type Metrics struct {
	Registry    *prometheus.Registry
	Sends       *prometheus.CounterVec   // channel, outcome
	SendLatency *prometheus.HistogramVec // channel
	Escalations *prometheus.CounterVec   // level
	Suppressed  *prometheus.CounterVec   // reason
	DLQ         *prometheus.CounterVec   // reason
	Consumer    *prometheus.CounterVec   // consumer, outcome
	PendingJobs prometheus.Gauge
	AlertToSend prometheus.Histogram // created_at → first send (SLO p95 ≤ 30 s)
}

// NewMetrics registers collectors on a fresh registry.
func NewMetrics(ns string) *Metrics {
	r := prometheus.NewRegistry()
	r.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	m := &Metrics{Registry: r,
		Sends:       prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: ns, Name: "sends_total", Help: "Delivery attempts by channel and outcome."}, []string{"channel", "outcome"}),
		SendLatency: prometheus.NewHistogramVec(prometheus.HistogramOpts{Namespace: ns, Name: "send_seconds", Help: "Provider call latency.", Buckets: prometheus.DefBuckets}, []string{"channel"}),
		Escalations: prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: ns, Name: "escalations_total", Help: "Escalation level sends."}, []string{"level"}),
		Suppressed:  prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: ns, Name: "suppressed_total", Help: "Sends held for digest or skipped."}, []string{"reason"}),
		DLQ:         prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: ns, Name: "dlq_total", Help: "Deliveries dead-lettered (ops alert)."}, []string{"reason"}),
		Consumer:    prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: ns, Name: "consumer_messages_total", Help: "NATS messages by consumer and outcome."}, []string{"consumer", "outcome"}),
		PendingJobs: prometheus.NewGauge(prometheus.GaugeOpts{Namespace: ns, Name: "pending_jobs", Help: "Durable jobs waiting (timers, retries, digests)."}),
		AlertToSend: prometheus.NewHistogram(prometheus.HistogramOpts{Namespace: ns, Name: "alert_to_first_send_seconds", Help: "Alert creation to first provider acceptance.", Buckets: []float64{1, 2, 5, 10, 15, 20, 30, 45, 60, 120}}),
	}
	r.MustRegister(m.Sends, m.SendLatency, m.Escalations, m.Suppressed, m.DLQ, m.Consumer, m.PendingJobs, m.AlertToSend)
	return m
}

// Handler serves /metrics.
func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.Registry, promhttp.HandlerOpts{Registry: m.Registry})
}
