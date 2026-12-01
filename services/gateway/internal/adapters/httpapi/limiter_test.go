package httpapi

import (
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
	if !l.Allow("a") || !l.Allow("a") || l.Allow("a") || !l.Allow("b") {
		t.Fatal("token bucket")
	}
	l.Evict()
}
