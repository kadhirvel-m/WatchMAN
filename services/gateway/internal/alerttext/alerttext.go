// Package alerttext renders bilingual (en/ta) alert titles and bodies from the
// shared template catalog (services/notifier/templates/catalog.json).
package alerttext

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"
)

//go:embed catalog.json
var catalogJSON []byte

// I18n holds English and Tamil text.
type I18n struct {
	En string `json:"en"`
	Ta string `json:"ta"`
}

// RuleText is one catalog entry.
type RuleText struct {
	DefaultSeverity string `json:"default_severity"`
	EmitsAlert      bool   `json:"emits_alert"`
	Title           I18n   `json:"title"`
	Body            I18n   `json:"body"`
}

// Catalog is the parsed template catalog.
type Catalog struct {
	Version  int                 `json:"version"`
	Fallback RuleText            `json:"fallback"`
	Buttons  map[string]I18n     `json:"buttons"`
	Rules    map[string]RuleText `json:"rules"`
}

// Load parses the embedded catalog.
func Load() (*Catalog, error) {
	var c Catalog
	if err := json.Unmarshal(catalogJSON, &c); err != nil {
		return nil, fmt.Errorf("alerttext: %w", err)
	}
	return &c, nil
}

// MustLoad panics on an invalid embedded catalog (covered by tests).
func MustLoad() *Catalog {
	c, err := Load()
	if err != nil {
		panic(err)
	}
	return c
}

var placeholder = regexp.MustCompile(`\{\{\s*([a-z0-9_]+)\s*\}\}`)

// IST is the display time zone (P14).
var IST = func() *time.Location {
	l, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		return time.FixedZone("IST", 5*3600+1800)
	}
	return l
}()

// FormatTime renders a UTC instant for messages in Asia/Kolkata.
func FormatTime(t time.Time) string { return t.In(IST).Format("02 Jan 15:04") }

// Fill replaces {{name}} placeholders; unknown placeholders become "-".
func Fill(tpl string, vars map[string]string) string {
	return placeholder.ReplaceAllStringFunc(tpl, func(m string) string {
		k := placeholder.FindStringSubmatch(m)[1]
		if v, ok := vars[k]; ok && v != "" {
			return v
		}
		return "-"
	})
}

// Render returns the title and body for a rule in both locales. ruleName is
// the rule_definitions.name used when the catalog has no entry.
func (c *Catalog) Render(ruleID string, ruleName *I18n, vars map[string]string) (title, body I18n) {
	rt, ok := c.Rules[ruleID]
	if !ok {
		rt = c.Fallback
		if ruleName != nil && ruleName.En != "" {
			rt.Title = *ruleName
			if rt.Title.Ta == "" {
				rt.Title.Ta = ruleName.En
			}
		}
	}
	vEn := cloneVars(vars)
	vTa := cloneVars(vars)
	if ruleName != nil {
		vEn["rule"], vTa["rule"] = ruleName.En, orElse(ruleName.Ta, ruleName.En)
	} else {
		vEn["rule"], vTa["rule"] = ruleID, ruleID
	}
	title = I18n{En: Fill(rt.Title.En, vEn), Ta: Fill(rt.Title.Ta, vTa)}
	body = I18n{En: Fill(rt.Body.En, vEn), Ta: Fill(rt.Body.Ta, vTa)}
	return title, body
}

func cloneVars(v map[string]string) map[string]string {
	out := make(map[string]string, len(v)+1)
	for k, x := range v {
		out[k] = sanitize(x)
	}
	return out
}

// sanitize strips control characters and WhatsApp formatting markers from
// user-controlled values (site/camera names) so they cannot break templates.
func sanitize(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	if len(s) > 200 {
		s = s[:200]
	}
	return strings.TrimSpace(s)
}

func orElse(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// VarsFromAttributes converts event attributes into template variables
// (duration_s → duration_min/duration_h, plate, count ...).
func VarsFromAttributes(attrs map[string]any) map[string]string {
	out := map[string]string{}
	for k, v := range attrs {
		switch x := v.(type) {
		case string:
			out[k] = x
		case float64:
			if x == float64(int64(x)) {
				out[k] = fmt.Sprintf("%d", int64(x))
			} else {
				out[k] = fmt.Sprintf("%.1f", x)
			}
		case bool:
			out[k] = fmt.Sprint(x)
		}
	}
	if d, ok := attrs["duration_s"].(float64); ok {
		out["duration_min"] = fmt.Sprintf("%d", int64(d/60+0.5))
		out["duration_h"] = fmt.Sprintf("%.1f", d/3600)
	}
	return out
}
