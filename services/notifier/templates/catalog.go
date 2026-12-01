// Package templates holds the bilingual (English/Tamil) alert text catalog
// and WhatsApp template names. catalog.json is the single source shared with
// the gateway (services/gateway/internal/alerttext/catalog.json is a copy).
package templates

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

//go:embed catalog.json
var raw []byte

// I18n is {en, ta}.
type I18n struct {
	En string `json:"en"`
	Ta string `json:"ta"`
}

// Get returns the locale text with English fallback.
func (t I18n) Get(locale string) string {
	if locale == "ta" && t.Ta != "" {
		return t.Ta
	}
	return t.En
}

// WATemplate describes an approved WhatsApp template.
type WATemplate struct {
	Name       string   `json:"name"`
	Category   string   `json:"category"`
	Header     string   `json:"header"`
	BodyParams []string `json:"body_params"`
	Buttons    []string `json:"buttons"`
}

// Rule is one alert text entry.
type Rule struct {
	DefaultSeverity string `json:"default_severity"`
	EmitsAlert      bool   `json:"emits_alert"`
	Title           I18n   `json:"title"`
	Body            I18n   `json:"body"`
}

// Catalog is the parsed catalog.
type Catalog struct {
	Version  int                   `json:"version"`
	Fallback Rule                  `json:"fallback"`
	Buttons  map[string]I18n       `json:"buttons"`
	WhatsApp map[string]WATemplate `json:"whatsapp_templates"`
	Rules    map[string]Rule       `json:"rules"`
}

// Load parses the embedded catalog.
func Load() (*Catalog, error) {
	var c Catalog
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, fmt.Errorf("templates: %w", err)
	}
	for _, k := range []string{"alert", "alert_text", "notice", "digest"} {
		if c.WhatsApp[k].Name == "" {
			return nil, fmt.Errorf("templates: whatsapp template %q missing", k)
		}
	}
	return &c, nil
}

// MustLoad panics on invalid embedded data (covered by tests).
func MustLoad() *Catalog {
	c, err := Load()
	if err != nil {
		panic(err)
	}
	return c
}

var ph = regexp.MustCompile(`\{\{\s*([a-z0-9_]+)\s*\}\}`)

// Fill replaces {{placeholders}}; unknown ones become "-".
func Fill(tpl string, vars map[string]string) string {
	return ph.ReplaceAllStringFunc(tpl, func(m string) string {
		if v := vars[ph.FindStringSubmatch(m)[1]]; v != "" {
			return strings.TrimSpace(v)
		}
		return "-"
	})
}
