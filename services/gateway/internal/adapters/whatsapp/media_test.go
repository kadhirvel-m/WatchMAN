package whatsapp

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestMediaClientFetchesWithBearerAndGuardsHost(t *testing.T) {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/v21.0/M1":
			_, _ = w.Write([]byte(`{"url":"` + srv.URL + `/cdn/M1","mime_type":"audio/ogg","file_size":5}`))
		case "/v21.0/EVIL":
			_, _ = w.Write([]byte(`{"url":"http://169.254.169.254/latest","mime_type":"audio/ogg"}`))
		case "/v21.0/BIG":
			_, _ = w.Write([]byte(`{"url":"` + srv.URL + `/cdn/M1","mime_type":"audio/ogg","file_size":999999}`))
		case "/cdn/M1":
			_, _ = w.Write([]byte("HELLO"))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	c := &MediaClient{Base: srv.URL + "/v21.0", Token: "tok", MaxBytes: 1000, AllowHost: func(h string) bool { return h == u.Hostname() }}
	body, mime, size, err := c.FetchMedia(context.Background(), "M1")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(body)
	_ = body.Close()
	if string(b) != "HELLO" || mime != "audio/ogg" || size != 5 {
		t.Fatalf("%q %s %d", b, mime, size)
	}
	if _, _, _, err := c.FetchMedia(context.Background(), "EVIL"); err == nil || !strings.Contains(err.Error(), "not allowed") {
		t.Fatalf("SSRF guard: %v", err)
	}
	if _, _, _, err := c.FetchMedia(context.Background(), "BIG"); err != ErrMediaTooLarge {
		t.Fatalf("size guard: %v", err)
	}
	if _, _, _, err := c.FetchMedia(context.Background(), "NOPE"); err != ErrMediaNotFound {
		t.Fatalf("not found: %v", err)
	}
	if !DefaultAllowHost("lookaside.fbsbx.com") || DefaultAllowHost("evil.com") {
		t.Fatal("default host allowlist")
	}
}
