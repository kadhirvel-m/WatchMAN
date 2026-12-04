package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

// GET/PUT /sites/{id}/arm-state over HTTP: typed body, ETag, If-Match → 412.
func TestArmStateHTTP(t *testing.T) {
	e := v11Env(t)
	w := e.w
	owner, viewer, ownerB := mfa(t, w.OwnerA), mfa(t, w.ViewerA), mfa(t, w.OwnerB)
	path := "/api/v1/sites/" + w.SiteA1 + "/arm-state"
	rec := e.do(t, "GET", path, owner, "")
	if rec.Code != http.StatusOK || rec.Header().Get("ETag") != `"1"` {
		t.Fatalf("get: %d %s %v", rec.Code, rec.Body.String(), rec.Header())
	}
	runCases(t, e, []routeCase{
		{"GET", path, ownerB, nil, "", 404},
		{"PUT", path, viewer, nil, `{"action":"arm"}`, 403},
		{"PUT", path, owner, nil, `{"action":"nuke"}`, 422},
		{"PUT", path, owner, []string{"If-Match", `"999"`}, `{"action":"arm"}`, 412},
	})
	rec = e.do(t, "PUT", path, owner, `{"action":"arm","reason":"night","source":"mobile"}`, "If-Match", `"1"`)
	if rec.Code != http.StatusOK {
		t.Fatalf("put: %d %s", rec.Code, rec.Body.String())
	}
	var v map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &v)
	if v["state"] != "armed" || v["source"] != "mobile" || rec.Header().Get("ETag") == `"1"` {
		t.Fatalf("armed: %v %v", v, rec.Header())
	}
}

// GET /internal/v1/stream-state needs the internal token.
func TestInternalStreamState(t *testing.T) {
	e := v11Env(t)
	if rec := e.do(t, "GET", "/internal/v1/stream-state", "", ""); rec.Code != http.StatusForbidden && rec.Code != http.StatusUnauthorized {
		t.Fatalf("no token: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/internal/v1/stream-state", "wrong-token-0123456789-abcdefghijklmnop", ""); rec.Code != http.StatusForbidden && rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token: %d", rec.Code)
	}
	rec := e.do(t, "GET", "/internal/v1/stream-state", internalTok, "")
	var v map[string]any
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &v) != nil || v["arm_states"] == nil {
		t.Fatalf("stream state: %d %s", rec.Code, rec.Body.String())
	}
}
