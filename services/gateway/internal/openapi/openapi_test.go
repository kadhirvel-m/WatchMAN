package openapi

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func TestSpecIsUpToDateAndValid(t *testing.T) {
	out, err := YAML()
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(out, &doc); err != nil {
		t.Fatal(err)
	}
	if doc["openapi"] != "3.1.0" {
		t.Fatal("openapi version")
	}
	paths := doc["paths"].(map[string]any)
	ops := map[string]bool{}
	for p, v := range paths {
		for method, op := range v.(map[string]any) {
			id := op.(map[string]any)["operationId"].(string)
			if ops[id] {
				t.Errorf("duplicate operationId %s", id)
			}
			ops[id] = true
			if !strings.HasPrefix(p, "/") {
				t.Errorf("bad path %s %s", method, p)
			}
		}
	}
	for _, must := range []string{"/api/v1/alerts/{id}/ack", "/api/v1/cameras", "/api/v1/emergency", "/webhooks/whatsapp", "/api/v1/evidence-packs", "/api/v1/data-requests/{id}/execute", "/api/v1/rule-configs/{id}"} {
		if paths[must] == nil {
			t.Errorf("missing path %s", must)
		}
	}
	file := filepath.Join("..", "..", "..", "..", "contracts", "openapi.yaml")
	if cur, err := os.ReadFile(file); err == nil && !bytes.Equal(cur, out) {
		t.Error("contracts/openapi.yaml is stale: run `make openapi`")
	}
}

// R7: every JSON success response is fully typed (no bare object / empty schema).
func TestR7_ResponsesFullyTyped(t *testing.T) {
	doc := Build()
	schemas := doc["components"].(m)["schemas"].(m)
	var bare func(path string, s any)
	bare = func(path string, s any) {
		sm, ok := s.(m)
		if !ok {
			return
		}
		if ref, ok := sm["$ref"].(string); ok {
			name := strings.TrimPrefix(ref, "#/components/schemas/")
			if schemas[name] == nil {
				t.Errorf("%s: dangling ref %s", path, ref)
			}
			return
		}
		if len(sm) == 0 {
			t.Errorf("%s: empty schema", path)
			return
		}
		if sm["type"] == "object" {
			_, hasProps := sm["properties"]
			ap, hasAP := sm["additionalProperties"]
			if !hasProps && (!hasAP || ap == true) {
				t.Errorf("%s: bare object", path)
			}
		}
		for _, k := range []string{"properties"} {
			if ps, ok := sm[k].(m); ok {
				for pk, pv := range ps {
					bare(path+"."+pk, pv)
				}
			}
		}
		if it, ok := sm["items"]; ok {
			bare(path+"[]", it)
		}
		if ap, ok := sm["additionalProperties"].(m); ok {
			bare(path+"{}", ap)
		}
		if one, ok := sm["oneOf"].([]any); ok {
			for i, o := range one {
				bare(fmt.Sprintf("%s|%d", path, i), o)
			}
		}
	}
	n := 0
	for p, v := range doc["paths"].(m) {
		for method, op := range v.(m) {
			for code, r := range op.(m)["responses"].(m) {
				if !strings.HasPrefix(code, "2") {
					continue
				}
				content, ok := r.(m)["content"].(m)
				if !ok {
					continue
				}
				js, ok := content["application/json"].(m)
				if !ok {
					continue
				}
				n++
				bare(method+" "+p+" "+code, js["schema"])
			}
		}
	}
	if _, ok := schemas["Object"]; ok {
		t.Error("generic Object schema must not exist")
	}
	if n < 100 {
		t.Fatalf("only %d typed responses checked", n)
	}
	for _, must := range []string{"/api/v1/dashboard", "/api/v1/admin/overview", "/api/v1/recorders/test", "/api/v1/recorders/discover", "/api/v1/assistant/query",
		"/api/v1/notification-settings", "/api/v1/reports/jewellery", "/api/v1/reports/logistics", "/api/v1/reports/claims", "/api/v1/admin/dlq/replay",
		"/api/v1/admin/impersonations", "/api/v1/push/subscriptions", "/internal/v1/whatsapp/media/{media_id}", "/api/v1/cameras/{id}/snapshot",
		"/api/v1/sites/{id}/health", "/api/v1/technician/jobs", "/api/v1/technician/jobs/{id}", "/api/v1/technician/jobs/{id}/connector",
		"/api/v1/site-surveys/photos", "/api/v1/technician/speed-test", "/connectors/enroll"} {
		if doc["paths"].(m)[must] == nil {
			t.Errorf("missing path %s", must)
		}
	}
}
