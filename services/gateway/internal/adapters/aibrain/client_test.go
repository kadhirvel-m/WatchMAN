package aibrain

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/watchman/gateway/internal/ports"
)

func TestAssistantQuerySendsInternalBearer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer itok" || r.URL.Path != "/v1/assistant/query" || r.Header.Get("X-WM-Tenant-Id") != "t1" {
			w.WriteHeader(401)
			return
		}
		var req ports.AssistantRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Text == "slow down" {
			w.WriteHeader(429)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"answer": "ok " + req.UserID, "parts": []any{map[string]any{"type": "text", "text": "ok"}}})
	}))
	defer srv.Close()
	c := New(srv.URL, "itok")
	res, err := c.AssistantQuery(context.Background(), ports.AssistantRequest{TenantID: "t1", UserID: "u1", Text: "hi", Locale: "en"})
	if err != nil || res.Answer != "ok u1" || len(res.Parts) != 1 {
		t.Fatalf("%v %+v", err, res)
	}
	if _, err := c.AssistantQuery(context.Background(), ports.AssistantRequest{TenantID: "t1", Text: "slow down"}); err == nil {
		t.Fatal("429 must error")
	}
	bad := New(srv.URL, "wrong")
	if _, err := bad.AssistantQuery(context.Background(), ports.AssistantRequest{TenantID: "t1", Text: "x"}); err == nil {
		t.Fatal("401 must error")
	}
}

func TestProviderTestProxiesWithInternalBearer(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/providers/test" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(401)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		if got["provider"] == "nope" {
			w.WriteHeader(422)
			return
		}
		_, _ = w.Write([]byte(`{"provider":"sarvam","ok":true,"latency_ms":412}`))
	}))
	defer srv.Close()
	c := New(srv.URL, "tok")
	out, err := c.TestProvider(context.Background(), "sarvam", "chat", "")
	if err != nil || out["ok"] != true || got["capability"] != "chat" {
		t.Fatalf("%v %v %v", out, err, got)
	}
	if _, err := c.TestProvider(context.Background(), "nope", "", ""); err == nil {
		t.Fatal("422 must be a validation error")
	}
	c.Token = "bad"
	if _, err := c.TestProvider(context.Background(), "sarvam", "", ""); err == nil {
		t.Fatal("401 must error")
	}
}
