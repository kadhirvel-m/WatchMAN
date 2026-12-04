package httpapi

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func TestLockoutWindow(t *testing.T) {
	now := time.Now()
	l := NewLockout(3, time.Minute, 10*time.Minute)
	l.Now = func() time.Time { return now }
	l.Fail("ip")
	l.Fail("ip")
	now = now.Add(2 * time.Minute) // old failures expire
	if l.Fail("ip") || l.Blocked("ip") {
		t.Fatal("failures outside the window must not count")
	}
	l.Fail("ip")
	if !l.Fail("ip") || !l.Blocked("ip") {
		t.Fatal("3 failures within the window must lock")
	}
	now = now.Add(11 * time.Minute)
	if l.Blocked("ip") {
		t.Fatal("lock must expire")
	}
}

func TestLimiter(t *testing.T) {
	l := NewLimiter(0.0001, 2)
	first, second, third, other := l.Allow("a"), l.Allow("a"), l.Allow("a"), l.Allow("b")
	if !first || !second || third || !other {
		t.Fatal("token bucket")
	}
	l.Evict()
}

type memRateStore struct {
	mu   sync.Mutex
	tat  map[string]time.Time
	err  error
	slow time.Duration
	hits int
}

func (m *memRateStore) TakeGCRA(ctx context.Context, key string, interval time.Duration, burst int, now time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.hits++
	if m.slow > 0 {
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-time.After(m.slow):
		}
	}
	if m.err != nil {
		return false, m.err
	}
	t := m.tat[key]
	if t.Before(now) {
		t = now
	}
	if t.Add(interval).Sub(now) > time.Duration(burst)*interval {
		return false, nil
	}
	m.tat[key] = t.Add(interval)
	return true, nil
}

func TestSharedLimiterFallbackAndRecovery(t *testing.T) {
	st := &memRateStore{tat: map[string]time.Time{}}
	now := time.Now()
	l := NewSharedLimiter(st, "ip", 0.0001, 2)
	l.Now = func() time.Time { return now }
	falls := 0
	l.OnFallback = func(string, error) { falls++ }
	ctx := context.Background()
	if a1, a2, a3 := l.AllowCtx(ctx, "a"), l.AllowCtx(ctx, "a"), l.AllowCtx(ctx, "a"); !a1 || !a2 || a3 {
		t.Fatal("shared bucket")
	}
	st.err = errors.New("nats: no responders")
	if b1, b2, b3 := l.AllowCtx(ctx, "b"), l.AllowCtx(ctx, "b"), l.AllowCtx(ctx, "b"); !b1 || !b2 || b3 {
		t.Fatal("local fallback must keep limiting")
	}
	if falls != 1 || st.hits != 4 {
		t.Fatalf("store must be skipped during the cool-down: falls=%d hits=%d", falls, st.hits)
	}
	st.err = nil
	now = now.Add(11 * time.Second)
	if !l.AllowCtx(ctx, "c") || st.hits != 5 {
		t.Fatal("store used again after the cool-down")
	}
}

func TestSharedLimiterTimeoutFallsBack(t *testing.T) {
	st := &memRateStore{tat: map[string]time.Time{}, slow: time.Second}
	l := NewSharedLimiter(st, "ip", 1, 1)
	t0 := time.Now()
	if !l.AllowCtx(context.Background(), "k") || time.Since(t0) > 500*time.Millisecond {
		t.Fatal("slow store must fall back within the timeout")
	}
}
