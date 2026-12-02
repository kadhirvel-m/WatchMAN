package natsbus_test

import (
	"context"
	"io"
	"log/slog"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/adapters/httpapi"
	"github.com/watchman/gateway/internal/adapters/natsbus"
)

// The KV-backed limiter enforces one token bucket across replicas: N
// gateway processes with burst 5 admit 5 requests in total, not 5 each.
func TestKVRateStoreSharedAcrossReplicas(t *testing.T) {
	url := runServer(t)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	var stores []*natsbus.KVRateStore
	for i := 0; i < 3; i++ {
		b, err := natsbus.Connect(url, "rl", "", log)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(b.NC.Close)
		stores = append(stores, natsbus.NewKVRateStore(b.JS, "WM_RATELIMIT_TEST", true))
	}
	ctx := context.Background()
	now := time.Now()
	var allowed atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 15; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ok, err := stores[i%3].TakeGCRA(ctx, "rl.ip.k1", time.Hour, 5, now)
			if err != nil {
				t.Error(err)
			}
			if ok {
				allowed.Add(1)
			}
		}(i)
	}
	wg.Wait()
	if n := allowed.Load(); n != 5 {
		t.Fatalf("burst 5 across replicas, allowed %d", n)
	}
	// refill: one token per interval
	if ok, _ := stores[0].TakeGCRA(ctx, "rl.ip.k1", time.Hour, 5, now.Add(61*time.Minute)); !ok {
		t.Fatal("token must refill after one interval")
	}
	if ok, _ := stores[1].TakeGCRA(ctx, "rl.ip.k1", time.Hour, 5, now.Add(61*time.Minute)); ok {
		t.Fatal("only one token refilled")
	}

	// Through the HTTP-layer SharedLimiter on two "replicas".
	a := httpapi.NewSharedLimiter(stores[0], "principal", 0.001, 2)
	b := httpapi.NewSharedLimiter(stores[1], "principal", 0.001, 2)
	if !a.AllowCtx(ctx, "u:1") || !b.AllowCtx(ctx, "u:1") || a.AllowCtx(ctx, "u:1") || b.AllowCtx(ctx, "u:1") {
		t.Fatal("shared limiter must enforce one bucket across replicas")
	}
}

// A bucket that infra has not provisioned (no auto-create) is an error the
// limiter turns into a local fallback.
func TestKVRateStoreMissingBucket(t *testing.T) {
	url := runServer(t)
	b, err := natsbus.Connect(url, "rl", "", slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer b.NC.Close()
	st := natsbus.NewKVRateStore(b.JS, "", false)
	if _, err := st.TakeGCRA(context.Background(), "rl.x", time.Second, 1, time.Now()); err == nil {
		t.Fatal("missing bucket must error")
	}
	fallbacks := 0
	l := httpapi.NewSharedLimiter(st, "ip", 0.001, 1)
	l.OnFallback = func(string, error) { fallbacks++ }
	if !l.AllowCtx(context.Background(), "k") || l.AllowCtx(context.Background(), "k") || fallbacks != 1 {
		t.Fatalf("local fallback must still limit (fallbacks=%d)", fallbacks)
	}
}
