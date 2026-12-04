package notifierclient

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/ports"
)

func TestSendShipmentProof(t *testing.T) {
	var got shareReq
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" || r.URL.Path != "/internal/v1/shares/whatsapp" || r.Header.Get("Idempotency-Key") != "share:s1" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = w.Write([]byte(`{"message_id":"wamid.X","status":"sent"}`))
	}))
	defer srv.Close()
	c := New(srv.URL+"/", "tok")
	id, err := c.SendShipmentProof(context.Background(), ports.ShipmentProofMessage{TenantID: "t", ShareID: "s1", Phone: "+919800000001", ContactName: "Ravi",
		Locale: "ta", Reference: "LR-1", SiteName: "Hosur", URL: "https://x/p/abc", ExpiresAt: time.Unix(1_800_000_000, 0)})
	if err != nil || id != "wamid.X" {
		t.Fatalf("%v %s", err, id)
	}
	if got.To != "+919800000001" || got.Locale != "ta" || got.URL != "https://x/p/abc" {
		t.Fatalf("request %+v", got)
	}
}

func TestSendShipmentProofError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"detail":"whatsapp not configured"}`))
	}))
	defer srv.Close()
	if _, err := New(srv.URL, "tok").SendShipmentProof(context.Background(), ports.ShipmentProofMessage{ShareID: "s"}); err == nil {
		t.Fatal("expected error")
	}
	if New("", "x") != nil {
		t.Fatal("empty base must give nil")
	}
}
