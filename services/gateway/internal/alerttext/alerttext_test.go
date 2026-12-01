package alerttext

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestCatalogCoversRuleCatalogAndMatchesNotifier(t *testing.T) {
	c := MustLoad()
	for id, r := range c.Rules {
		if r.Title.En == "" || r.Title.Ta == "" || r.Body.En == "" || r.Body.Ta == "" {
			t.Errorf("%s: missing en/ta text", id)
		}
	}
	mig, _ := filepath.Glob(filepath.Join("..", "..", "..", "..", "supabase", "migrations", "*.sql"))
	re := regexp.MustCompile(`'((?:jewellery|logistics|platform)\.[a-z_]+\.[a-z0-9_]+)'`)
	found := 0
	for _, f := range mig {
		b, _ := os.ReadFile(f)
		if !bytes.Contains(b, []byte("rule_definitions")) {
			continue
		}
		for _, m := range re.FindAllSubmatch(b, -1) {
			found++
			if _, ok := c.Rules[string(m[1])]; !ok {
				t.Errorf("rule %s from the rule catalog has no en/ta template", m[1])
			}
		}
	}
	if found == 0 {
		t.Log("supabase migrations not available; skipped catalog coverage")
	}
	notifier := filepath.Join("..", "..", "..", "notifier", "templates", "catalog.json")
	if want, err := os.ReadFile(notifier); err == nil {
		got, _ := os.ReadFile("catalog.json")
		if !bytes.Equal(want, got) {
			t.Error("catalog.json differs from services/notifier/templates/catalog.json (run make sync-catalog)")
		}
	}
}

func TestRender(t *testing.T) {
	c := MustLoad()
	title, body := c.Render("jewellery.counter.tray_out_too_long", nil, map[string]string{"site": "T. Nagar", "camera": "Counter 1\n*bold*", "duration_min": "7"})
	if title.En != "Tray out too long" || !strings.Contains(body.En, "7 min") || strings.Contains(body.En, "\n") {
		t.Fatalf("%q %q", title, body)
	}
	if !strings.Contains(body.Ta, "7 நிமிடங்களாக") {
		t.Fatalf("%q", body.Ta)
	}
	_, b := c.Render("jewellery.unknown.rule", &I18n{En: "Mystery", Ta: "மர்மம்"}, map[string]string{"site": "S"})
	if !strings.Contains(b.En, "Mystery") || !strings.Contains(b.Ta, "மர்மம்") {
		t.Fatalf("fallback %q", b)
	}
	if FormatTime(time.Date(2026, 12, 1, 13, 0, 0, 0, time.UTC)) != "01 Dec 18:30" {
		t.Fatal("IST formatting (P14)")
	}
	v := VarsFromAttributes(map[string]any{"duration_s": 312.0, "plate": "TN01AB1234", "count": 3.0})
	if v["duration_min"] != "5" || v["plate"] != "TN01AB1234" || v["count"] != "3" {
		t.Fatalf("%v", v)
	}
}
