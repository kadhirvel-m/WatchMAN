package streamgw

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestShardMatchesVisionWorker(t *testing.T) {
	// fnv1a32("33333333-3333-4333-8333-333333333333") — same function as vision-worker sharding.py
	if Shard("33333333-3333-4333-8333-333333333333", 1) != 0 {
		t.Fatal("single shard")
	}
	a := Shard("33333333-3333-4333-8333-333333333333", 4)
	if a != Shard(" 33333333-3333-4333-8333-333333333333 ", 4) || a != Shard(strings.ToUpper("33333333-3333-4333-8333-333333333333"), 4) {
		t.Fatal("shard must normalise case/space")
	}
	// known FNV-1a 32 vector: fnv1a32("a") = 0xe40c292c
	if Shard("a", 1<<31) != int(uint32(0xe40c292c)%uint32(1<<31)) {
		t.Fatal("fnv1a32 vector")
	}
}

func TestSnapshotFromOwningShard(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer itok" || !strings.HasSuffix(r.URL.Path, "/snapshot.jpg") || r.URL.Query().Get("quality") != "sub" {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("X-WM-Frame-Ts", "2026-12-01T10:00:00.000Z")
		_, _ = w.Write([]byte{0xFF, 0xD8, 0xFF, 0xD9})
	}))
	defer srv.Close()
	c := New(srv.URL+"/{shard}/..", 1, "itok")
	c.URLTemplate = srv.URL
	b, at, err := c.Snapshot(context.Background(), "cam-1", "sub")
	if err != nil || len(b) != 4 || at.Format("15:04") != "10:00" {
		t.Fatalf("%v %d %v", err, len(b), at)
	}
	c.Token = "bad"
	if _, _, err := c.Snapshot(context.Background(), "cam-1", "sub"); err == nil {
		t.Fatal("auth failure must error")
	}
	if got := New("http://stream-gateway-{shard}.h:8090", 3, "").BaseURL("cam-1"); !strings.HasPrefix(got, "http://stream-gateway-") || strings.Contains(got, "{shard}") {
		t.Fatal(got)
	}
}
