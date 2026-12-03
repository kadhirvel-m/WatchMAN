package templates

import (
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestV2CatalogValid(t *testing.T) {
	v, err := LoadV2()
	if err != nil {
		t.Fatal(err)
	}
	ph := regexp.MustCompile(`\{\{(\d+)\}\}`)
	for k, tpl := range v.Templates {
		if !strings.HasPrefix(tpl.Name, "wm_") || tpl.Category != "UTILITY" {
			t.Errorf("%s: name/category %q %q", k, tpl.Name, tpl.Category)
		}
		for _, body := range []string{tpl.Body.En, tpl.Body.Ta} {
			if n := len(ph.FindAllString(body, -1)); n != len(tpl.BodyParams) {
				t.Errorf("%s: %d placeholders for %d params", k, n, len(tpl.BodyParams))
			}
			if utf8.RuneCountInString(body) > 1024 {
				t.Errorf("%s: body too long", k)
			}
		}
		if len(tpl.Buttons) > 10 {
			t.Errorf("%s: WhatsApp allows at most 10 quick replies", k)
		}
	}
	for k, b := range v.Buttons {
		if utf8.RuneCountInString(b.En) > 20 || utf8.RuneCountInString(b.Ta) > 20 {
			t.Errorf("button %s exceeds 20 chars", k)
		}
	}
	for k, r := range v.Rows {
		if utf8.RuneCountInString(r.En) > 24 || utf8.RuneCountInString(r.Ta) > 24 {
			t.Errorf("row %s exceeds 24 chars: %q / %q", k, r.En, r.Ta)
		}
	}
}

func TestV2TemplateButtonsHaveText(t *testing.T) {
	v := MustLoadV2()
	for k, tpl := range v.Templates {
		for _, b := range tpl.Buttons {
			if txt, ok := v.Buttons[b]; !ok || txt.En == "" || txt.Ta == "" {
				t.Errorf("%s: quick reply %q has no en/ta text", k, b)
			}
		}
	}
}
