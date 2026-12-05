package httpapi_test

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/watchman/gateway/internal/adapters/httpapi"
	"github.com/watchman/gateway/internal/testkit"
)

var jwtSecret = []byte("super-secret-jwt-key-for-tests-0123456789")

type env struct {
	w   *testkit.World
	srv *httpapi.Server
	h   http.Handler
}

func newEnv(t *testing.T, mut ...func(*httpapi.Options)) *env {
	w := testkit.New(t)
	_, lan, _ := net.ParseCIDR("192.0.2.0/24")
	opt := httpapi.Options{CORSOrigins: []string{"https://app.watchman.in"}, TrustedProxies: []*net.IPNet{lan}, ClientIPHeader: "CF-Connecting-IP",
		MaxBodyBytes: 4096, WhatsAppVerifyToken: "verify-me", WhatsAppAppSecret: []byte("wa-app-secret"), RazorpaySecret: []byte("rzp-secret"),
		RateIPPerSec: 1000, RateIPBurst: 1000, RatePrincipalPerSec: 1000, RatePrincipalBurst: 1000, RequireMFAPlatform: true}
	for _, m := range mut {
		m(&opt)
	}
	v := &httpapi.JWTVerifier{Secret: jwtSecret, Audience: "authenticated", MaxTTL: time.Hour, Now: func() time.Time { return testkit.Now }}
	s := httpapi.New(w.App, w.Reg, v, opt, slog.New(slog.NewTextHandler(io.Discard, nil)))
	return &env{w: w, srv: s, h: s.Handler()}
}

func token(t *testing.T, sub string, mut ...func(jwt.MapClaims)) string {
	c := jwt.MapClaims{"sub": sub, "role": "authenticated", "aud": "authenticated", "iat": testkit.Now.Unix(), "exp": testkit.Now.Add(time.Hour).Unix(),
		"aal": "aal1", "session_id": "sess-" + sub}
	for _, m := range mut {
		m(c)
	}
	s, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(jwtSecret)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func (e *env) do(t *testing.T, method, path, tok string, body string, hdr ...string) *httptest.ResponseRecorder {
	t.Helper()
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	r := httptest.NewRequest(method, path, rd)
	r.RemoteAddr = "198.51.100.7:4567"
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	if tok != "" {
		r.Header.Set("Authorization", "Bearer "+tok)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		r.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, r)
	return rec
}

func TestHealthAndSecurityHeaders(t *testing.T) {
	e := newEnv(t)
	rec := e.do(t, "GET", "/healthz", "", "")
	if rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	for _, h := range []string{"X-Content-Type-Options", "X-Frame-Options", "Strict-Transport-Security", "Content-Security-Policy", "Referrer-Policy", "X-Request-Id"} {
		if rec.Header().Get(h) == "" {
			t.Errorf("missing header %s", h)
		}
	}
	if rec := e.do(t, "GET", "/readyz", "", ""); rec.Code != 200 {
		t.Fatal("readyz")
	}
	if rec := e.do(t, "GET", "/metrics", "", ""); rec.Code != 200 || !strings.Contains(rec.Body.String(), "wm_test_http_requests_total") {
		t.Fatal("metrics")
	}
}

func TestCORS(t *testing.T) {
	e := newEnv(t)
	rec := e.do(t, "OPTIONS", "/api/v1/sites", "", "", "Origin", "https://app.watchman.in", "Access-Control-Request-Method", "POST")
	if rec.Code != 204 || rec.Header().Get("Access-Control-Allow-Origin") != "https://app.watchman.in" {
		t.Fatalf("preflight %d %v", rec.Code, rec.Header())
	}
	rec = e.do(t, "OPTIONS", "/api/v1/sites", "", "", "Origin", "https://evil.example", "Access-Control-Request-Method", "POST")
	if rec.Code != 403 || rec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("foreign origin must not be allowed")
	}
}

