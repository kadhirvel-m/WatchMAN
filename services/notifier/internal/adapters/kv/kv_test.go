package kv_test

import (
	"context"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/watchman/notifier/internal/adapters/kv"
	"github.com/watchman/notifier/internal/ports"
)

func js(t *testing.T, dir string) (jetstream.JetStream, func()) {
	opts := &server.Options{Host: "127.0.0.1", Port: -1, JetStream: true, StoreDir: dir, NoLog: true, NoSigs: true}
	s, err := server.NewServer(opts)
	if err != nil {
		t.Fatal(err)
	}
	go s.Start()
	if !s.ReadyForConnections(10 * time.Second) {
		t.Fatal("not ready")
	}
	nc, err := nats.Connect(s.ClientURL())
	if err != nil {
		t.Fatal(err)
	}
	j, _ := jetstream.New(nc)
	return j, func() { nc.Close(); s.Shutdown(); s.WaitForShutdown() }
}

// TestDurableTimersSurviveServerRestart: jobs written to KV are reloaded after
// a full NATS + notifier restart (N03 timers are durable).
func TestDurableTimersSurviveServerRestart(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	j1, stop := js(t, dir)
	s, err := kv.Open(ctx, j1, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	due := time.Now().Add(2 * time.Minute).UTC()
	if err := s.Put(ctx, ports.Job{ID: "a.x.u.whatsapp.1", Kind: ports.KindAlert, Channel: "whatsapp", DueAt: due, Level: 1}); err != nil {
		t.Fatal(err)
	}
	ok, err := s.Claim(ctx, "a.x.u.whatsapp.1", "r1", time.Minute)
	if err != nil || !ok {
		t.Fatal("first claim must succeed", err)
	}
	if ok, _ := s.Claim(ctx, "a.x.u.whatsapp.1", "r2", time.Minute); ok {
		t.Fatal("second replica must not claim a leased job")
	}
	if first, _ := s.FirstSeen(ctx, "alert:1", time.Hour); !first {
		t.Fatal("first seen")
	}
	if first, _ := s.FirstSeen(ctx, "alert:1", time.Hour); first {
		t.Fatal("dedupe")
	}
	if n, err := s.AddDigest(ctx, "u1", ports.DigestItem{AlertID: "a"}); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if n, _ := s.AddDigest(ctx, "u1", ports.DigestItem{AlertID: "b"}); n != 2 {
		t.Fatal("digest append")
	}
	_ = s.TouchSession(ctx, "+919800000010", time.Now())
	_ = s.MarkAcked(ctx, "alert-2", "ack")
	stop()

	j2, stop2 := js(t, dir)
	defer stop2()
	ctx2, cancel := context.WithCancel(ctx)
	defer cancel()
	s2, err := kv.Open(ctx2, j2, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	jobs, _ := s2.List(ctx)
	if len(jobs) != 1 || !jobs[0].DueAt.Equal(due) || jobs[0].Level != 1 {
		t.Fatalf("job not restored: %+v", jobs)
	}
	if acked, _ := s2.Acked(ctx, "alert-2"); !acked {
		t.Fatal("ack state lost")
	}
	if _, ok, _ := s2.LastInbound(ctx, "+919800000010"); !ok {
		t.Fatal("session lost")
	}
	items, _ := s2.TakeDigest(ctx, "u1")
	if len(items) != 2 {
		t.Fatalf("digest lost: %v", items)
	}
	if err := s2.Delete(ctx, "a.x.u.whatsapp.1"); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	if jobs, _ := s2.List(ctx); len(jobs) != 0 {
		t.Fatal("delete")
	}
}

// R1: in prod the notifier binds to KV buckets provisioned by infra/nats and never creates them.
func TestR1_KVBucketsNotCreatedWithoutAutoCreate(t *testing.T) {
	ctx := context.Background()
	j, stop := js(t, t.TempDir())
	defer stop()
	if _, err := kv.OpenWith(ctx, j, time.Minute, false); err == nil {
		t.Fatal("missing buckets must fail without auto-create")
	}
	if _, err := j.KeyValue(ctx, kv.JobsBucket); err == nil {
		t.Fatal("bucket must not have been created")
	}
	for _, c := range kv.BucketConfigs(time.Minute) {
		if _, err := j.CreateKeyValue(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := kv.OpenWith(ctx, j, time.Minute, false); err != nil {
		t.Fatalf("bind to provisioned buckets: %v", err)
	}
}

// TestJSONStateCompareAndSet: incident documents use revision CAS so two
// replicas grouping alerts concurrently cannot overwrite each other (BL-06).
func TestJSONStateCompareAndSet(t *testing.T) {
	ctx := context.Background()
	j, stop := js(t, t.TempDir())
	defer stop()
	s, err := kv.Open(ctx, j, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	var v map[string]int
	if _, ok, err := s.GetJSON(ctx, "inc.open.t.s", &v); err != nil || ok {
		t.Fatalf("absent doc: ok=%v err=%v", ok, err)
	}
	rev, err := s.PutJSON(ctx, "inc.open.t.s", map[string]int{"n": 1}, 0)
	if err != nil || rev == 0 {
		t.Fatal("create", err)
	}
	if _, err := s.PutJSON(ctx, "inc.open.t.s", map[string]int{"n": 9}, 0); err != ports.ErrConflict {
		t.Fatal("second create must conflict", err)
	}
	rev2, err := s.PutJSON(ctx, "inc.open.t.s", map[string]int{"n": 2}, rev)
	if err != nil {
		t.Fatal("update", err)
	}
	if _, err := s.PutJSON(ctx, "inc.open.t.s", map[string]int{"n": 3}, rev); err != ports.ErrConflict {
		t.Fatal("stale update must conflict", err)
	}
	got, ok, err := s.GetJSON(ctx, "inc.open.t.s", &v)
	if err != nil || !ok || got != rev2 || v["n"] != 2 {
		t.Fatalf("got rev=%d v=%v ok=%v err=%v", got, v, ok, err)
	}
}
