package app

import (
	"fmt"
	"testing"
	"time"
)

func TestTouchCacheIsBoundedLRUWithTTL(t *testing.T) {
	c := newTouchCache(3, time.Minute)
	t0 := time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	for i := 0; i < 5; i++ {
		c.Store(fmt.Sprint("s", i), t0)
	}
	if c.Len() != 3 {
		t.Fatalf("len = %d, want 3 (bounded)", c.Len())
	}
	if _, ok := c.Load("s0", t0); ok {
		t.Fatal("oldest entry must be evicted")
	}
	if _, ok := c.Load("s2", t0); !ok {
		t.Fatal("s2 should still be present")
	}
	c.Store("s5", t0) // s3 is now least recently used (s2 was just read)
	if _, ok := c.Load("s3", t0); ok {
		t.Fatal("LRU order not respected")
	}
	if _, ok := c.Load("s2", t0.Add(2*time.Minute)); ok {
		t.Fatal("expired entry must not be returned")
	}
	if c.Len() != 2 {
		t.Fatalf("expired entry must be dropped, len = %d", c.Len())
	}
	c.Delete("s4")
	if _, ok := c.Load("s4", t0); ok {
		t.Fatal("deleted entry returned")
	}
}