func TestProblemJSONAndAuthErrors(t *testing.T) {
	e := newEnv(t)
	rec := e.do(t, "GET", "/api/v1/sites", "", "")
	if rec.Code != 401 || rec.Header().Get("Content-Type") != "application/problem+json" {
		t.Fatalf("%d %s", rec.Code, rec.Header().Get("Content-Type"))
	}
	var p map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &p)
	if p["status"].(float64) != 401 || p["type"] == nil || p["title"] == nil {
		t.Fatalf("not RFC 9457: %v", p)
	}
	cases := map[string]string{
		"expired":      token(t, e.w.OwnerA, func(c jwt.MapClaims) { c["exp"] = testkit.Now.Add(-time.Minute).Unix() }),
		"wrong aud":    token(t, e.w.OwnerA, func(c jwt.MapClaims) { c["aud"] = "service_role" }),
		"anon role":    token(t, e.w.OwnerA, func(c jwt.MapClaims) { c["role"] = "anon" }),
		"long ttl P06": token(t, e.w.OwnerA, func(c jwt.MapClaims) { c["exp"] = testkit.Now.Add(30 * 24 * time.Hour).Unix() }),
		"unknown user": token(t, "11111111-1111-4111-8111-111111111111"),
		"garbage":      "not.a.jwt",
	}
	for name, tok := range cases {
		if rec := e.do(t, "GET", "/api/v1/sites", tok, ""); rec.Code != 401 {
			t.Errorf("%s: want 401 got %d", name, rec.Code)
		}
	}
	other, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"sub": e.w.OwnerA, "role": "authenticated", "aud": "authenticated",
		"iat": testkit.Now.Unix(), "exp": testkit.Now.Add(time.Hour).Unix()}).SignedString([]byte("another-secret-another-secret-another"))
	if rec := e.do(t, "GET", "/api/v1/sites", other, ""); rec.Code != 401 {
		t.Fatal("wrong signature must be 401")
	}
	none := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`)) + "." + base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"`+e.w.OwnerA+`"}`)) + "."
	if rec := e.do(t, "GET", "/api/v1/sites", none, ""); rec.Code != 401 {
		t.Fatal("alg=none must be rejected")
	}
}

func TestP07_BruteForceLockout(t *testing.T) {
	e := newEnv(t, func(o *httpapi.Options) { o.AuthFailLimit = 5 })
	for i := 0; i < 5; i++ {
		e.do(t, "GET", "/api/v1/sites", "bad-token", "")
	}
	rec := e.do(t, "GET", "/api/v1/sites", token(t, e.w.OwnerA), "")
	if rec.Code != 429 || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("IP must be locked out after repeated failures: %d", rec.Code)
	}
	// another IP (via trusted proxy header) is unaffected
	r := httptest.NewRequest("GET", "/api/v1/sites", nil)
	r.RemoteAddr = "192.0.2.10:1234"
	r.Header.Set("CF-Connecting-IP", "203.0.113.50")
	r.Header.Set("Authorization", "Bearer "+token(t, e.w.OwnerA))
	rr := httptest.NewRecorder()
	e.h.ServeHTTP(rr, r)
	if rr.Code != 200 {
		t.Fatalf("other client blocked: %d", rr.Code)
	}
}

func TestSpoofedForwardedHeaderIgnoredFromUntrustedPeer(t *testing.T) {
	e := newEnv(t, func(o *httpapi.Options) { o.AuthFailLimit = 3 })
	for i := 0; i < 3; i++ {
		e.do(t, "GET", "/api/v1/sites", "bad", "", "CF-Connecting-IP", "203.0.113."+string(rune('1'+i)))
	}
	if rec := e.do(t, "GET", "/api/v1/sites", token(t, e.w.OwnerA), "", "CF-Connecting-IP", "203.0.113.99"); rec.Code != 429 {
		t.Fatal("untrusted peers must not be able to rotate the client IP header")
	}
}

func TestRateLimitPerIP(t *testing.T) {
	e := newEnv(t, func(o *httpapi.Options) { o.RateIPPerSec, o.RateIPBurst = 0.001, 3 })
	tok := token(t, e.w.OwnerA)
	codes := []int{}
	for i := 0; i < 5; i++ {
		codes = append(codes, e.do(t, "GET", "/api/v1/sites", tok, "").Code)
	}
	if codes[3] != 429 || codes[4] != 429 || codes[0] != 200 {
		t.Fatalf("codes %v", codes)
	}
}

func TestMFARequiredForPlatformStaff(t *testing.T) {
	e := newEnv(t)
	if rec := e.do(t, "GET", "/api/v1/admin/health", token(t, e.w.SuperAdmin), ""); rec.Code != 403 || !strings.Contains(rec.Body.String(), "mfa_required") {
		t.Fatalf("aal1 staff must be refused: %d %s", rec.Code, rec.Body.String())
	}
	rec := e.do(t, "GET", "/api/v1/admin/health", token(t, e.w.SuperAdmin, func(c jwt.MapClaims) { c["aal"] = "aal2" }), "")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "database") {
		t.Fatalf("aal2: %d %s", rec.Code, rec.Body.String())
	}
}

