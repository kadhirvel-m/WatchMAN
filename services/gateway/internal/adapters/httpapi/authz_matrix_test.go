package httpapi_test

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"testing"

	"github.com/golang-jwt/jwt/v5"

	"github.com/watchman/gateway/internal/ports"
)

// Security audit 2026-12 (docs/enterprise/security-audit-2026-12.md, finding SA-01):
// every documented route is exercised generically, so a newly added route that
// forgets its authentication or tenant check fails CI instead of shipping.

var pathParam = regexp.MustCompile(`\{([a-z_]+)\}`)

// TestEveryRouteRequiresAuthentication: every non-public route answers 401
// without credentials (and /internal routes 401 with a user JWT instead of the
// internal token).
func TestEveryRouteRequiresAuthentication(t *testing.T) {
	e := v11Env(t)
	w := e.w
	userTok := token(t, w.OwnerA)
	public := map[string]bool{}
	for _, rt := range e.srv.PublicRoutes() {
		public[rt.Method+" "+rt.Path] = true
	}
	n := 0
	for _, rt := range e.srv.AllRoutes() {
		if public[rt.Method+" "+rt.Path] || rt.Public {
			continue
		}
		path := pathParam.ReplaceAllString(rt.Path, w.CamA1)
		if !rt.Internal {
			path = "/api/v1" + path
		}
		rec := e.do(t, rt.Method, path, "", "{}")
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s without credentials: got %d want 401", rt.Method, path, rec.Code)
		}
		if rt.Internal {
			// An end-user JWT is never accepted where the internal token is required.
			rec = e.do(t, rt.Method, path, userTok, "{}")
			if rec.Code != http.StatusUnauthorized {
				t.Errorf("%s %s with a user JWT: got %d want 401", rt.Method, path, rec.Code)
			}
		}
		n++
	}
	if n < 100 {
		t.Fatalf("only %d routes checked; route enumeration is broken", n)
	}
}

// crossTenantAllowed lists routes that legitimately succeed for any
// authenticated user regardless of the requested tenant, because they are
// scoped to the caller themself or are public catalogs. Everything else must
// refuse a tenant-B owner who targets tenant A.
var crossTenantAllowed = map[string]string{
	"GET /me":                          "caller's own profile",
	"GET /me/flags":                    "flags evaluated for the caller's own grants",
	"GET /me/notifications":            "caller's own inbox",
	"POST /me/notifications/{id}/read": "own inbox; unknown id is a no-op",
	"POST /auth/revoke-session":        "revokes the caller's own session",
	"GET /plans":                       "public price list",
	"GET /permissions":                 "static permission catalog",
	"GET /notification-settings":       "caller's own preferences",
	"PUT /notification-settings":       "caller's own preferences (tenant scope needs alert_policy:write)",
	"POST /push/subscriptions":         "caller's own device",
	"DELETE /push/subscriptions":       "caller's own device",
	"GET /technician/jobs":             "jobs assigned to the caller only",
	"POST /technician/speed-test":      "bandwidth echo, no tenant data",
	"GET /technician/speed-test":       "bandwidth echo, no tenant data",
	"GET /dashboard":                   "aggregates only the caller's own tenants",
	"GET /dealers":                     "filtered to dealers the caller administers",
	"GET /roles":                       "system roles + custom roles of tenants where the caller has roles:read",
	"GET /emergency":                   "filtered per row by emergency:read on the row's scope",
	"GET /rule-definitions":            "global rule catalog (internal rules hidden)",
	// UI v2 contract-first stubs that are scoped to the caller themself (501 until implemented).
	"GET /me/sessions":         "caller's own sessions",
	"DELETE /me/sessions/{id}": "caller's own sessions",
	"PATCH /me":                "caller's own profile",
	"GET /status":              "platform status, no tenant data",
}

