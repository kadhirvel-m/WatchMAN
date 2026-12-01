package natsbus_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/watchman/gateway/internal/adapters/natsbus"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/testkit"
)

func runServer(t *testing.T) string {
	t.Helper()
	opts := &server.Options{Host: "127.0.0.1", Port: -1, JetStream: true, StoreDir: t.TempDir(), NoLog: true, NoSigs: true}
	s, err := server.NewServer(opts)
	if err != nil {
		t.Fatal(err)
	}
	go s.Start()
	if !s.ReadyForConnections(10 * time.Second) {
		t.Fatal("nats not ready")
	}
	t.Cleanup(s.Shutdown)
	return s.ClientURL()
}

func TestEventPipelineOverJetStream(t *testing.T) {
	url := runServer(t)
	bus, err := natsbus.Connect(url, "test", "", slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer bus.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := bus.EnsureStreams(ctx); err != nil {
		t.Fatal(err)
	}
	if err := bus.EnsureStreams(ctx); err != nil {
		t.Fatal("EnsureStreams must be idempotent:", err)
	}
	w := testkit.New(t)
	w.App.Pub = bus // publish alerts to the real JetStream
	bus.Permanent = func(err error) bool { return errors.Is(err, app.ErrPermanent) }
	if err := bus.Consume(ctx, "WM_EVENTS", "gw-events", "wm.event.detected.>", func(ctx context.Context, subj string, b []byte) error {
		_, err := w.App.IngestEvent(ctx, natsbus.LastToken(subj), b)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	ev := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, nil)
	// publish twice with the same Nats-Msg-Id (JetStream dedupe) and once more with a new id (redelivery-like duplicate)
	for i := 0; i < 2; i++ {
		if err := bus.Publish(ctx, "wm.event.detected."+w.TenantA, ev["event_id"].(string), ev); err != nil {
			t.Fatal(err)
		}
	}
	if err := bus.Publish(ctx, "wm.event.detected."+w.TenantA, "", ev); err != nil {
		t.Fatal(err)
	}
	// a poison message goes to the DLQ immediately (permanent)
	if err := bus.Publish(ctx, "wm.event.detected."+w.TenantA, "poison", map[string]any{"schema_version": 1, "garbage": true}); err != nil {
		t.Fatal(err)
	}
	alerts, err := bus.JS.OrderedConsumer(ctx, "WM_ALERTS", jetstream.OrderedConsumerConfig{FilterSubjects: []string{"wm.alert.raise.>"}})
	if err != nil {
		t.Fatal(err)
	}
	msg, err := alerts.Next(jetstream.FetchMaxWait(10 * time.Second))
	if err != nil {
		t.Fatalf("no alert.raise on JetStream: %v", err)
	}
	var p map[string]any
	_ = json.Unmarshal(msg.Data(), &p)
	if p["rule_id"] != testkit.RuleIntrude || msg.Headers().Get("Nats-Msg-Id") != p["alert_id"] {
		t.Fatalf("unexpected alert: %v", p)
	}
	dlq, err := bus.JS.OrderedConsumer(ctx, "WM_DLQ", jetstream.OrderedConsumerConfig{})
	if err != nil {
		t.Fatal(err)
	}
	dm, err := dlq.Next(jetstream.FetchMaxWait(10 * time.Second))
	if err != nil {
		t.Fatalf("poison message not dead-lettered: %v", err)
	}
	var d map[string]any
	_ = json.Unmarshal(dm.Data(), &d)
	if d["origin_subject"] != "wm.event.detected."+w.TenantA || d["attempts"].(float64) < 1 {
		t.Fatalf("dlq payload %v", d)
	}
	time.Sleep(300 * time.Millisecond)
	if n := len(w.Store.Rows("public.alerts")); n != 1 {
		t.Fatalf("A06: expected exactly one alert, got %d", n)
	}
}

func TestN01_RetryThenDLQAfterMaxDeliver(t *testing.T) {
	url := runServer(t)
	bus, err := natsbus.Connect(url, "test", "", slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer bus.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := bus.EnsureStreams(ctx); err != nil {
		t.Fatal(err)
	}
	// shorten backoff for the test
	old := natsbus.Backoff
	natsbus.Backoff = []time.Duration{10 * time.Millisecond, 10 * time.Millisecond, 10 * time.Millisecond, 10 * time.Millisecond, 10 * time.Millisecond, 10 * time.Millisecond, 10 * time.Millisecond}
	defer func() { natsbus.Backoff = old }()
	var mu sync.Mutex
	attempts := 0
	if err := bus.Consume(ctx, "WM_ALERTS", "flaky", "wm.alert.delivery.>", func(ctx context.Context, subj string, b []byte) error {
		mu.Lock()
		attempts++
		mu.Unlock()
		return errors.New("database down")
	}); err != nil {
		t.Fatal(err)
	}
	if err := bus.Publish(ctx, "wm.alert.delivery.t1", "d1", map[string]any{"x": 1}); err != nil {
		t.Fatal(err)
	}
	dlq, _ := bus.JS.OrderedConsumer(ctx, "WM_DLQ", jetstream.OrderedConsumerConfig{})
	dm, err := dlq.Next(jetstream.FetchMaxWait(30 * time.Second))
	if err != nil {
		t.Fatalf("expected DLQ after max deliveries: %v", err)
	}
	var d map[string]any
	_ = json.Unmarshal(dm.Data(), &d)
	mu.Lock()
	defer mu.Unlock()
	if attempts != natsbus.MaxDeliver || int(d["attempts"].(float64)) != natsbus.MaxDeliver {
		t.Fatalf("attempts=%d dlq=%v", attempts, d)
	}
}
