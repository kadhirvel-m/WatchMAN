package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/adapters/streamgw"
	"github.com/watchman/gateway/internal/platform/ids"
)

type routeCase struct {
	method, path, tok string
	hdr               []string
	body              string
	want              int
}

func runCases(t *testing.T, e *env, cases []routeCase) {
	t.Helper()
	for _, c := range cases {
		body := c.body
		if body == "" {
			body = "{}"
		}
		rec := e.do(t, c.method, c.path, c.tok, body, c.hdr...)
		if rec.Code != c.want {
			t.Errorf("%s %s: got %d want %d: %.300s", c.method, c.path, rec.Code, c.want, rec.Body.String())
			continue
		}
		if rec.Code >= 400 && !strings.Contains(rec.Header().Get("Content-Type"), "problem+json") {
			t.Errorf("%s %s: errors must be problem+json, got %s", c.method, c.path, rec.Header().Get("Content-Type"))
		}
	}
}

// UI v2 operations (contract v1.2): implemented (no Stub), guarded by
// permission and tenant scope, and answering with their typed responses.
func TestUI2RoutesImplementedAndGuarded(t *testing.T) {
	e := v11Env(t)
	w := e.w
	owner, viewer, sa, ownerB := mfa(t, w.OwnerA), mfa(t, w.ViewerA), mfa(t, w.SuperAdmin), mfa(t, w.OwnerB)
	tenantA := []string{"X-WM-Tenant-Id", w.TenantA}
	n := 0
	for _, rt := range e.srv.UI2Routes() {
		if rt.Stub {
			t.Errorf("%s %s: UI2 routes are implemented in contract v1.2", rt.Method, rt.Path)
		}
		n++
	}
	if n < 20 {
		t.Fatalf("only %d UI2 routes", n)
	}
	runCases(t, e, []routeCase{
		// stream-gateway is not configured in the test world
		{"POST", "/api/v1/cameras/" + w.CamA1 + "/live-sessions", owner, nil, "", 503},
		{"POST", "/api/v1/cameras/" + w.CamA1 + "/live-sessions", ownerB, nil, "", 404},
		{"GET", "/api/v1/cameras/" + w.CamA1 + "/recordings?from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z", viewer, nil, "", 200},
		{"GET", "/api/v1/cameras/" + w.CamA1 + "/recordings?from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z", ownerB, nil, "", 404},
		{"POST", "/api/v1/rules/test", owner, tenantA, "", 422},
		{"POST", "/api/v1/rules/test", viewer, tenantA, `{"rule_id":"jewellery.counter.tray_out_too_long","camera_id":"` + w.CamA1 + `"}`, 403},
		{"GET", "/api/v1/analytics/alerts/timeseries", owner, tenantA, "", 200},
		{"GET", "/api/v1/analytics/alerts/heatmap", owner, tenantA, "", 200},
		{"GET", "/api/v1/analytics/alerts/heatmap", ownerB, tenantA, "", 403},
		{"GET", "/api/v1/analytics/cameras/uptime", viewer, tenantA, "", 200},
		{"GET", "/api/v1/me/sessions", viewer, nil, "", 200},
		{"GET", "/api/v1/status", "", nil, "", 401},
		{"GET", "/api/v1/admin/dlq", owner, nil, "", 403},
		{"GET", "/api/v1/admin/dlq", sa, nil, "", 200},
		{"GET", "/api/v1/inventory", owner, nil, "", 403},
	})
}

