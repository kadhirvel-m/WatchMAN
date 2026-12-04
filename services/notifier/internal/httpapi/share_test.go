package httpapi_test

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/watchman/notifier/internal/adapters/memory"
	"github.com/watchman/notifier/internal/engine"
	"github.com/watchman/notifier/internal/httpapi"
	"github.com/watchman/notifier/internal/platform/telemetry"
)

// v1.2.1: POST /internal/v1/shares/whatsapp sends the shipment_proof template.
func TestShareWhatsApp(t *testing.T) {
	prov := &memory.Providers{}
	st := memory.NewState(time.Now)
	eng := engine.New(engine.Engine{State: st, Jobs: memory.NewJobs(time.Now), WA: prov, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Metrics: telemetry.NewMetrics("wm_n_share")})
	h := (&httpapi.Server{Version: "t", InternalToken: tok, Metrics: telemetry.NewMetrics("wm_n_http"), Shares: eng}).Handler()
	body := `{"tenant_id":"11111111-1111-4111-8111-111111111111","share_id":"22222222-2222-4222-8222-222222222222","to":"+919811111111","contact_name":"Ravi",` +
		`"locale":"ta","reference":"LR-77","site_name":"Hosur Hub","url":"https://api.watchman.in/p/abc","expires_at":"2026-12-04T12:00:00Z"}`
	do := func(auth, b string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/internal/v1/shares/whatsapp", strings.NewReader(b))
		if auth != "" {
			r.Header.Set("Authorization", "Bearer "+auth)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if c := do("", body).Code; c != 401 {
		t.Fatalf("no token: %d", c)
	}
	if c := do(tok, strings.Replace(body, "https://", "http://", 1)).Code; c != 400 {
		t.Fatalf("plain http link must be rejected: %d", c)
	}
	w := do(tok, body)
	var res map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &res)
	if w.Code != 200 || res["status"] != "sent" || res["message_id"] == "" {
		t.Fatalf("send: %d %s", w.Code, w.Body.String())
	}
	sent := prov.ByChannel("whatsapp")
	if len(sent) != 1 || sent[0].Template == nil || sent[0].Template.Name != "wm_shipment_proof_v1" || sent[0].Template.Language != "ta" ||
		sent[0].Template.BodyParams[3] != "https://api.watchman.in/p/abc" || !strings.Contains(sent[0].Template.BodyParams[4], "05:30 PM IST") {
		t.Fatalf("template %+v", sent)
	}
	if w := do(tok, body); w.Code != 200 || !strings.Contains(w.Body.String(), "duplicate") || len(prov.ByChannel("whatsapp")) != 1 {
		t.Fatalf("replay must not resend: %d %s", w.Code, w.Body.String())
	}
	off := (&httpapi.Server{InternalToken: tok, Metrics: telemetry.NewMetrics("wm_n_off")}).Handler()
	r := httptest.NewRequest("POST", "/internal/v1/shares/whatsapp", strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+tok)
	ow := httptest.NewRecorder()
	off.ServeHTTP(ow, r)
	if ow.Code != 503 {
		t.Fatalf("unconfigured: %d", ow.Code)
	}
}