func TestRevokedSession(t *testing.T) {
	e := newEnv(t)
	tok := token(t, e.w.OwnerA)
	if rec := e.do(t, "POST", "/api/v1/auth/revoke-session", tok, ""); rec.Code != 204 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "GET", "/api/v1/me", tok, ""); rec.Code != 401 {
		t.Fatalf("revoked session must be 401: %d", rec.Code)
	}
}

// TestRBACMatrixHTTP drives representative endpoints for each role.
func TestRBACMatrixHTTP(t *testing.T) {
	e := newEnv(t)
	w := e.w
	aal2 := func(c jwt.MapClaims) { c["aal"] = "aal2" }
	users := map[string]string{"owner": w.OwnerA, "admin": w.AdminA, "manager": w.ManagerA1, "viewer": w.ViewerA, "tech": w.TechA, "ownerB": w.OwnerB,
		"dealer": w.DealerAdmin, "auditor": w.Auditor, "super": w.SuperAdmin, "support": w.Support}
	type rc struct {
		method, path, body string
		want               map[string]int
	}
	camBody := `{"site_id":"` + w.SiteA1 + `","name":"Cam","rtsp_url_sub":"rtsp://10.1.1.1/s"}`
	cases := []rc{
		{"GET", "/api/v1/cameras/" + w.CamA1, "", map[string]int{"owner": 200, "viewer": 200, "manager": 200, "tech": 200, "ownerB": 404, "dealer": 200, "super": 200, "auditor": 200}},
		{"GET", "/api/v1/cameras/" + w.CamA3, "", map[string]int{"manager": 404, "tech": 404, "owner": 200}},
		{"POST", "/api/v1/cameras", camBody, map[string]int{"owner": 201, "admin": 201, "tech": 201, "viewer": 403, "auditor": 403, "ownerB": 422, "support": 403, "dealer": 201}},
		{"GET", "/api/v1/audit-logs?tenant_id=" + w.TenantA, "", map[string]int{"owner": 200, "auditor": 200, "viewer": 403, "manager": 403, "ownerB": 403}},
		{"GET", "/api/v1/clips", "", map[string]int{"owner": 200, "viewer": 200, "dealer": 403, "tech": 403}},
		{"POST", "/api/v1/emergency", `{"action":"mute","scope":"tenant","tenant_id":"` + w.TenantA + `","reason":"testing mute"}`, map[string]int{"admin": 403, "viewer": 403, "ownerB": 403, "owner": 201}},
		{"GET", "/api/v1/admin/health", "", map[string]int{"owner": 403, "super": 200, "support": 403}},
		{"POST", "/api/v1/tenants", `{"slug":"rbac-shop","name":"RBAC shop","vertical":"jewellery"}`, map[string]int{"owner": 403, "dealer": 403, "super": 201}},
		{"GET", "/api/v1/invoices", "", map[string]int{"owner": 200, "viewer": 403, "dealer": 200}},
		{"GET", "/api/v1/plans", "", map[string]int{"viewer": 200, "ownerB": 200}},
	}
	for _, c := range cases {
		for who, want := range c.want {
			rec := e.do(t, c.method, c.path, token(t, users[who], aal2), c.body)
			if rec.Code != want {
				t.Errorf("%s %s as %s: got %d want %d: %s", c.method, c.path, who, rec.Code, want, rec.Body.String())
			}
		}
	}
}

