package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/watchman/gateway/internal/adapters/httpapi"
	"github.com/watchman/gateway/internal/adapters/memory"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

const internalTok = "internal-token-0123456789-abcdefghijklmnop"

// conforms validates a JSON response body against a typed response schema.
func conforms(t *testing.T, rec *httptest.ResponseRecorder, want int, s httpapi.S) map[string]any {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status %d (want %d): %s", rec.Code, want, rec.Body.String())
	}
	b, _ := json.Marshal(s)
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	c := jsonschema.NewCompiler()
	c.AssertFormat()
	if err := c.AddResource("mem://resp.json", doc); err != nil {
		t.Fatal(err)
	}
	sch, err := c.Compile("mem://resp.json")
	if err != nil {
		t.Fatal(err)
	}
	inst, err := jsonschema.UnmarshalJSON(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatalf("invalid json: %s", rec.Body.String())
	}
	if err := sch.Validate(inst); err != nil {
		t.Fatalf("response does not match typed schema: %v\n%s", err, rec.Body.String())
	}
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out
}

func staffToken(t *testing.T, sub string) string {
	return token(t, sub, func(c jwt.MapClaims) { c["aal"] = "aal2" })
}

type fakeAssistant struct {
	mu   sync.Mutex
	reqs []ports.AssistantRequest
}

func (f *fakeAssistant) AssistantQuery(_ context.Context, r ports.AssistantRequest) (ports.AssistantResponse, error) {
	f.mu.Lock()
	f.reqs = append(f.reqs, r)
	f.mu.Unlock()
	return ports.AssistantResponse{Answer: "2 alerts today", ConversationID: "c1", Parts: []map[string]any{{"type": "text", "text": "2 alerts today"},
		{"type": "audio", "storage_key": r.TenantID + "/assistant/c1/reply.wav"}}}, nil
}

type fakeMedia struct{ calls int }

func (f *fakeMedia) FetchMedia(_ context.Context, id string) (io.ReadCloser, string, int64, error) {
	f.calls++
	return io.NopCloser(strings.NewReader("OGGDATA")), "audio/ogg", 7, nil
}

type fakeProber struct{}

func (fakeProber) Probe(_ context.Context, host string, port int, path, user, pass string) ports.ProbeResult {
	r := ports.ProbeResult{Host: host, Port: port, Reachable: host != "10.8.0.99", LatencyMS: 4}
	if r.Reachable {
		r.RTSPStatus, r.Server = 200, "Hikvision RTSP"
		if user != "" {
			ok := pass == "right"
			r.AuthOK = &ok
			if !ok {
				r.RTSPStatus = 401
			}
		}
	}
	return r
}

type fakeDLQ struct{ prefix string }

func (f *fakeDLQ) ReplayDLQ(_ context.Context, prefix string, from uint64, limit int, dry bool) (ports.DLQReplayResult, error) {
	f.prefix = prefix
	return ports.DLQReplayResult{Scanned: 3, Replayed: 2, Skipped: 1, DryRun: dry, Subjects: []string{"wm.event.detected.t"}, FromSeq: from, OriginLike: prefix}, nil
}

func v11Env(t *testing.T) *env {
	e := newEnv(t, func(o *httpapi.Options) {
		o.InternalToken, o.MediaFetchToken = internalTok, "media-token-0123456789-abcdefghijklmnopq"
		o.MaxBodyBytes = 1 << 20
	})
	e.w.App.Assistant = &fakeAssistant{}
	e.w.App.Media = &fakeMedia{}
	e.w.App.Prober = fakeProber{}
	e.w.App.DLQ = &fakeDLQ{}
	e.w.App.Uploader = &memory.Storage{}
	e.w.App.Snapshots = &memory.Snapshots{}
	return e
}

