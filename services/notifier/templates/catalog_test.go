package templates

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

func TestCatalog(t *testing.T) {
	c := MustLoad()
	for id, r := range c.Rules {
		if r.Title.En == "" || r.Title.Ta == "" || r.Body.En == "" || r.Body.Ta == "" {
			t.Errorf("%s missing text", id)
		}
	}
	for _, b := range []string{"ack", "real_incident", "false_alarm"} {
		if len([]rune(c.Buttons[b].Ta)) > 20 || len([]rune(c.Buttons[b].En)) > 20 {
			t.Errorf("button %s exceeds WhatsApp's 20 characters", b)
		}
	}
	if Fill("{{site}} {{x}}", map[string]string{"site": "T. Nagar"}) != "T. Nagar -" {
		t.Fatal("fill")
	}
	gw := filepath.Join("..", "..", "gateway", "internal", "alerttext", "catalog.json")
	if b, err := os.ReadFile(gw); err == nil && !bytes.Equal(b, raw) {
		t.Error("gateway copy differs (run make sync-catalog in services/gateway)")
	}
	files, _ := filepath.Glob(filepath.Join("..", "..", "..", "supabase", "migrations", "*.sql"))
	re := regexp.MustCompile(`'((?:jewellery|logistics|platform)\.[a-z_]+\.[a-z0-9_]+)'`)
	for _, f := range files {
		b, _ := os.ReadFile(f)
		if !bytes.Contains(b, []byte("rule_definitions")) {
			continue
		}
		for _, m := range re.FindAllSubmatch(b, -1) {
			if _, ok := c.Rules[string(m[1])]; !ok {
				t.Errorf("rule %s has no template", m[1])
			}
		}
	}
}
