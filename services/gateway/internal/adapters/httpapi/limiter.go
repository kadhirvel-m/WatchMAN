package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// Limiter is a keyed token-bucket limiter with idle eviction (per replica).
type Limiter struct {
	mu    sync.Mutex
	r     rate.Limit
	burst int
	m     map[string]*entry
	ttl   time.Duration
}

type entry struct {
	l    *rate.Limiter
	seen time.Time
}

// NewLimiter returns a limiter allowing rps with burst per key.
func NewLimiter(rps float64, burst int) *Limiter {
	return &Limiter{r: rate.Limit(rps), burst: burst, m: map[string]*entry{}, ttl: 10 * time.Minute}
}

// Allow consumes one token for key.
func (l *Limiter) Allow(key string) bool {
	now := time.Now()
	l.mu.Lock()
	e, ok := l.m[key]
	if !ok {
		if len(l.m) > 100000 {
			l.evictLocked(now)
		}
		e = &entry{l: rate.NewLimiter(l.r, l.burst)}
		l.m[key] = e
	}
	e.seen = now
	l.mu.Unlock()
	return e.l.AllowN(now, 1)
}

func (l *Limiter) evictLocked(now time.Time) {
	for k, e := range l.m {
		if now.Sub(e.seen) > l.ttl {
			delete(l.m, k)
		}
	}
}

// Evict removes idle keys (call periodically).
func (l *Limiter) Evict() {
	l.mu.Lock()
	l.evictLocked(time.Now())
	l.mu.Unlock()
}

// Lockout implements brute-force protection (P07): after Limit failures in
// Window the key is blocked for Lock.
type Lockout struct {
	mu     sync.Mutex
	Limit  int
	Window time.Duration
	Lock   time.Duration
	fails  map[string][]time.Time
	until  map[string]time.Time
	Now    func() time.Time
}

// NewLockout builds a lockout tracker.
func NewLockout(limit int, window, lock time.Duration) *Lockout {
	return &Lockout{Limit: limit, Window: window, Lock: lock, fails: map[string][]time.Time{}, until: map[string]time.Time{}, Now: time.Now}
}

// Blocked reports whether key is locked out.
func (l *Lockout) Blocked(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	u, ok := l.until[key]
	if !ok {
		return false
	}
	if l.Now().After(u) {
		delete(l.until, key)
		return false
	}
	return true
}

// Fail records a failure and reports whether the key is now locked.
func (l *Lockout) Fail(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.Now()
	fs := l.fails[key][:0:0]
	for _, t := range l.fails[key] {
		if now.Sub(t) < l.Window {
			fs = append(fs, t)
		}
	}
	fs = append(fs, now)
	l.fails[key] = fs
	if len(fs) >= l.Limit {
		l.until[key] = now.Add(l.Lock)
		delete(l.fails, key)
		return true
	}
	return false
}

// Success clears failures for key.
func (l *Lockout) Success(key string) {
	l.mu.Lock()
	delete(l.fails, key)
	l.mu.Unlock()
}

// RateStore is cluster-wide token-bucket state (natsbus.KVRateStore).
type RateStore interface {
	TakeGCRA(ctx context.Context, key string, interval time.Duration, burst int, now time.Time) (bool, error)
}

// keyedLimiter is what the rate-limit middlewares use.
type keyedLimiter interface {
	AllowCtx(ctx context.Context, key string) bool
	Evict()
}

// AllowCtx implements keyedLimiter (local only).
func (l *Limiter) AllowCtx(_ context.Context, key string) bool { return l.Allow(key) }

// SharedLimiter enforces the same token bucket across every gateway replica
// through a RateStore. Any store error or a check slower than Timeout falls
// back to the local per-replica limiter, and the store is skipped for
// Cooldown so an outage does not add latency to every request.
type SharedLimiter struct {
	Local    *Limiter
	Store    RateStore
	Scope    string
	Interval time.Duration
	Burst    int
	Timeout  time.Duration
	Cooldown time.Duration
	// OnFallback observes fallbacks (metrics); optional.
	OnFallback func(scope string, err error)
	Now        func() time.Time

	mu        sync.Mutex
	skipUntil time.Time
}

// NewSharedLimiter shares rps/burst per key across replicas.
func NewSharedLimiter(store RateStore, scope string, rps float64, burst int) *SharedLimiter {
	if burst < 1 {
		burst = 1
	}
	return &SharedLimiter{Local: NewLimiter(rps, burst), Store: store, Scope: scope, Interval: time.Duration(float64(time.Second) / rps), Burst: burst,
		Timeout: 50 * time.Millisecond, Cooldown: 10 * time.Second, Now: time.Now}
}

// AllowCtx implements keyedLimiter.
func (s *SharedLimiter) AllowCtx(ctx context.Context, key string) bool {
	now := s.Now()
	s.mu.Lock()
	skip := now.Before(s.skipUntil)
	s.mu.Unlock()
	if s.Store == nil || skip {
		return s.Local.Allow(key)
	}
	sum := sha256.Sum256([]byte(key))
	kvKey := "rl." + s.Scope + "." + hex.EncodeToString(sum[:16]) // KV-safe, bounded, no raw IPs/ids
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.Timeout)
	defer cancel()
	ok, err := s.Store.TakeGCRA(cctx, kvKey, s.Interval, s.Burst, now)
	if err != nil {
		s.mu.Lock()
		s.skipUntil = now.Add(s.Cooldown)
		s.mu.Unlock()
		if s.OnFallback != nil {
			s.OnFallback(s.Scope, err)
		}
		return s.Local.Allow(key)
	}
	if ok {
		s.Local.Allow(key) // mirror so a later fallback starts with this replica's history
	}
	return ok
}

// Evict implements keyedLimiter.
func (s *SharedLimiter) Evict() { s.Local.Evict() }
