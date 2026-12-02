// Package e2e runs the notifier against an embedded NATS JetStream server and
// a fake WhatsApp Cloud API: alert.raise → KV-backed jobs → Graph API →
// alert.delivery, with ack stopping escalation.
package e2e

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/watchman/notifier/internal/adapters/kv"
	"github.com/watchman/notifier/internal/adapters/memory"
	"github.com/watchman/notifier/internal/adapters/natsbus"
	"github.com/watchman/notifier/internal/adapters/whatsapp"
	"github.com/watchman/notifier/internal/engine"
	"github.com/watchman/notifier/internal/platform/clock"
	"github.com/watchman/notifier/internal/platform/telemetry"
)

type graph struct {
	mu   sync.Mutex
	reqs []map[string]any
}

func (g *graph) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b, _ := io.ReadAll(r.Body)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	g.mu.Lock()
	g.reqs = append(g.reqs, m)
	g.mu.Unlock()
	if r.URL.Path == "/v21.0/123/media" {
		_, _ = w.Write([]byte(`{"id":"media-9"}`))
		return
	}
	_, _ = w.Write([]byte(`{"messages":[{"id":"wamid.E2E"}]}`))
}

func (g *graph) count() int { g.mu.Lock(); defer g.mu.Unlock(); return len(g.reqs) }

func TestAlertPipelineOverJetStream(t *testing.T) {
	s, err := server.NewServer(&server.Options{Host: "127.0.0.1", Port: -1, JetStream: true, JetStreamMaxStore: 200 << 30, JetStreamMaxMemory: 1 << 30, StoreDir: t.TempDir(), NoLog: true, NoSigs: true})
	if err != nil {
		t.Fatal(err)
	}
	go s.Start()
	if !s.ReadyForConnections(10 * time.Second) {
		t.Fatal("nats")
	}
	defer s.Shutdown()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	bus, err := natsbus.Connect(s.ClientURL(), "e2e", "", log)
	if err != nil {
		t.Fatal(err)
	}
	defer bus.Close()
	bus.AutoCreate = true // dev/test: identical config to infra/nats
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := bus.EnsureStreams(ctx); err != nil {
		t.Fatal(err)
	}
	store, err := kv.Open(ctx, bus.JS, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	g := &graph{}
	ts := httptest.NewServer(g)
	defer ts.Close()
	clk := clock.NewFake(time.Now().UTC())
	eng := engine.New(engine.Engine{Jobs: store, State: store, Dir: &memory.Directory{}, WA: whatsapp.New(ts.URL+"/v21.0", "123", "tok"),
		Media: memory.Media{}, Pub: bus, Clock: clk, Log: log, Metrics: telemetry.NewMetrics("wm_e2e")})
	bus.Permanent = func(err error) bool { return errors.Is(err, engine.ErrPermanent) }
	if err := bus.Consume(ctx, "WM_ALERTS", "n-raise", "wm.alert.raise.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleRaise(ctx, b) }); err != nil {
		t.Fatal(err)
	}
	if err := bus.Consume(ctx, "WM_ALERTS", "n-ack", "wm.alert.ack.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleAck(ctx, b) }); err != nil {
		t.Fatal(err)
	}
	alertID := "01938c4e-0000-7000-8000-0000000000e2"
	tenant := "11111111-1111-4111-8111-111111111111"
	raise := map[string]any{"schema_version": 1, "alert_id": alertID, "event_id": nil, "tenant_id": tenant, "site_id": "22222222-2222-4222-8222-222222222222",
		"camera_id": nil, "rule_id": "logistics.safety.fire_smoke", "severity": "critical", "title": map[string]any{"en": "FIRE", "ta": "தீ"},
		"body": map[string]any{"en": "Fire at dock 2", "ta": "டாக் 2 இல் தீ"}, "snapshot_url": "https://storage.invalid/s.jpg",
		"recipients": []any{map[string]any{"user_id": "33333333-3333-4333-8333-333333333333", "phone_e164": "+919800000010", "channel": "whatsapp", "locale": "ta", "escalation_level": 0},
			map[string]any{"user_id": "44444444-4444-4444-8444-444444444444", "phone_e164": "+919800000012", "channel": "whatsapp", "locale": "en", "escalation_level": 1}},
		"escalation_policy": map[string]any{"levels": []any{map[string]any{"level": 0, "after_s": 0}, map[string]any{"level": 1, "after_s": 120}}},
		"flags":             map[string]any{}, "dedupe_key": "evt:x", "created_at": clk.Now().Format(time.RFC3339Nano)}
	if err := bus.Publish(ctx, "wm.alert.raise."+tenant, alertID, raise); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for g.count() == 0 && time.Now().Before(deadline) {
		_, _ = eng.Tick(ctx)
		time.Sleep(50 * time.Millisecond)
	}
	if g.count() < 2 { // media upload + template
		t.Fatalf("WhatsApp API not called: %d", g.count())
	}
	deliveries, err := bus.JS.OrderedConsumer(ctx, "WM_ALERTS", jetstream.OrderedConsumerConfig{FilterSubjects: []string{"wm.alert.delivery.>"}})
	if err != nil {
		t.Fatal(err)
	}
	sawSent := false
	for i := 0; i < 5 && !sawSent; i++ {
		m, err := deliveries.Next(jetstream.FetchMaxWait(3 * time.Second))
		if err != nil {
			break
		}
		var d map[string]any
		_ = json.Unmarshal(m.Data(), &d)
		sawSent = d["status"] == "sent" && d["provider_message_id"] == "wamid.E2E"
	}
	if !sawSent {
		t.Fatal("no 'sent' delivery receipt on JetStream")
	}
	ack := map[string]any{"schema_version": 1, "tenant_id": tenant, "alert_id": alertID, "user_id": "33333333-3333-4333-8333-333333333333", "action": "ack", "via": "web",
		"at": clk.Now().Format(time.RFC3339Nano)}
	if err := bus.Publish(ctx, "wm.alert.ack."+tenant, "ack-1", ack); err != nil {
		t.Fatal(err)
	}
	time.Sleep(500 * time.Millisecond)
	before := g.count()
	clk.Advance(5 * time.Minute)
	_, _ = eng.Tick(ctx)
	if g.count() != before {
		t.Fatal("acknowledged alert must not escalate")
	}
	if jobs, _ := store.List(ctx); len(jobs) != 0 {
		t.Fatalf("pending jobs after ack: %d", len(jobs))
	}
}
