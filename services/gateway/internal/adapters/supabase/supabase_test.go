package supabase

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/ports"
)

func TestSignedURLAndInvite(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") != "svc" || r.Header.Get("Authorization") != "Bearer svc" {
			w.WriteHeader(401)
			return
		}
		switch {
		case strings.HasPrefix(r.URL.Path, "/storage/v1/object/sign/clips/"):
			var b map[string]any
			_ = json.NewDecoder(r.Body).Decode(&b)
			if b["expiresIn"].(float64) != 600 {
				w.WriteHeader(400)
				return
			}
			_, _ = w.Write([]byte(`{"signedURL":"/object/sign/clips/t/c.mp4?token=abc"}`))
		case r.URL.Path == "/auth/v1/invite":
			_, _ = w.Write([]byte(`{"id":"11111111-1111-4111-8111-111111111111"}`))
		case r.URL.Path == "/auth/v1/admin/users":
			_, _ = w.Write([]byte(`{"id":"22222222-2222-4222-8222-222222222222"}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer ts.Close()
	c := New(ts.URL, "svc")
	u, err := c.SignedURL(context.Background(), "clips", "t/c.mp4", 10*time.Minute)
	if err != nil || u != ts.URL+"/storage/v1/object/sign/clips/t/c.mp4?token=abc" {
		t.Fatalf("%s %v", u, err)
	}
	if _, err := c.SignedURL(context.Background(), "clips", "../etc/passwd", time.Minute); err == nil {
		t.Fatal("path traversal must be rejected")
	}
	if id, err := c.InviteUser(context.Background(), "a@b.in", "", "A", ""); err != nil || !strings.HasPrefix(id, "1111") {
		t.Fatal(id, err)
	}
	if id, err := c.InviteUser(context.Background(), "", "+919800000000", "B", ""); err != nil || !strings.HasPrefix(id, "2222") {
		t.Fatal(id, err)
	}
	bad := New(ts.URL, "wrong")
	if _, err := bad.SignedURL(context.Background(), "clips", "t/c.mp4", time.Minute); err == nil {
		t.Fatal("auth errors must surface")
	}
}

func TestUploadObject(t *testing.T) {
	var got []byte
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") != "svc" || r.Method != http.MethodPost || r.URL.Path != "/storage/v1/object/snapshots/t1/s1/c1/2026/12/01/live-1.jpg" ||
			r.Header.Get("Content-Type") != "image/jpeg" || r.Header.Get("x-upsert") != "false" {
			w.WriteHeader(400)
			return
		}
		buf := make([]byte, 10)
		n, _ := r.Body.Read(buf)
		got = buf[:n]
		_, _ = w.Write([]byte(`{"Key":"snapshots/t1/s1/c1/2026/12/01/live-1.jpg"}`))
	}))
	defer ts.Close()
	c := New(ts.URL, "svc")
	if err := c.Upload(context.Background(), "snapshots", "t1/s1/c1/2026/12/01/live-1.jpg", "image/jpeg", []byte{0xFF, 0xD8}); err != nil || len(got) != 2 {
		t.Fatalf("%v %v", err, got)
	}
	if err := c.Upload(context.Background(), "snapshots", "../x", "image/jpeg", nil); err == nil {
		t.Fatal("traversal must be refused")
	}
	if err := c.Upload(context.Background(), "clips", "a/b", "video/mp4", nil); err == nil {
		t.Fatal("non-2xx must error")
	}
}

func TestUploadConflictIsErrObjectExists(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(400)
		_, _ = w.Write([]byte(`{"statusCode":"409","error":"Duplicate","message":"The resource already exists"}`))
	}))
	defer srv.Close()
	if err := New(srv.URL, "k").Upload(context.Background(), "exports", "t/invoices/x.pdf", "application/pdf", []byte("%PDF")); !errors.Is(err, ports.ErrObjectExists) {
		t.Fatalf("got %v", err)
	}
}

func TestIsRelativePath(t *testing.T) {
	for s, want := range map[string]bool{"/object/sign/x": true, "//evil.example/x": false, `/\evil.example`: false, "https://x/y": false, "": false} {
		if got := isRelativePath(s); got != want {
			t.Errorf("isRelativePath(%q) = %v, want %v", s, got, want)
		}
	}
}
