package httpapi_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// UI v2 contract-first stubs: an authorised caller gets a typed 501 problem;
// a caller without the permission (or another tenant's camera) is refused
// first, exactly as the real implementation will refuse them.
func TestUI2StubsAuthoriseThen501(t *testing.T) {
	e := v11Env(t)
	w := e.w
	owner, viewer, sa := mfa(t, w.OwnerA), mfa(t, w.ViewerA), mfa(t, w.SuperAdmin)
	tenantA := []string{"X-WM-Tenant-Id", w.TenantA}
	n := 0
	for _, rt := range e.srv.UI2Routes() {
		if !rt.Stub {
			t.Errorf("%s %s: UI2 routes must be marked Stub", rt.Method, rt.Path)
		}
		n++
	}
	if n < 20 {
		t.Fatalf("only %d UI2 routes", n)
	}
	cases := []struct {
		method, path, tok string
		hdr               []string
		want              int
	}{
		{"POST", "/api/v1/cameras/" + w.CamA1 + "/live-sessions", owner, nil, 501},
		{"GET", "/api/v1/cameras/" + w.CamA1 + "/recordings?from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z", viewer, nil, 501},
		{"POST", "/api/v1/rules/test", owner, tenantA, 501},
		{"POST", "/api/v1/rules/test", viewer, tenantA, 403},
		{"GET", "/api/v1/analytics/alerts/timeseries", owner, tenantA, 501},
		{"GET", "/api/v1/analytics/alerts/heatmap", owner, tenantA, 501},
		{"GET", "/api/v1/analytics/cameras/uptime", viewer, tenantA, 501},
		{"GET", "/api/v1/me/sessions", viewer, nil, 501},
		{"GET", "/api/v1/admin/dlq", owner, nil, 403},
		{"GET", "/api/v1/admin/dlq", sa, nil, 501},
		{"GET", "/api/v1/inventory", owner, nil, 403},
	}
	for _, c := range cases {
		rec := e.do(t, c.method, c.path, c.tok, "{}", c.hdr...)
		if rec.Code != c.want {
			t.Errorf("%s %s: got %d want %d: %s", c.method, c.path, rec.Code, c.want, rec.Body.String())
			continue
		}
		if c.want == http.StatusNotImplemented {
			var p map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil || p["code"] != "not_implemented" || !strings.Contains(rec.Header().Get("Content-Type"), "problem+json") {
				t.Errorf("%s %s: want problem+json not_implemented, got %s %s", c.method, c.path, rec.Header().Get("Content-Type"), rec.Body.String())
			}
		}
	}
}
