package ids

import (
	"testing"
	"time"
)

func TestUUIDs(t *testing.T) {
	seen := map[string]bool{}
	prev := ""
	at := time.Now()
	for i := 0; i < 2000; i++ {
		v := NewV7At(at)
		if !Valid(v) || v[14] != '7' || seen[v] {
			t.Fatalf("bad v7 %s", v)
		}
		if prev != "" && v <= prev {
			t.Fatalf("v7 not monotonic: %s <= %s", v, prev)
		}
		seen[v], prev = true, v
	}
	if v := NewV4(); !Valid(v) || v[14] != '4' {
		t.Fatal(v)
	}
	if _, err := Normalize("nope"); err == nil {
		t.Fatal("invalid uuid accepted")
	}
}
