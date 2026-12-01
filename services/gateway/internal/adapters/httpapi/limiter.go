package httpapi

import (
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