// R5: /internal/* requires the internal bearer token; R4 media endpoint enforces tenant ownership.
func TestR5_InternalAuthAndR4_MediaEndpoint(t *testing.T) {
	e := v11Env(t)
	path := "/internal/v1/whatsapp/media/MEDIA123"
	if rec := e.do(t, "GET", path, "", "", "X-WM-Tenant-Id", e.w.TenantA); rec.Code != 401 {
		t.Fatalf("no token: %d", rec.Code)
	}
	if rec := e.do(t, "GET", path, "wrong-token", "", "X-WM-Tenant-Id", e.w.TenantA); rec.Code != 401 {
		t.Fatalf("wrong token: %d", rec.Code)
	}
	if rec := e.do(t, "GET", path, internalTok, ""); rec.Code != 422 {
		t.Fatalf("missing tenant header: %d", rec.Code)
	}
	if rec := e.do(t, "GET", path, internalTok, "", "X-WM-Tenant-Id", e.w.TenantA); rec.Code != 404 {
		t.Fatalf("unknown media must be 404: %d", rec.Code)
	}
	// media arrives for tenant A via a voice note
	ctx := app.WithPrincipal(context.Background(), app.SystemPrincipal())
	if _, _, err := e.w.App.Store.Insert(ctx, tables.IdempotencyKeys, ports.Row{"key": "wamedia:MEDIA123", "method": "WAMEDIA", "path": "/internal/v1/whatsapp/media",
		"tenant_id": e.w.TenantA, "request_hash": "x", "expires_at": e.w.Clock.Now().Add(time.Hour)}, ports.InsertOpts{}); err != nil {
		t.Fatal(err)
	}
	if rec := e.do(t, "GET", path, internalTok, "", "X-WM-Tenant-Id", e.w.TenantB); rec.Code != 404 {
		t.Fatalf("other tenant must not fetch the media: %d", rec.Code)
	}
	rec := e.do(t, "GET", path, "media-token-0123456789-abcdefghijklmnopq", "", "X-WM-Tenant-Id", e.w.TenantA)
	if rec.Code != 200 || rec.Body.String() != "OGGDATA" || rec.Header().Get("Content-Type") != "audio/ogg" {
		t.Fatalf("media: %d %q %s", rec.Code, rec.Body.String(), rec.Header().Get("Content-Type"))
	}
	// disabled when no token configured
	off := newEnv(t)
	if rec := off.do(t, "GET", path, internalTok, "", "X-WM-Tenant-Id", e.w.TenantA); rec.Code != 503 {
		t.Fatalf("internal API without token must be disabled: %d", rec.Code)
	}
}

// R7: X-WM-Tenant-Id selects the active tenant; /dashboard is typed.
func TestR7_ActiveTenantHeaderAndDashboard(t *testing.T) {
	e := v11Env(t)
	owner := token(t, e.w.OwnerA)
	d := conforms(t, e.do(t, "GET", "/api/v1/dashboard", owner, "", "X-WM-Tenant-Id", e.w.TenantA), 200, httpapi.RespDashboard)
	if d["tenant_id"] != e.w.TenantA {
		t.Fatal(d)
	}
	// single-tenant user needs no header
	conforms(t, e.do(t, "GET", "/api/v1/dashboard", owner, ""), 200, httpapi.RespDashboard)
	if rec := e.do(t, "GET", "/api/v1/dashboard?tenant_id="+e.w.TenantB, owner, "", "X-WM-Tenant-Id", e.w.TenantA); rec.Code != 422 {
		t.Fatalf("conflicting tenant must be 422: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/dashboard", owner, "", "X-WM-Tenant-Id", e.w.TenantB); rec.Code != 403 {
		t.Fatalf("foreign tenant must be 403: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/dashboard", owner, "", "X-WM-Tenant-Id", "nope"); rec.Code != 422 {
		t.Fatalf("bad header: %d", rec.Code)
	}
	// header narrows generic lists too
	rec := e.do(t, "GET", "/api/v1/cameras", staffToken(t, e.w.SuperAdmin), "", "X-WM-Tenant-Id", e.w.TenantB)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), e.w.CamA1) || !strings.Contains(rec.Body.String(), e.w.CamB1) {
		t.Fatalf("header must scope lists: %d %s", rec.Code, rec.Body.String())
	}
	conforms(t, e.do(t, "GET", "/api/v1/admin/overview", staffToken(t, e.w.SuperAdmin), ""), 200, httpapi.RespAdminOverview)
	if rec := e.do(t, "GET", "/api/v1/admin/overview", owner, ""); rec.Code != 403 {
		t.Fatalf("overview is platform-only: %d", rec.Code)
	}
	conforms(t, e.do(t, "GET", "/api/v1/admin/health", staffToken(t, e.w.SuperAdmin), ""), 200, httpapi.RespSystemHealth)
}