func TestIdempotencyKey(t *testing.T) {
	e := newEnv(t)
	tok := token(t, e.w.OwnerA)
	body := `{"code":"IDEM","name":"Idempotent shop"}`
	r1 := e.do(t, "POST", "/api/v1/sites", tok, body, "Idempotency-Key", "key-123456")
	r2 := e.do(t, "POST", "/api/v1/sites", tok, body, "Idempotency-Key", "key-123456")
	if r1.Code != 201 || r2.Code != 201 || r2.Header().Get("Idempotent-Replayed") != "true" {
		t.Fatalf("%d %d %v", r1.Code, r2.Code, r2.Header())
	}
	var a, b map[string]any
	_ = json.Unmarshal(r1.Body.Bytes(), &a)
	_ = json.Unmarshal(r2.Body.Bytes(), &b)
	if a["id"] != b["id"] {
		t.Fatal("replay must return the same resource")
	}
	n := 0
	for _, s := range e.w.Store.Rows("public.sites") {
		if s.Str("code") == "IDEM" {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("created %d sites", n)
	}
	if r := e.do(t, "POST", "/api/v1/sites", tok, `{"code":"IDEM2","name":"other"}`, "Idempotency-Key", "key-123456"); r.Code != 422 {
		t.Fatalf("key reuse with different body must be 422: %d", r.Code)
	}
}

func TestBodyLimitsAndValidation(t *testing.T) {
	e := newEnv(t)
	tok := token(t, e.w.OwnerA)
	big := `{"code":"BIG","name":"` + strings.Repeat("x", 5000) + `"}`
	if rec := e.do(t, "POST", "/api/v1/sites", tok, big); rec.Code != 413 {
		t.Fatalf("oversized body: %d", rec.Code)
	}
	rec := e.do(t, "POST", "/api/v1/sites", tok, `{"code":"OK","name":"Shop","evil_field":1}`)
	if rec.Code != 422 || !strings.Contains(rec.Body.String(), "errors") {
		t.Fatalf("unknown fields must be rejected: %d %s", rec.Code, rec.Body.String())
	}
	r := httptest.NewRequest("POST", "/api/v1/sites", strings.NewReader(`code=x`))
	r.Header.Set("Authorization", "Bearer "+tok)
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rr := httptest.NewRecorder()
	e.h.ServeHTTP(rr, r)
	if rr.Code != 422 {
		t.Fatalf("wrong content type: %d", rr.Code)
	}
}

func TestEndToEndAlertAck(t *testing.T) {
	e := newEnv(t)
	ev := e.w.EventJSON(e.w.TenantA, e.w.SiteA1, e.w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, nil)
	b, _ := json.Marshal(ev)
	out, err := e.w.App.IngestEvent(t.Context(), e.w.TenantA, b)
	if err != nil {
		t.Fatal(err)
	}
	tok := token(t, e.w.ManagerA1)
	rec := e.do(t, "GET", "/api/v1/alerts?status=open&severity=critical", tok, "")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), out.AlertID) {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "POST", "/api/v1/alerts/"+out.AlertID+"/ack", tok, `{"note":"checked CCTV"}`, "X-WM-Client", "mobile"); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	acks := e.w.Bus.BySubjectPrefix("wm.alert.ack.")
	if len(acks) != 1 || acks[0].Payload["via"] != "mobile" {
		t.Fatalf("%v", acks)
	}
	if rec := e.do(t, "GET", "/api/v1/events?from=2026-12-01T00:00:00Z&rule_id="+testkit.RuleIntrude, tok, ""); rec.Code != 200 || !strings.Contains(rec.Body.String(), ev["event_id"].(string)) {
		t.Fatalf("events filter: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "GET", "/api/v1/events?from=yesterday", tok, ""); rec.Code != 422 {
		t.Fatal("bad filter must be 422")
	}
}

func sign(secret []byte, body []byte) string {
	m := hmac.New(sha256.New, secret)
	m.Write(body)
	return hex.EncodeToString(m.Sum(nil))
}