// Competitor backlog (BL-xx): implemented, BL-tagged, tenant-scoped; the
// public no-login links work without credentials and reject bad tokens.
func TestBacklogRoutesImplementedAndGuarded(t *testing.T) {
	e := v11Env(t)
	w := e.w
	owner, viewer, sa := mfa(t, w.OwnerA), mfa(t, w.ViewerA), mfa(t, w.SuperAdmin)
	tenantA := []string{"X-WM-Tenant-Id", w.TenantA}
	tenantB := []string{"X-WM-Tenant-Id", w.TenantB}
	n := 0
	for _, rt := range e.srv.BacklogRoutes() {
		if rt.Stub || !strings.Contains(rt.Summary, "(BL-") {
			t.Errorf("%s %s: backlog routes must be implemented and tagged with a BL id", rt.Method, rt.Path)
		}
		n++
	}
	if n < 60 {
		t.Fatalf("only %d backlog routes", n)
	}
	for _, rt := range e.srv.BacklogPublicRoutes() {
		if rt.Stub || !rt.Public {
			t.Errorf("%s %s: public backlog links must be implemented and public", rt.Method, rt.Path)
		}
	}
	runCases(t, e, []routeCase{
		{"GET", "/api/v1/escrow", owner, tenantA, "", 200},
		{"GET", "/api/v1/escrow", owner, tenantB, "", 403},
		{"POST", "/api/v1/suppressions", viewer, tenantA, `{"camera_id":"` + w.CamA1 + `","rule_id":"jewellery.counter.tray_out_too_long","class":"person","region":[[0.1,0.1],[0.5,0.1],[0.5,0.5]]}`, 403},
		{"GET", "/api/v1/cameras/" + w.CamA1 + "/privacy-masks", viewer, nil, "", 200},
		{"GET", "/api/v1/cameras/" + w.CamB1 + "/privacy-masks", viewer, nil, "", 404},
		{"GET", "/api/v1/admin/operator/queue", owner, nil, "", 403},
		{"GET", "/api/v1/admin/crime-alerts", sa, nil, "", 200},
		{"GET", "/public/verify/" + strings.Repeat("a", 64), "", nil, "", 200},
		{"GET", "/public/proof/not-a-token", "", nil, "", 404},
		{"POST", "/public/live-shares/not-a-token/session", "", nil, "", 404},
		{"GET", "/public/invitations/not-a-token", "", nil, "", 404},
		{"GET", "/public/signage/zzzzzzzzzzzzzzzz", "", nil, "", 404},
		{"POST", "/public/privacy-requests", "", nil, `{"code":"zzzzzzzzzzzzzzzz","subject_type":"vendor","request_type":"withdraw_consent","name":"Ravi"}`, 404},
		{"POST", "/public/privacy-requests", "", nil, `{"code":"zzzzzzzzzzzzzzzz","subject_type":"alien","request_type":"withdraw_consent","name":"Ravi"}`, 422},
		{"GET", "/api/v1/staff/" + ids.NewV4() + "/face-templates/jobs/" + ids.NewV4(), viewer, nil, "", 403},
		{"GET", "/api/v1/staff/" + ids.NewV4() + "/face-templates/jobs/" + ids.NewV4(), owner, nil, "", 404},
		{"GET", "/api/v1/staff/" + ids.NewV4() + "/face-templates/jobs/" + ids.NewV4(), "", nil, "", 401},
		{"POST", "/api/v1/snoozes", owner, nil, `{"scope":"camera","camera_id":"` + ids.NewV4() + `","minutes":30,"channel":"mobile"}`, 404},
		{"POST", "/api/v1/snoozes", owner, nil, `{"scope":"camera","minutes":30,"channel":"whatsapp"}`, 422},
		{"POST", "/api/v1/snoozes", owner, nil, `{"scope":"camera","minutes":3}`, 422},
		{"POST", "/api/v1/snoozes", "", nil, `{"scope":"camera","minutes":30}`, 401},
	})
	// public verify of an unknown hash answers "not sealed by WatchMAN", never 5xx
	rec := e.do(t, "GET", "/public/verify/"+strings.Repeat("b", 64), "", "")
	var v map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("verify: %d %s %v", rec.Code, rec.Body.String(), rec.Header())
	}
}

