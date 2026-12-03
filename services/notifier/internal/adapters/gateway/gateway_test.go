package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/watchman/notifier/internal/ports"
)

func TestTriggerDeterrence(t *testing.T) {
	var got map[string]any
	var hdr http.Header
	code := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/v1/actions" || r.Method != http.MethodPost {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
		hdr = r.Header.Clone()
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(code)
		_, _ = w.Write([]byte(`{"action_id":"a","status":"applied"}`))
	}))
	defer srv.Close()
	c := New(srv.URL+"/", "tok")
	c.Now = func() time.Time { return time.Date(2026, 12, 1, 13, 0, 0, 0, time.UTC) }
	req := ports.DeterrenceRequest{ActionID: "99999999-9999-4999-8999-999999999999", TenantID: "11111111-1111-4111-8111-111111111111",
		SiteID: "22222222-2222-4222-8222-222222222222", AlertID: "01938c4e-0000-7000-8000-000000000001", OutputIDs: []string{"relay-1"},
		MessageKey: "warning_recorded", Trigger: "auto_verified", Reason: "verified"}
	st, err := c.TriggerDeterrence(context.Background(), req)
	if err != nil || st != "applied" {
		t.Fatalf("status %q err %v", st, err)
	}
	if hdr.Get("Authorization") != "Bearer tok" || hdr.Get("Idempotency-Key") != req.ActionID || hdr.Get("X-WM-Tenant-Id") != req.TenantID {
		t.Fatalf("headers: %v", hdr)
	}
	if got["kind"] != "deterrence.trigger" || got["source"] != "system" || got["actor_user_id"] != nil || got["confirmed"] != true {
		t.Fatalf("body: %v", got)
	}
	if _, ok := got["camera_id"]; ok {
		t.Fatal("camera_id omitted when empty")
	}
	for c2, want := range map[int]string{http.StatusNotImplemented: "unavailable", http.StatusNotFound: "unavailable", http.StatusForbidden: "rejected"} {
		code = c2
		if st, err := c.TriggerDeterrence(context.Background(), req); err != nil || st != want {
			t.Fatalf("%d: %q %v", c2, st, err)
		}
	}
	code = http.StatusBadGateway
	if _, err := c.TriggerDeterrence(context.Background(), req); err == nil {
		t.Fatal("5xx is retryable error")
	} else if pe, ok := ports.AsProviderError(err); !ok || pe.Permanent {
		t.Fatalf("5xx must be transient: %v", err)
	}
}
