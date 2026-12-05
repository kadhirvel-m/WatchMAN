package storage

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestFetchAndSign(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/storage/v1/object/sign/"):
			_, _ = w.Write([]byte(`{"signedURL":"/object/sign/clips/t/c.mp4?token=x"}`))
		case r.URL.Path == "/big":
			_, _ = w.Write(make([]byte, 2048))
		default:
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte{0xff, 0xd8})
		}
	}))
	defer ts.Close()
	c := New(ts.URL, "k")
	if b, mime, err := c.Fetch(context.Background(), ts.URL+"/snap.jpg", 1024); err != nil || mime != "image/jpeg" || len(b) != 2 {
		t.Fatal(mime, err)
	}
	if _, _, err := c.Fetch(context.Background(), ts.URL+"/big", 1024); err == nil {
		t.Fatal("size cap")
	}
	if _, _, err := c.Fetch(context.Background(), "http://169.254.169.254/latest/meta-data", 1024); err == nil {
		t.Fatal("SSRF: foreign hosts must be refused")
	}
	if u, err := c.SignedURL(context.Background(), "clips", "t/c.mp4", time.Minute); err != nil || !strings.HasPrefix(u, ts.URL+"/storage/v1/object/sign/") {
		t.Fatal(u, err)
	}
}

func TestIsRelativePath(t *testing.T) {
	for s, want := range map[string]bool{"/object/sign/x": true, "//evil.example/x": false, `/\evil.example`: false, "https://x/y": false, "": false} {
		if got := isRelativePath(s); got != want {
			t.Errorf("isRelativePath(%q) = %v, want %v", s, got, want)
		}
	}
}
