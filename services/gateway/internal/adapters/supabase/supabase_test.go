package supabase

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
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