func TestWhatsAppWebhook(t *testing.T) {
	e := newEnv(t)
	rec := e.do(t, "GET", "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345", "", "")
	if rec.Code != 200 || rec.Body.String() != "12345" {
		t.Fatalf("verify: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "GET", "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1", "", ""); rec.Code != 403 {
		t.Fatal("bad verify token")
	}
	if rec := e.do(t, "GET", "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=%3Cscript%3E", "", ""); rec.Code != 422 && rec.Code != 400 {
		t.Fatalf("non-alphanumeric challenge must be rejected: %d", rec.Code)
	}
	body := []byte(`{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[{"field":"messages","value":{"messaging_product":"whatsapp","metadata":{"phone_number_id":"99"},
	"messages":[{"from":"919800000010","id":"wamid.HBg1","timestamp":"1764594000","type":"text","text":{"body":"இன்று எத்தனை எச்சரிக்கைகள்?"}},
	{"from":"919800000013","id":"wamid.HBg2","timestamp":"1764594001","type":"interactive","interactive":{"type":"button_reply","button_reply":{"id":"ACK:00000000-0000-4000-8000-000000000000","title":"OK"}}}]}}]}]}`)
	if rec := e.do(t, "POST", "/webhooks/whatsapp", "", string(body), "X-Hub-Signature-256", "sha256="+sign([]byte("wrong"), body)); rec.Code != 401 {
		t.Fatalf("bad signature: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/webhooks/whatsapp", "", string(body)); rec.Code != 401 {
		t.Fatal("missing signature")
	}
	rec = e.do(t, "POST", "/webhooks/whatsapp", "", string(body), "X-Hub-Signature-256", "sha256="+sign([]byte("wa-app-secret"), body))
	// the unknown alert button is an error → 503 so Meta retries; the text is processed once
	if n := len(e.w.Bus.BySubjectPrefix("wm.chat.inbound." + e.w.TenantA)); n != 1 {
		t.Fatalf("chat inbound published %d (status %d)", n, rec.Code)
	}
	e.do(t, "POST", "/webhooks/whatsapp", "", string(body), "X-Hub-Signature-256", "sha256="+sign([]byte("wa-app-secret"), body))
	if n := len(e.w.Bus.BySubjectPrefix("wm.chat.inbound.")); n != 1 {
		t.Fatalf("retried webhook must not duplicate: %d", n)
	}
}

func TestRazorpayWebhookSignature(t *testing.T) {
	e := newEnv(t)
	body := []byte(`{"event":"payment.failed","payload":{"payment":{"entity":{"id":"pay_9","amount":1000,"currency":"INR","status":"failed","method":"upi","error_reason":"insufficient_funds","notes":{"tenant_id":"` + e.w.TenantA + `"}}}}}`)
	if rec := e.do(t, "POST", "/webhooks/razorpay", "", string(body), "X-Razorpay-Signature", "deadbeef"); rec.Code != 401 {
		t.Fatalf("bad signature: %d", rec.Code)
	}
	rec := e.do(t, "POST", "/webhooks/razorpay", "", string(body), "X-Razorpay-Signature", sign([]byte("rzp-secret"), body))
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	p := e.w.Store.Rows("public.payments")
	if len(p) != 1 || p[0].Str("status") != "failed" {
		t.Fatalf("%v", p)
	}
}

func TestClipLink(t *testing.T) {
	e := newEnv(t)
	link := e.w.App.ClipLink(e.w.TenantA, "00000000-0000-4000-8000-000000000001", "a", time.Hour)
	path := link[strings.Index(link, "/c/"):]
	if rec := e.do(t, "GET", path, "", ""); rec.Code != 404 {
		t.Fatalf("unknown clip: %d", rec.Code)
	}
	if rec := e.do(t, "GET", path+"x", "", ""); rec.Code != 404 {
		t.Fatal("tampered token")
	}
}

func TestJWKSVerification(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	jwks := func(w http.ResponseWriter, r *http.Request) {
		pad := func(b []byte) string {
			out := make([]byte, 32)
			copy(out[32-len(b):], b)
			return base64.RawURLEncoding.EncodeToString(out)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{map[string]any{"kty": "EC", "kid": "k1", "crv": "P-256", "alg": "ES256",
			"x": pad(key.X.Bytes()), "y": pad(key.Y.Bytes())}}})
	}
	ts := httptest.NewServer(http.HandlerFunc(jwks))
	defer ts.Close()
	v := &httpapi.JWTVerifier{JWKSURL: ts.URL, Audience: "authenticated", MaxTTL: time.Hour}
	tk := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"sub": "u1", "role": "authenticated", "aud": "authenticated", "iat": time.Now().Unix(), "exp": time.Now().Add(time.Hour).Unix()})
	tk.Header["kid"] = "k1"
	s, _ := tk.SignedString(key)
	if _, err := v.Verify(t.Context(), s); err != nil {
		t.Fatalf("ES256 via JWKS: %v", err)
	}
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	bad, _ := tk.SignedString(other)
	if _, err := v.Verify(t.Context(), bad); err == nil {
		t.Fatal("wrong key must fail")
	}
	tk.Header["kid"] = "unknown"
	s2, _ := tk.SignedString(key)
	if _, err := v.Verify(t.Context(), s2); err == nil {
		t.Fatal("unknown kid must fail")
	}
	// HS256 must be refused when no secret is configured (no alg confusion)
	hs, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"sub": "u1", "role": "authenticated", "aud": "authenticated", "iat": time.Now().Unix(), "exp": time.Now().Add(time.Hour).Unix()}).SignedString([]byte("x"))
	if _, err := v.Verify(t.Context(), hs); err == nil {
		t.Fatal("HS256 without secret must fail")
	}
	_ = bytes.MinRead
}

func TestNotFoundRoute(t *testing.T) {
	e := newEnv(t)
	if rec := e.do(t, "GET", "/nope", "", ""); rec.Code != 404 || rec.Header().Get("Content-Type") != "application/problem+json" {
		t.Fatal(rec.Code)
	}
}
