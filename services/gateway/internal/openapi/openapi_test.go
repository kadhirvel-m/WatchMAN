package openapi

import (
	"bytes"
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