// TestNoRouteLeaksAcrossTenants: the owner of tenant B, with MFA, asks every
// route for tenant A's data (active-tenant header, tenant/site/camera ids in
// query and body, tenant-A ids in the path). No route may answer 2xx except the
// self-scoped allow-list above, and none may answer 5xx.
func TestNoRouteLeaksAcrossTenants(t *testing.T) {
	e := v11Env(t)
	w := e.w
	idFor := func(route, param string) string {
		switch {
		case strings.Contains(route, "/sites/"):
			return w.SiteA1
		case strings.Contains(route, "/tenants/"):
			return w.TenantA
		default:
			return w.CamA1
		}
	}
	// Seed tenant-A rows that the filtered list routes must not reveal.
	ownerA := token(t, w.OwnerA, func(c jwt.MapClaims) { c["aal"] = "aal2" })
	if rec := e.do(t, "POST", "/api/v1/emergency", ownerA, `{"action":"mute","scope":"tenant","tenant_id":"`+w.TenantA+`","reason":"seed for leak probe"}`); rec.Code != 201 {
		t.Fatalf("seed emergency: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "POST", "/api/v1/roles", ownerA, `{"tenant_id":"`+w.TenantA+`","key":"leak_probe","name":"Leak probe","allowed_scopes":["tenant"],"permissions":["camera:read"]}`); rec.Code != 201 {
		t.Fatalf("seed role: %d %s", rec.Code, rec.Body.String())
	}
	body := `{"tenant_id":"` + w.TenantA + `","site_id":"` + w.SiteA1 + `","camera_id":"` + w.CamA1 +
		`","name":"x","action":"mute","scope":"tenant","reason":"cross-tenant probe","text":"hi","locale":"en"}`
	checked := 0
	for _, rt := range e.srv.AllRoutes() {
		if rt.Public || rt.Internal {
			continue
		}
		key := rt.Method + " " + rt.Path
		path := pathParam.ReplaceAllStringFunc(rt.Path, func(m string) string { return idFor(rt.Path, m) })
		sep := "?"
		if strings.Contains(path, "?") {
			sep = "&"
		}
		path = "/api/v1" + path + sep + "site_id=" + w.SiteA1 + "&camera_id=" + w.CamA1
		// A fresh session per probe: POST /auth/revoke-session must not poison later probes.
		tok := token(t, w.OwnerB, func(c jwt.MapClaims) { c["aal"] = "aal2"; c["session_id"] = "probe-" + rt.OpID })
		rec := e.do(t, rt.Method, path, tok, body, "X-WM-Tenant-Id", w.TenantA, "Idempotency-Key", "probe-"+rt.OpID)
		checked++
		if rec.Code == http.StatusNotImplemented && rt.Stub {
			if _, ok := crossTenantAllowed[key]; ok {
				continue // self-scoped contract-first stub: nothing to leak yet
			}
			t.Errorf("%s: stub answered 501 before refusing a cross-tenant caller", key)
			continue
		}
		if rec.Code >= 500 {
			t.Errorf("%s: cross-tenant probe caused %d: %s", key, rec.Code, rec.Body.String())
			continue
		}
		if rec.Code < 300 {
			if _, ok := crossTenantAllowed[key]; ok {
				if strings.Contains(rec.Body.String(), w.TenantA) || strings.Contains(rec.Body.String(), w.SiteA1) || strings.Contains(rec.Body.String(), w.CamA1) {
					t.Errorf("%s: allowed route echoed tenant-A identifiers: %s", key, rec.Body.String())
				}
				continue
			}
			t.Errorf("%s: tenant-B owner got %d for tenant A: %s", key, rec.Code, truncate(rec.Body.String(), 300))
		}
	}
	if checked < 100 {
		t.Fatalf("only %d routes checked", checked)
	}
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// recordingProber captures the address actually dialled.
type recordingProber struct{ hosts []string }

func (p *recordingProber) Probe(_ context.Context, host string, port int, _, _, _ string) ports.ProbeResult {
	p.hosts = append(p.hosts, host)
	return ports.ProbeResult{Host: host, Port: port, Reachable: true, RTSPStatus: 200}
}

// TestSA02_SSRFDestinationsRefused: tenant-supplied hosts that the gateway
// probes or the stream-gateway later dials may not point at metadata,
// loopback, cluster or office-internal ranges; WireGuard site ranges and
// customer networks stay allowed, and the probe dials the checked IP.
func TestSA02_SSRFDestinationsRefused(t *testing.T) {
	e := v11Env(t)
	w := e.w
	pr := &recordingProber{}
	w.App.Prober = pr
	owner := token(t, w.OwnerA, func(c jwt.MapClaims) { c["aal"] = "aal2" })
	for _, host := range []string{"169.254.169.254", "10.43.0.1", "10.42.7.7", "10.10.99.20", "localhost", "nats.watchman.svc", "[::1]", "metadata.google.internal"} {
		if rec := e.do(t, "POST", "/api/v1/recorders/test", owner, `{"site_id":"`+w.SiteA1+`","host":"`+host+`"}`); rec.Code != 422 {
			t.Errorf("recorders/test %s: got %d want 422", host, rec.Code)
		}
		if rec := e.do(t, "POST", "/api/v1/recorders", owner, `{"site_id":"`+w.SiteA1+`","name":"R","vendor":"hikvision","host":"`+host+`"}`); rec.Code != 422 {
			t.Errorf("create recorder %s: got %d want 422: %s", host, rec.Code, rec.Body.String())
		}
		if rec := e.do(t, "POST", "/api/v1/cameras", owner, `{"site_id":"`+w.SiteA1+`","name":"C","rtsp_url_sub":"rtsp://`+host+`:554/x"}`); rec.Code != 422 {
			t.Errorf("create camera %s: got %d want 422: %s", host, rec.Code, rec.Body.String())
		}
	}
	if rec := e.do(t, "PATCH", "/api/v1/cameras/"+w.CamA1, owner, `{"rtsp_url_main":"rtsp://169.254.169.254/latest"}`); rec.Code != 422 {
		t.Errorf("update camera to metadata: got %d want 422", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/recorders/discover", owner, `{"site_id":"`+w.SiteA1+`","cidr":"10.42.0.0/24"}`); rec.Code == 200 && len(pr.hosts) > 0 {
		t.Errorf("discover scanned the k3s pod network: %v", pr.hosts)
	}
	pr.hosts = nil
	for _, host := range []string{"10.200.3.4", "192.168.1.108"} {
		if rec := e.do(t, "POST", "/api/v1/recorders/test", owner, `{"site_id":"`+w.SiteA1+`","host":"`+host+`"}`); rec.Code != 200 {
			t.Errorf("recorders/test %s: got %d want 200: %s", host, rec.Code, rec.Body.String())
		}
		if rec := e.do(t, "POST", "/api/v1/cameras", owner, `{"site_id":"`+w.SiteA1+`","name":"C","rtsp_url_sub":"rtsp://`+host+`:554/x"}`); rec.Code != 201 {
			t.Errorf("create camera %s: got %d want 201: %s", host, rec.Code, rec.Body.String())
		}
	}
	if len(pr.hosts) == 0 || pr.hosts[0] != "10.200.3.4" {
		t.Errorf("probe must dial the checked IP: %v", pr.hosts)
	}
}

// hostileAssistant returns parts that point outside the caller's tenant.
type hostileAssistant struct{ foreignTenant string }

func (h hostileAssistant) AssistantQuery(_ context.Context, r ports.AssistantRequest) (ports.AssistantResponse, error) {
	return ports.AssistantResponse{Answer: "here", Parts: []map[string]any{
		{"type": "video", "storage_key": h.foreignTenant + "/site/cam/clip.mp4"},
		{"type": "image", "storage_key": r.TenantID + "/../" + h.foreignTenant + "/x.jpg"},
		{"type": "image", "storage_bucket": "evidence", "storage_key": r.TenantID + "/pack.zip"},
		{"type": "audio", "storage_key": r.TenantID + "/assistant/c1/ok.wav"},
	}}, nil
}

// TestSA03_AssistantPartsCannotReferenceForeignObjects: ai-brain answers are
// model-influenced; the gateway signs only objects under the caller's tenant
// prefix in assistant buckets.
func TestSA03_AssistantPartsCannotReferenceForeignObjects(t *testing.T) {
	e := v11Env(t)
	w := e.w
	w.App.Assistant = hostileAssistant{foreignTenant: w.TenantB}
	rec := e.do(t, "POST", "/api/v1/assistant/query", token(t, w.OwnerA), `{"text":"show me the clip"}`, "X-WM-Tenant-Id", w.TenantA)
	if rec.Code != 200 {
		t.Fatalf("assistant: %d %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if strings.Contains(body, w.TenantB) || strings.Contains(body, "evidence") || strings.Contains(body, "storage_key") {
		t.Fatalf("foreign/invalid object signed or leaked: %s", body)
	}
	if !strings.Contains(body, "ok.wav") {
		t.Fatalf("own-tenant part must still be signed: %s", body)
	}
}