// R7/mobile: /me lists tenants (names, verticals), sites, roles and permissions.
func TestR7_MeEnriched(t *testing.T) {
	e := v11Env(t)
	me := conforms(t, e.do(t, "GET", "/api/v1/me", token(t, e.w.ManagerA1), ""), 200, httpapi.RespMe)
	ts := me["tenants"].([]any)
	if len(ts) != 1 || ts[0].(map[string]any)["name"] != "Kumaran Jewellers" || ts[0].(map[string]any)["vertical"] != "jewellery" {
		t.Fatalf("tenants: %v", ts)
	}
	sites := me["sites"].([]any)
	if len(sites) != 1 || sites[0].(map[string]any)["site_id"] != e.w.SiteA1 {
		t.Fatalf("site manager sees only own site: %v", sites)
	}
	if me["tenant_id"] != e.w.TenantA || me["display_name"] != "Manager A1" || len(me["permissions"].([]any)) == 0 {
		t.Fatalf("me: %v", me)
	}
	conforms(t, e.do(t, "GET", "/api/v1/me", staffToken(t, e.w.SuperAdmin), ""), 200, httpapi.RespMe)
}

// R7/mobile: notification settings aggregate (mobile flat shape) and PUT round-trip.
func TestR7_NotificationSettings(t *testing.T) {
	e := v11Env(t)
	tok := token(t, e.w.ViewerA)
	ns := conforms(t, e.do(t, "GET", "/api/v1/notification-settings", tok, ""), 200, httpapi.RespNotificationSettings)
	if ns["push_enabled"] != true || ns["locale"] != "ta" {
		t.Fatalf("defaults: %v", ns)
	}
	body := `{"push_enabled":false,"min_push_severity":"high","quiet_hours":{"enabled":true,"start":"22:00","end":"07:00","timezone":"Asia/Kolkata"},"locale":"en"}`
	ns = conforms(t, e.do(t, "PUT", "/api/v1/notification-settings", tok, body), 200, httpapi.RespNotificationSettings)
	q := ns["quiet_hours"].(map[string]any)
	if ns["push_enabled"] != false || q["enabled"] != true || q["start"] != "22:00" || ns["locale"] != "en" {
		t.Fatalf("after PUT: %v", ns)
	}
	if len(e.w.Bus.BySubjectPrefix("wm.cmd.config.changed."+e.w.TenantA)) == 0 {
		t.Fatal("settings change must publish config.changed (notify_policy)")
	}
	// tenant scope needs alert_policy:write
	if rec := e.do(t, "PUT", "/api/v1/notification-settings", tok, `{"scope":"tenant","digest_enabled":false}`); rec.Code != 403 {
		t.Fatalf("viewer cannot edit tenant default: %d", rec.Code)
	}
	conforms(t, e.do(t, "PUT", "/api/v1/notification-settings", token(t, e.w.OwnerA), `{"scope":"tenant","digest_enabled":false}`), 200, httpapi.RespNotificationSettings)
}

