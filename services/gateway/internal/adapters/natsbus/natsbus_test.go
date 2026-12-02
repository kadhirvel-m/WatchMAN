package natsbus_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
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
	opts := &server.Options{Host: "127.0.0.1", Port: -1, JetStream: true, JetStreamMaxStore: 200 << 30, JetStreamMaxMemory: 1 << 30, StoreDir: t.TempDir(), NoLog: true, NoSigs: true}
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
	bus.AutoCreate = true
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
	bus.AutoCreate = true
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

func connect(t *testing.T, url string) *natsbus.Bus {
	t.Helper()
	bus, err := natsbus.Connect(url, "test", "", slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(bus.Close)
	return bus
}

// R1: without WM_NATS_AUTO_CREATE the bus never creates streams or durables.
func TestR1_NoStreamOrDurableCreationWithoutAutoCreate(t *testing.T) {
	url := runServer(t)
	bus := connect(t, url)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err := bus.EnsureStreams(ctx)
	if err == nil || !strings.Contains(err.Error(), "WM_CTRL") {
		t.Fatalf("expected missing-stream error naming WM_CTRL, got %v", err)
	}
	if _, err := bus.JS.Stream(ctx, "WM_EVENTS"); !errors.Is(err, jetstream.ErrStreamNotFound) {
		t.Fatalf("stream must not be created: %v", err)
	}
	// provision like infra/nats, then the bus binds to the existing durable
	admin := connect(t, url)
	admin.AutoCreate = true
	if err := admin.EnsureStreams(ctx); err != nil {
		t.Fatal(err)
	}
	if err := bus.EnsureStreams(ctx); err != nil {
		t.Fatalf("existing streams must verify: %v", err)
	}
	h := func(context.Context, string, []byte) error { return nil }
	if err := bus.Consume(ctx, "WM_EVENTS", "gateway-events", "wm.event.detected.>", h); err == nil {
		t.Fatal("missing durable must fail without auto-create")
	}
	if _, err := admin.JS.CreateOrUpdateConsumer(ctx, "WM_EVENTS", natsbus.ConsumerConfig("gateway-events", "wm.event.detected.>")); err != nil {
		t.Fatal(err)
	}
	if err := bus.Consume(ctx, "WM_EVENTS", "gateway-events", "wm.event.detected.>", h); err != nil {
		t.Fatalf("bind to provisioned durable: %v", err)
	}
}

// R1: stream layout, ack_wait/backoff and the clip.request subject.
func TestR1_StreamLayoutAndConsumerConfig(t *testing.T) {
	url := runServer(t)
	bus := connect(t, url)
	bus.AutoCreate = true
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := bus.EnsureStreams(ctx); err != nil {
		t.Fatal(err)
	}
	cmd, _ := bus.JS.Stream(ctx, "WM_CMD")
	ci, _ := cmd.Info(ctx)
	if ci.Config.Retention != jetstream.WorkQueuePolicy || ci.Config.Subjects[0] != "wm.cmd.clip.request.>" {
		t.Fatalf("WM_CMD must be a work-queue for clip requests: %+v", ci.Config)
	}
	ctrl, _ := bus.JS.Stream(ctx, "WM_CTRL")
	ti, _ := ctrl.Info(ctx)
	if ti.Config.Retention != jetstream.LimitsPolicy || ti.Config.MaxAge != 24*time.Hour || len(ti.Config.Subjects) != 3 {
		t.Fatalf("WM_CTRL config: %+v", ti.Config)
	}
	c := natsbus.ConsumerConfig("gateway-clip-ready", "wm.cmd.clip.ready.>")
	want := []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second, 60 * time.Second, 120 * time.Second, 300 * time.Second, 600 * time.Second}
	if c.AckWait != 30*time.Second || c.MaxDeliver != 8 || len(c.BackOff) != len(want) {
		t.Fatalf("consumer config %+v", c)
	}
	for i := range want {
		if c.BackOff[i] != want[i] {
			t.Fatalf("backoff[%d]=%s", i, c.BackOff[i])
		}
	}
	if _, err := bus.JS.CreateOrUpdateConsumer(ctx, "WM_CTRL", c); err != nil {
		t.Fatalf("durable on WM_CTRL: %v", err)
	}
	if s := app.ClipRequestSubject("t1", "c1"); s != "wm.cmd.clip.request.t1.c1" {
		t.Fatal(s)
	}
	if err := bus.Publish(ctx, app.ClipRequestSubject("t1", "c1"), "r1", map[string]any{"x": 1}); err != nil {
		t.Fatalf("clip request must land on WM_CMD: %v", err)
	}
}