// POST /internal/v1/actions: the internal token only, header tenant = body
// tenant, Idempotency-Key = action_id, exactly-once replay, actor re-authorised.
func TestInternalActions(t *testing.T) {
	e := v11Env(t)
	w := e.w
	aid := ids.NewV4()
	body := func(tenant, actor, kind string) string {
		b, _ := json.Marshal(map[string]any{"schema_version": 1, "action_id": aid, "tenant_id": tenant, "actor_user_id": actor, "source": "whatsapp",
			"kind": kind, "site_id": w.SiteA1, "params": map[string]any{}, "confirmed": true, "reason": "owner asked on WhatsApp", "requested_at": "2026-12-01T13:00:00Z"})
		return string(b)
	}
	hdr := func(tenant, key string) []string { return []string{"X-WM-Tenant-Id", tenant, "Idempotency-Key", key} }
	ok := body(w.TenantA, w.OwnerA, "site.status")
	if rec := e.do(t, "POST", "/internal/v1/actions", "", ok, hdr(w.TenantA, aid)...); rec.Code != http.StatusUnauthorized {
		t.Fatalf("no token: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/internal/v1/actions", "media-token-0123456789-abcdefghijklmnopq", ok, hdr(w.TenantA, aid)...); rec.Code != http.StatusForbidden {
		t.Fatalf("media token must not run actions: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "POST", "/internal/v1/actions", internalTok, ok, hdr(w.TenantB, aid)...); rec.Code != http.StatusForbidden {
		t.Fatalf("tenant mismatch: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "POST", "/internal/v1/actions", internalTok, ok, hdr(w.TenantA, ids.NewV4())...); rec.Code != 422 && rec.Code != 400 {
		t.Fatalf("idempotency key must equal action_id: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "POST", "/internal/v1/actions", internalTok, `{"kind":"site.arm"}`, hdr(w.TenantA, aid)...); rec.Code != 422 {
		t.Fatalf("invalid body: %d %s", rec.Code, rec.Body.String())
	}
	first := e.do(t, "POST", "/internal/v1/actions", internalTok, ok, hdr(w.TenantA, aid)...)
	if first.Code != 200 {
		t.Fatalf("site.status: %d %s", first.Code, first.Body.String())
	}
	var out map[string]any
	_ = json.Unmarshal(first.Body.Bytes(), &out)
	if out["action_id"] != aid || out["status"] != "applied" {
		t.Fatalf("site.status response: %s", first.Body.String())
	}
	again := e.do(t, "POST", "/internal/v1/actions", internalTok, ok, hdr(w.TenantA, aid)...)
	if again.Code != 200 || again.Body.String() != first.Body.String() {
		t.Fatalf("replay must return the stored outcome: %d %s", again.Code, again.Body.String())
	}
	// same action id, different request: conflict
	if rec := e.do(t, "POST", "/internal/v1/actions", internalTok, body(w.TenantA, w.OwnerA, "contacts.list"), hdr(w.TenantA, aid)...); rec.Code != 409 {
		t.Fatalf("hash mismatch: %d %s", rec.Code, rec.Body.String())
	}
	// another tenant's user cannot act on tenant A
	aid = ids.NewV4()
	if rec := e.do(t, "POST", "/internal/v1/actions", internalTok, body(w.TenantA, w.OwnerB, "site.arm"), hdr(w.TenantA, aid)...); rec.Code != 403 && rec.Code != 404 {
		t.Fatalf("cross-tenant actor: %d %s", rec.Code, rec.Body.String())
	}
}

// GET /media/{camera_id}/{token}/*: token shape, camera and expiry are
// checked before the configured shard is contacted; only allow-listed query
// parameters are forwarded; upstream auth failures look like 404.
func TestMediaProxy(t *testing.T) {
	e := v11Env(t)
	var gotPath, gotQuery string
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotQuery = r.URL.Path, r.URL.RawQuery
		if strings.Contains(r.URL.Path, "missing") {
			http.Error(w, "nope", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Set-Cookie", "leak=1")
		_, _ = w.Write([]byte("#EXTM3U\n"))
	}))
	defer up.Close()
	e.w.App.Streams = streamgw.New(up.URL, 1, internalTok)
	cam := strings.ToLower(e.w.CamA1)
	tok := func(kind, camera string, exp time.Time) string {
		b, _ := json.Marshal(map[string]any{"k": kind, "c": camera, "exp": exp.Unix()})
		return base64.RawURLEncoding.EncodeToString(b) + ".sig"
	}
	future := time.Now().Add(time.Minute)
	good := tok("live", cam, future)
	rec := e.do(t, "GET", "/media/"+cam+"/"+good+"/index.m3u8?_HLS_msn=12&evil=http://x&width=abc", "", "")
	if rec.Code != 200 || rec.Body.String() != "#EXTM3U\n" || rec.Header().Get("Set-Cookie") != "" {
		t.Fatalf("proxy: %d %q %v", rec.Code, rec.Body.String(), rec.Header())
	}
	if gotPath != "/v1/media/"+cam+"/"+good+"/index.m3u8" || gotQuery != "_HLS_msn=12" {
		t.Fatalf("upstream got %s ? %s", gotPath, gotQuery)
	}
	for name, path := range map[string]string{
		"expired":      "/media/" + cam + "/" + tok("live", cam, time.Now().Add(-time.Minute)) + "/index.m3u8",
		"other camera": "/media/" + cam + "/" + tok("live", strings.ToLower(e.w.CamB1), future) + "/index.m3u8",
		"bad kind":     "/media/" + cam + "/" + tok("admin", cam, future) + "/index.m3u8",
		"junk token":   "/media/" + cam + "/notatoken/index.m3u8",
		"traversal":    "/media/" + cam + "/" + good + "/..%2f..%2fetc/passwd",
		"upstream 403": "/media/" + cam + "/" + good + "/missing.m3u8",
	} {
		gotPath = ""
		if rec := e.do(t, "GET", path, "", ""); rec.Code != 404 {
			t.Errorf("%s: got %d want 404", name, rec.Code)
		}
		if name != "upstream 403" && gotPath != "" {
			t.Errorf("%s: shard must not be contacted (got %s)", name, gotPath)
		}
	}
}