// R3/R7: push subscriptions (mobile body), re-pointing and DELETE ?token=.
func TestR7_PushSubscriptions(t *testing.T) {
	e := v11Env(t)
	body := `{"platform":"expo","token":"ExponentPushToken[abcdefghijkl]","locale":"ta","device_id":"dev-1","os":"android","app_version":"1.0.0"}`
	p := conforms(t, e.do(t, "POST", "/api/v1/push/subscriptions", token(t, e.w.ViewerA), body), 201, httpapi.RespPushSubscription)
	if p["platform"] != "expo" || strings.Contains(fmt.Sprint(p["token_hint"]), "abcdefghijkl") {
		t.Fatalf("subscription: %v", p)
	}
	// same device token re-registered by another user re-points (one active row)
	conforms(t, e.do(t, "POST", "/api/v1/push/subscriptions", token(t, e.w.OwnerA), body), 201, httpapi.RespPushSubscription)
	active := 0
	for _, r := range e.w.Store.Rows("public.push_subscriptions") {
		if r["revoked_at"] == nil {
			active++
			if r.Str("user_id") != e.w.OwnerA {
				t.Fatal("token must be re-pointed to the new user")
			}
		}
	}
	if active != 1 {
		t.Fatalf("active rows %d", active)
	}
	if rec := e.do(t, "POST", "/api/v1/push/subscriptions", token(t, e.w.OwnerA), `{"platform":"webpush","token":"https://push.example/x"}`); rec.Code != 422 {
		t.Fatalf("webpush without keys: %d", rec.Code)
	}
	r := conforms(t, e.do(t, "DELETE", "/api/v1/push/subscriptions?token="+"ExponentPushToken%5Babcdefghijkl%5D", token(t, e.w.OwnerA), ""), 200, httpapi.RespRevoked)
	if r["revoked"].(float64) != 1 {
		t.Fatalf("revoke: %v", r)
	}
}