// R1: per-replica ephemeral ordered consumers each see every fan-out message.
func TestR1_OrderedFanOutConsumers(t *testing.T) {
	url := runServer(t)
	b1, b2 := connect(t, url), connect(t, url)
	b1.AutoCreate = true
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := b1.EnsureStreams(ctx); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	got := map[string]int{}
	for name, b := range map[string]*natsbus.Bus{"r1": b1, "r2": b2} {
		name := name
		if err := b.ConsumeOrdered(ctx, "WM_CTRL", name, []string{"wm.cmd.emergency.>", "wm.cmd.config.changed.>"}, func(_ context.Context, _ string, _ []byte) error {
			mu.Lock()
			got[name]++
			mu.Unlock()
			return errors.New("handler errors are logged, never redelivered")
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, s := range []string{"wm.cmd.emergency.global", "wm.cmd.config.changed.t1"} {
		if err := b1.Publish(ctx, s, "", map[string]any{"x": 1}); err != nil {
			t.Fatal(err)
		}
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		ok := got["r1"] == 2 && got["r2"] == 2
		mu.Unlock()
		if ok {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("fan-out deliveries: %v", got)
}

// R1: a handler running longer than ack_wait keeps its message via in-progress acks.
func TestR1_InProgressAckKeepsLongHandler(t *testing.T) {
	url := runServer(t)
	bus := connect(t, url)
	bus.AutoCreate = true
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := bus.EnsureStreams(ctx); err != nil {
		t.Fatal(err)
	}
	cfg := natsbus.ConsumerConfig("slow", "wm.alert.delivery.>")
	cfg.AckWait, cfg.BackOff = 300*time.Millisecond, nil
	if _, err := bus.JS.CreateOrUpdateConsumer(ctx, "WM_ALERTS", cfg); err != nil {
		t.Fatal(err)
	}
	bus.AutoCreate = false // bind to the short-ack-wait durable created above
	restore := natsbus.SetInProgressEvery(100 * time.Millisecond)
	defer restore()
	var mu sync.Mutex
	calls := 0
	if err := bus.Consume(ctx, "WM_ALERTS", "slow", "wm.alert.delivery.>", func(context.Context, string, []byte) error {
		mu.Lock()
		calls++
		mu.Unlock()
		time.Sleep(time.Second) // > 3x ack_wait
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := bus.Publish(ctx, "wm.alert.delivery.t1", "slow-1", map[string]any{"x": 1}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * time.Second)
	mu.Lock()
	defer mu.Unlock()
	if calls != 1 {
		t.Fatalf("message redelivered despite in-progress acks: calls=%d", calls)
	}
}

// R7: POST /admin/dlq/replay re-publishes dead letters to their origin subject.
func TestDLQReplayRepublishesToOrigin(t *testing.T) {
	url := runServer(t)
	bus := connect(t, url)
	bus.AutoCreate = true
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := bus.EnsureStreams(ctx); err != nil {
		t.Fatal(err)
	}
	for i, origin := range []string{"wm.alert.delivery.t1", "wm.health.camera.t1", "wm.alert.delivery.t2"} {
		if err := bus.Publish(ctx, "wm.dlq."+origin, "", map[string]any{"schema_version": 1, "origin_subject": origin, "error": "db down", "attempts": 8,
			"payload": map[string]any{"n": i}, "msg_id": fmt.Sprintf("m-%d", i), "at": time.Now().UTC().Format(time.RFC3339Nano)}); err != nil {
			t.Fatal(err)
		}
	}
	dry, err := bus.ReplayDLQ(ctx, "wm.alert.delivery.>", 0, 10, true)
	if err != nil || dry.Replayed != 2 || dry.Skipped != 1 || dry.Scanned != 3 {
		t.Fatalf("dry run: %+v %v", dry, err)
	}
	res, err := bus.ReplayDLQ(ctx, "wm.alert.delivery.>", 0, 10, false)
	if err != nil || res.Replayed != 2 || len(res.Subjects) != 2 {
		t.Fatalf("replay: %+v %v", res, err)
	}
	cons, _ := bus.JS.OrderedConsumer(ctx, "WM_ALERTS", jetstream.OrderedConsumerConfig{FilterSubjects: []string{"wm.alert.delivery.>"}})
	got := 0
	for got < 2 {
		m, err := cons.Next(jetstream.FetchMaxWait(5 * time.Second))
		if err != nil {
			t.Fatalf("replayed message missing: %v", err)
		}
		var p map[string]any
		_ = json.Unmarshal(m.Data(), &p)
		if _, ok := p["n"]; !ok {
			t.Fatalf("original payload expected: %s", m.Data())
		}
		got++
	}
	// replay again within the duplicate window is de-duplicated by msg id
	if _, err := bus.ReplayDLQ(ctx, "wm.alert.delivery.>", 0, 10, false); err != nil {
		t.Fatal(err)
	}
	st, _ := bus.JS.Stream(ctx, "WM_ALERTS")
	info, _ := st.Info(ctx)
	if info.State.Msgs != 2 {
		t.Fatalf("duplicate replay must be de-duplicated: %d msgs", info.State.Msgs)
	}
}
