package streamgw

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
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
	b, at, err := c.Snapshot(context.Background(), "", "cam-1", "sub")
	if err != nil || len(b) != 4 || at.Format("15:04") != "10:00" {
		t.Fatalf("%v %d %v", err, len(b), at)
	}
	c.Token = "bad"
	if _, _, err := c.Snapshot(context.Background(), "", "cam-1", "sub"); err == nil {
		t.Fatal("auth failure must error")
	}
	if got := New("http://stream-gateway-{shard}.h:8090", 3, "").BaseURL("cam-1"); !strings.HasPrefix(got, "http://stream-gateway-") || strings.Contains(got, "{shard}") {
		t.Fatal(got)
	}
}

// fakeStreamGateway mirrors services/stream-gateway/src/http.rs snapshot():
// bearer auth, tenant scope (404 on mismatch), quality=sub|main (400 else),
// image/jpeg body with X-WM-Frame-Ts in RFC 3339 millisecond UTC.
func fakeStreamGateway(t *testing.T, camID, tenantID string, frameTs time.Time) *httptest.Server {
	route := regexp.MustCompile(`^/v1/cameras/([^/]+)/snapshot\.jpg$`)
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer itok" {
			w.WriteHeader(401)
			return
		}
		m := route.FindStringSubmatch(r.URL.Path)
		if m == nil || m[1] != camID {
			w.WriteHeader(404)
			return
		}
		if tn := r.Header.Get("X-WM-Tenant-Id"); tn != "" && tn != tenantID {
			w.WriteHeader(404)
			return
		}
		if q := r.URL.Query().Get("quality"); q != "" && q != "sub" && q != "main" {
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("x-wm-frame-ts", frameTs.UTC().Format("2006-01-02T15:04:05.000Z07:00"))
		w.Header().Set("x-wm-quality", "sub")
		_, _ = w.Write([]byte{0xFF, 0xD8, 0xFF, 0xD9})
	}))
}

// Contract test (contracts §2): the gateway's snapshot proxy calls exactly
// GET /v1/cameras/{id}/snapshot.jpg with the internal bearer and the tenant
// scope, and takes the capture time from X-WM-Frame-Ts.
func TestSnapshotContract(t *testing.T) {
	const cam, tenant = "33333333-3333-4333-8333-333333333333", "11111111-1111-4111-8111-111111111111"
	ts := time.Date(2026, 12, 2, 9, 15, 30, 123e6, time.UTC)
	srv := fakeStreamGateway(t, cam, tenant, ts)
	defer srv.Close()
	c := New(srv.URL, 1, "itok")
	b, at, err := c.Snapshot(context.Background(), tenant, cam, "main")
	if err != nil || len(b) != 4 || !at.Equal(ts) {
		t.Fatalf("%v %d %v", err, len(b), at)
	}
	if _, _, err := c.Snapshot(context.Background(), "22222222-2222-4222-8222-222222222222", cam, "sub"); err == nil {
		t.Fatal("another tenant's camera must not be served")
	}
	if _, _, err := c.Snapshot(context.Background(), tenant, cam, "bogus"); err != nil {
		t.Fatal("unknown quality must be normalised to sub, not sent through:", err)
	}
}

// TestStreamGatewayContract pins the route and header names against the
// stream-gateway source so either side drifting fails CI.
func TestStreamGatewayContract(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "stream-gateway", "src", "http.rs"))
	if err != nil {
		t.Skip("stream-gateway source not present:", err)
	}
	s := string(src)
	if !strings.Contains(s, `"/v1/cameras/{camera_id}/snapshot.jpg"`) {
		t.Fatal("stream-gateway no longer serves /v1/cameras/{camera_id}/snapshot.jpg")
	}
	if !strings.Contains(strings.ToLower(s), `"`+strings.ToLower(FrameTsHeader)+`"`) {
		t.Fatalf("stream-gateway no longer emits %s", FrameTsHeader)
	}
	if !strings.Contains(s, "rfc3339_ms(ts)") {
		t.Fatal("X-WM-Frame-Ts must stay RFC 3339 with milliseconds")
	}
	if !strings.Contains(SnapshotPathFmt, "/v1/cameras/%s/snapshot.jpg") {
		t.Fatalf("path drift: %q", SnapshotPathFmt)
	}
	tenantHeader := regexp.MustCompile(`TENANT_HEADER\s*(?::\s*&str)?\s*=\s*"([^"]+)"`)
	all, _ := filepath.Glob(filepath.Join("..", "..", "..", "..", "stream-gateway", "src", "*.rs"))
	found := false
	for _, f := range all {
		b, _ := os.ReadFile(f)
		if m := tenantHeader.FindSubmatch(b); m != nil {
			found = true
			if !strings.EqualFold(string(m[1]), TenantHeader) {
				t.Fatalf("tenant header drift: %s vs %s", m[1], TenantHeader)
			}
		}
	}
	if !found {
		t.Fatal("stream-gateway TENANT_HEADER constant not found")
	}
}

// Contract test (contracts §2): reconnect is POST /v1/cameras/{id}/reconnect on
// the owning shard with the internal bearer and the tenant scope; 202 →
// reconnecting, 404 → not loaded, 503 → busy (retryable).
func TestReconnectContract(t *testing.T) {
	const cam, tenant = "33333333-3333-4333-8333-333333333333", "11111111-1111-4111-8111-111111111111"
	busy := false
	var hits []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits = append(hits, r.Method+" "+r.URL.Path)
		if r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer itok" {
			w.WriteHeader(401)
			return
		}
		if r.URL.Path != "/shard-"+itoa(Shard(cam, 4))+"/v1/cameras/"+cam+"/reconnect" || r.Header.Get("X-WM-Tenant-Id") != tenant {
			w.WriteHeader(404)
			return
		}
		if busy {
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(202)
		_, _ = w.Write([]byte(`{"camera_id":"` + cam + `","status":"reconnecting"}`))
	}))
	defer srv.Close()
	c := New(srv.URL+"/shard-{shard}", 4, "itok")
	res, err := c.Reconnect(context.Background(), tenant, cam)
	if err != nil || res.Status != "reconnecting" || res.Shard != Shard(cam, 4) {
		t.Fatalf("%+v %v (%v)", res, err, hits)
	}
	if _, err := c.Reconnect(context.Background(), "22222222-2222-4222-8222-222222222222", cam); err != ErrCameraNotLoaded {
		t.Fatalf("other tenant must be 404/not loaded: %v", err)
	}
	busy = true
	if _, err := c.Reconnect(context.Background(), tenant, cam); err == nil || !strings.Contains(err.Error(), "busy") {
		t.Fatalf("busy: %v", err)
	}
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "stream-gateway", "src", "http.rs"))
	if err == nil && !strings.Contains(string(src), `"/v1/cameras/{camera_id}/reconnect"`) {
		t.Fatal("stream-gateway no longer serves POST /v1/cameras/{camera_id}/reconnect")
	}
}

func itoa(n int) string { return strconv.Itoa(n) }