// R7: read-only support view-as (X-WM-View-As), audited, revocable.
func TestR7_ImpersonationReadOnly(t *testing.T) {
	e := v11Env(t)
	staff := staffToken(t, e.w.SuperAdmin)
	if rec := e.do(t, "POST", "/api/v1/admin/impersonations", token(t, e.w.OwnerA), `{"user_id":"`+e.w.ViewerA+`","tenant_id":"`+e.w.TenantA+`","reason":"ticket 42 investigation"}`); rec.Code != 403 {
		t.Fatalf("tenant users cannot impersonate: %d", rec.Code)
	}
	imp := conforms(t, e.do(t, "POST", "/api/v1/admin/impersonations", staff, `{"user_id":"`+e.w.ViewerA+`","tenant_id":"`+e.w.TenantA+`","reason":"ticket 42 investigation"}`), 201, httpapi.RespImpersonation)
	va := imp["token"].(string)
	me := conforms(t, e.do(t, "GET", "/api/v1/me", staff, "", "X-WM-View-As", va), 200, httpapi.RespMe)
	if me["user_id"] != e.w.ViewerA || me["read_only"] != true || me["impersonated_by"] != e.w.SuperAdmin {
		t.Fatalf("view-as me: %v", me)
	}
	if rec := e.do(t, "POST", "/api/v1/emergency", staff, `{"action":"mute","scope":"tenant","tenant_id":"`+e.w.TenantA+`","reason":"x y z"}`, "X-WM-View-As", va); rec.Code != 403 {
		t.Fatalf("view-as must be read-only: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/me", token(t, e.w.OwnerA), "", "X-WM-View-As", va); rec.Code != 403 {
		t.Fatalf("token bound to its staff user: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/me", staff, "", "X-WM-View-As", va+"x"); rec.Code != 401 {
		t.Fatalf("tampered token: %d", rec.Code)
	}
	if rec := e.do(t, "DELETE", "/api/v1/admin/impersonations/"+imp["id"].(string), staff, ""); rec.Code != 204 {
		t.Fatalf("end: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "GET", "/api/v1/me", staff, "", "X-WM-View-As", va); rec.Code != 401 {
		t.Fatalf("ended view-as must fail: %d", rec.Code)
	}
	found := false
	for _, a := range e.w.Store.Rows("public.audit_logs") {
		if a.Str("action") == "support.impersonation.start" && a.Str("tenant_id") == e.w.TenantA {
			found = true
		}
	}
	if !found {
		t.Fatal("impersonation must be audited on the tenant")
	}
}

// R7: vertical reports and the mobile daily summary are typed.
func TestR7_ReportsTyped(t *testing.T) {
	e := v11Env(t)
	ev := e.w.EventJSON(e.w.TenantA, e.w.SiteA1, e.w.CamA1, "jewellery.security.after_hours_intrusion", "critical", e.w.Clock.Now().Add(-time.Hour), nil)
	b, _ := json.Marshal(ev)
	if _, err := e.w.App.IngestEvent(context.Background(), e.w.TenantA, b); err != nil {
		t.Fatal(err)
	}
	tok := token(t, e.w.OwnerA)
	j := conforms(t, e.do(t, "GET", "/api/v1/reports/jewellery", tok, ""), 200, httpapi.RespVerticalReport)
	if j["events"].(map[string]any)["total"].(float64) != 1 {
		t.Fatalf("jewellery: %v", j)
	}
	conforms(t, e.do(t, "GET", "/api/v1/reports/logistics", token(t, e.w.OwnerB), ""), 200, httpapi.RespVerticalReport)
	conforms(t, e.do(t, "GET", "/api/v1/reports/claims", tok, ""), 200, httpapi.RespClaimsReport)
	if rec := e.do(t, "GET", "/api/v1/reports/claims?from=2026-01-01&to=2026-12-01", tok, ""); rec.Code != 422 {
		t.Fatalf("window > 93 days: %d", rec.Code)
	}
	s := conforms(t, e.do(t, "GET", "/api/v1/reports/summary?period=day&date=2026-12-01", tok, ""), 200, httpapi.RespSummary)
	if s["stats"].(map[string]any)["alerts_total"].(float64) != 1 || len(s["highlights"].([]any)) != 1 {
		t.Fatalf("summary: %v", s)
	}
}

// Mobile: panic POST returns the call chain; GET /emergency lists callees + statuses.
func TestMobile_PanicCalleesAndEmergencyList(t *testing.T) {
	e := v11Env(t)
	tok := token(t, e.w.OwnerA)
	p := conforms(t, e.do(t, "POST", "/api/v1/emergency", tok, `{"action":"panic","scope":"site","tenant_id":"`+e.w.TenantA+`","site_id":"`+e.w.SiteA1+`","reason":"SOS from WatchMAN mobile app","duration_minutes":30}`, "X-WM-Client", "mobile"), 201, httpapi.RespEmergency)
	if p["status"] != "calling" || len(p["callees"].([]any)) == 0 || p["clips_requested"].(float64) != 2 {
		t.Fatalf("panic: %v", p)
	}
	l := conforms(t, e.do(t, "GET", "/api/v1/emergency", tok, ""), 200, httpapi.RespEmergencyList)
	if len(l["items"].([]any)) != 1 {
		t.Fatalf("list: %v", l)
	}
	end := conforms(t, e.do(t, "DELETE", "/api/v1/emergency/"+p["id"].(string)+"?reason=false+alarm", tok, ""), 200, httpapi.RespEmergency)
	if end["status"] != "cancelled" {
		t.Fatalf("cancelled: %v", end["status"])
	}
}

// Mobile: live snapshot, site health, technician jobs, connector enrollment, survey photo, speed test.
func TestMobile_FieldEndpoints(t *testing.T) {
	e := v11Env(t)
	viewer := token(t, e.w.ViewerA)
	snap := conforms(t, e.do(t, "GET", "/api/v1/cameras/"+e.w.CamA1+"/snapshot?quality=sub", viewer, ""), 200, httpapi.RespSnapshot)
	if _, ok := e.w.App.Uploader.(*memory.Storage).Get("snapshots", snap["storage_key"].(string)); !ok || !strings.HasPrefix(snap["storage_key"].(string), e.w.TenantA+"/"+e.w.SiteA1+"/"+e.w.CamA1+"/") {
		t.Fatalf("snapshot not stored under tenant/site/camera: %v", snap)
	}
	if rec := e.do(t, "GET", "/api/v1/cameras/"+e.w.CamB1+"/snapshot", viewer, ""); rec.Code != 404 {
		t.Fatalf("foreign camera: %d", rec.Code)
	}
	e.w.App.Snapshots = &memory.Snapshots{Err: errors.New("down")}
	if rec := e.do(t, "GET", "/api/v1/cameras/"+e.w.CamA1+"/snapshot", viewer, ""); rec.Code != 503 {
		t.Fatalf("stream-gateway down: %d", rec.Code)
	}
	sh := conforms(t, e.do(t, "GET", "/api/v1/sites/"+e.w.SiteA1+"/health", viewer, ""), 200, httpapi.RespSiteHealth)
	if sh["cameras_total"].(float64) != 2 || sh["status"] != "offline" || len(sh["issues"].([]any)) != 2 {
		t.Fatalf("site health: %v", sh)
	}
	// technician job backed by site_surveys
	jobID := ids.NewV4()
	e.w.Insert(tables.SiteSurveys, ports.Row{"id": jobID, "tenant_id": e.w.TenantA, "site_id": e.w.SiteA1, "technician_id": e.w.TechA, "status": "draft",
		"checklist": map[string]any{"kind": "install", "scheduled_for": "2026-12-03T05:00:00Z"}})
	tech := token(t, e.w.TechA)
	jl := conforms(t, e.do(t, "GET", "/api/v1/technician/jobs", tech, ""), 200, httpapi.RespJobList)
	if len(jl["items"].([]any)) != 1 {
		t.Fatalf("jobs: %v", jl)
	}
	j := conforms(t, e.do(t, "GET", "/api/v1/technician/jobs/"+jobID, tech, ""), 200, httpapi.RespJob)
	if j["kind"] != "install" || j["status"] != "assigned" || j["tenant_name"] != "Kumaran Jewellers" {
		t.Fatalf("job: %v", j)
	}
	if rec := e.do(t, "GET", "/api/v1/technician/jobs/"+jobID, token(t, e.w.OwnerB), ""); rec.Code != 404 && rec.Code != 403 {
		t.Fatalf("other tenant job: %d", rec.Code)
	}
	enr := conforms(t, e.do(t, "GET", "/api/v1/technician/jobs/"+jobID+"/connector", tech, ""), 200, httpapi.RespConnectorEnrollment)
	code := enr["enrollment_code"].(string)
	key := "xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg="
	enroll := func(c string) *httptest.ResponseRecorder {
		return e.do(t, "POST", "/connectors/enroll", "", `{"code":"`+c+`","public_key":"`+key+`","serial":"WMC-0001"}`)
	}
	conforms(t, enroll(code), 201, httpapi.RespConnectorEnrolled)
	if rec := enroll(code); rec.Code != 401 {
		t.Fatalf("enrollment code must be single-use: %d", rec.Code)
	}
	if len(e.w.Store.Rows("public.site_connectors")) != 1 {
		t.Fatal("connector not registered")
	}
	// survey photo (multipart)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("site_id", e.w.SiteA1)
	fw, _ := mw.CreateFormFile("photo", "dvr.jpg")
	_, _ = fw.Write(append(memory.TinyJPEG, make([]byte, 600)...))
	_ = mw.Close()
	rec := doRaw(e, "POST", "/api/v1/site-surveys/photos", tech, mw.FormDataContentType(), buf.Bytes())
	up := conforms(t, rec, 201, httpapi.RespUpload)
	// surveys bucket: <tenant>/<site>/<survey_id>/<uuid>.jpg
	if up["bucket"] != "surveys" || up["survey_id"] != jobID || !regexp.MustCompile("^"+e.w.TenantA+"/"+e.w.SiteA1+"/"+jobID+"/[0-9a-f-]{36}\\.jpg$").MatchString(up["storage_key"].(string)) {
		t.Fatalf("photo key: %v", up)
	}
	for _, sv := range e.w.Store.Rows("public.site_surveys") {
		if sv.Str("id") == jobID && !containsString(sv.Strings("photo_keys"), up["storage_key"].(string)) {
			t.Fatalf("photo key not recorded on the survey: %v", sv["photo_keys"])
		}
	}
	// explicit survey_id of another tenant/site is not found
	buf.Reset()
	mw = multipart.NewWriter(&buf)
	_ = mw.WriteField("site_id", e.w.SiteA1)
	_ = mw.WriteField("survey_id", "00000000-0000-4000-8000-0000000000ee")
	fw, _ = mw.CreateFormFile("photo", "dvr.jpg")
	_, _ = fw.Write(append(memory.TinyJPEG, make([]byte, 600)...))
	_ = mw.Close()
	if rec := doRaw(e, "POST", "/api/v1/site-surveys/photos", tech, mw.FormDataContentType(), buf.Bytes()); rec.Code != 404 {
		t.Fatalf("foreign survey: %d", rec.Code)
	}
	buf.Reset()
	mw = multipart.NewWriter(&buf)
	_ = mw.WriteField("site_id", e.w.SiteA1)
	fw, _ = mw.CreateFormFile("photo", "x.exe")
	_, _ = fw.Write([]byte("MZ not an image at all ......"))
	_ = mw.Close()
	if rec := doRaw(e, "POST", "/api/v1/site-surveys/photos", tech, mw.FormDataContentType(), buf.Bytes()); rec.Code != 422 {
		t.Fatalf("non-image upload: %d", rec.Code)
	}
	st := conforms(t, e.do(t, "POST", "/api/v1/technician/speed-test", tech, `{"payload":"`+strings.Repeat("a", 2000)+`"}`), 200, httpapi.RespSpeedTest)
	if st["received_bytes"].(float64) < 2000 {
		t.Fatalf("speed test: %v", st)
	}
	dl := e.do(t, "GET", "/api/v1/technician/speed-test?bytes=4096", tech, "")
	if dl.Code != 200 || dl.Body.Len() != 4096 {
		t.Fatalf("download: %d %d", dl.Code, dl.Body.Len())
	}
	if rec := e.do(t, "GET", "/api/v1/technician/speed-test?bytes=999999999", tech, ""); rec.Code != 422 {
		t.Fatalf("oversized download: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/technician/speed-test", viewer, `{"payload":"x"}`); rec.Code != 403 {
		t.Fatalf("viewer cannot run speed tests: %d", rec.Code)
	}
}

func doRaw(e *env, method, path, tok, ct string, body []byte) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	r.RemoteAddr = "198.51.100.7:4567"
	r.Header.Set("Content-Type", ct)
	r.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, r)
	return rec
}

// R7/mobile: assistant proxy (JSON and multipart voice), parts signed for clients.
func TestR7_AssistantProxyTextAndVoice(t *testing.T) {
	e := v11Env(t)
	tok := token(t, e.w.ViewerA)
	a := conforms(t, e.do(t, "POST", "/api/v1/assistant/query", tok, `{"text":"how many alerts today?","locale":"en"}`), 200, httpapi.RespAssistant)
	parts := a["parts"].([]any)
	if a["answer"] != "2 alerts today" || !strings.HasPrefix(parts[1].(map[string]any)["url"].(string), "https://") {
		t.Fatalf("assistant: %v", a)
	}
	fa := e.w.App.Assistant.(*fakeAssistant)
	if fa.reqs[0].TenantID != e.w.TenantA || fa.reqs[0].UserID != e.w.ViewerA || fa.reqs[0].Locale != "en" {
		t.Fatalf("forwarded: %+v", fa.reqs[0])
	}
	voice := func(dur string, audio []byte) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		_ = mw.WriteField("locale", "ta")
		_ = mw.WriteField("audio_duration_s", dur)
		_ = mw.WriteField("audio_mime", "audio/mp4")
		fw, _ := mw.CreateFormFile("audio", "q.m4a")
		_, _ = fw.Write(audio)
		_ = mw.Close()
		return doRaw(e, "POST", "/api/v1/assistant/query", tok, mw.FormDataContentType(), buf.Bytes())
	}
	conforms(t, voice("12", bytes.Repeat([]byte{1}, 4000)), 200, httpapi.RespAssistant)
	last := fa.reqs[len(fa.reqs)-1]
	if !strings.HasPrefix(last.AudioStorageKey, e.w.TenantA+"/assistant/") || last.AudioDurationS != 12 || last.AudioMime != "audio/mp4" {
		t.Fatalf("voice forward: %+v", last)
	}
	if rec := voice("300", []byte{1, 2, 3}); rec.Code != 422 {
		t.Fatalf("voice > 2 min: %d", rec.Code)
	}
	if rec := voice("10", bytes.Repeat([]byte{1}, app.MaxVoiceNoteBytes+10)); rec.Code != 413 {
		t.Fatalf("voice > 5 MB: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/assistant/query", token(t, e.w.TechA), `{"text":"hi"}`); rec.Code != 403 {
		t.Fatalf("technician lacks assistant:use: %d", rec.Code)
	}
}

// R7: recorder test/discover (typed, mobile DvrTestResult), DLQ replay.
func TestR7_RecorderProbeAndDLQReplay(t *testing.T) {
	e := v11Env(t)
	tech := token(t, e.w.TechA)
	r := conforms(t, e.do(t, "POST", "/api/v1/recorders/test", tech, `{"site_id":"`+e.w.SiteA1+`","vendor":"hikvision","host":"10.8.0.2","rtsp_port":554,"channel":1,"credentials":{"username":"admin","password":"right"}}`), 200, httpapi.RespRecorderTest)
	if r["ok"] != true || r["substream_ok"] != true {
		t.Fatalf("probe ok: %v", r)
	}
	r = conforms(t, e.do(t, "POST", "/api/v1/recorders/test", tech, `{"site_id":"`+e.w.SiteA1+`","host":"10.8.0.2","credentials":{"username":"admin","password":"wrong"}}`), 200, httpapi.RespRecorderTest)
	if r["ok"] != false || r["error_code"] != "auth_failed" {
		t.Fatalf("auth failure: %v", r)
	}
	r = conforms(t, e.do(t, "POST", "/api/v1/recorders/test", tech, `{"recorder_id":"`+e.w.RecorderA1+`","host":"10.8.0.99"}`), 200, httpapi.RespRecorderTest)
	if r["error_code"] != "unreachable" {
		t.Fatalf("unreachable: %v", r)
	}
	if rec := e.do(t, "POST", "/api/v1/recorders/test", tech, `{"site_id":"`+e.w.SiteA1+`","host":"127.0.0.1"}`); rec.Code != 422 {
		t.Fatalf("loopback must be refused (SSRF): %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/recorders/test", tech, `{"site_id":"`+e.w.SiteB1+`","host":"10.9.0.2"}`); rec.Code != 404 {
		t.Fatalf("foreign site: %d", rec.Code)
	}
	d := conforms(t, e.do(t, "POST", "/api/v1/recorders/discover", tech, `{"site_id":"`+e.w.SiteA1+`","hosts":["10.8.0.2","10.8.0.99"]}`), 200, httpapi.RespRecorderDiscover)
	if len(d["found"].([]any)) != 1 {
		t.Fatalf("discover: %v", d)
	}
	if rec := e.do(t, "POST", "/api/v1/recorders/discover", tech, `{"site_id":"`+e.w.SiteA1+`","cidr":"8.8.8.0/24"}`); rec.Code != 422 {
		t.Fatalf("public cidr: %d", rec.Code)
	}
	rep := conforms(t, e.do(t, "POST", "/api/v1/admin/dlq/replay", staffToken(t, e.w.SuperAdmin), `{"origin_prefix":"wm.event.detected.>","limit":10,"dry_run":true}`), 200, httpapi.RespDLQReplay)
	if rep["replayed"].(float64) != 2 || e.w.App.DLQ.(*fakeDLQ).prefix != "wm.event.detected.>" {
		t.Fatalf("replay: %v", rep)
	}
	if rec := e.do(t, "POST", "/api/v1/admin/dlq/replay", token(t, e.w.OwnerA), `{"origin_prefix":"wm.event.>"}`); rec.Code != 403 {
		t.Fatalf("dlq replay is platform-only: %d", rec.Code)
	}
}

func containsString(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}
