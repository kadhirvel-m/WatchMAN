package httpapi_test

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/watchman/notifier/internal/adapters/memory"
	"github.com/watchman/notifier/internal/httpapi"
	"github.com/watchman/notifier/internal/opsalert"
	"github.com/watchman/notifier/internal/platform/telemetry"
)

const tok = "internal-token-0123456789-abcdefghijk"

func TestR5_OpsAlertsRequireInternalTokenAndR8Metrics(t *testing.T) {
	prov := &memory.Providers{}
	m := telemetry.NewMetrics("wm_notifier")
	s := &httpapi.Server{Version: "t", InternalToken: tok, Metrics: m,
		Ops: &opsalert.Relay{WA: prov, State: memory.NewState(time.Now), Phones: []string{"+919800000099"}, Template: "wm_ops_alert", Metrics: m}}
	h := s.Handler()
	body := `{"status":"firing","alerts":[{"status":"firing","labels":{"alertname":"GatewayDown"},"annotations":{"summary":"down"},"fingerprint":"f1"}]}`
	do := func(auth, b string) int {
		r := httptest.NewRequest("POST", "/internal/v1/ops-alerts", strings.NewReader(b))
		if auth != "" {
			r.Header.Set("Authorization", "Bearer "+auth)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if c := do("", body); c != 401 {
		t.Fatalf("no token: %d", c)
	}
	if c := do("wrong", body); c != 401 {
		t.Fatalf("wrong token: %d", c)
	}
	if c := do(tok, "{bad"); c != 400 {
		t.Fatalf("bad payload: %d", c)
	}
	if c := do(tok, body); c != 200 || len(prov.ByChannel("whatsapp")) != 1 {
		t.Fatalf("relay: %d", c)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	out := w.Body.String()
	for _, want := range []string{`wm_notifier_http_requests_total{method="POST",route="/internal/v1/ops-alerts",status="200"} 1`,
		"wm_notifier_http_request_duration_seconds", "wm_notifier_ops_alerts_total"} {
		if !strings.Contains(out, want) {
			t.Errorf("metrics missing %s", want)
		}
	}
	off := (&httpapi.Server{Metrics: telemetry.NewMetrics("wm_notifier")}).Handler()
	w = httptest.NewRecorder()
	off.ServeHTTP(w, httptest.NewRequest("POST", "/internal/v1/ops-alerts", strings.NewReader(body)))
	if w.Code != 503 {
		t.Fatalf("disabled without token: %d", w.Code)
	}
}
