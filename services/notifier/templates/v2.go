package templates

import (
	_ "embed"
	"encoding/json"
	"fmt"
)

//go:embed whatsapp_v2.json
var rawV2 []byte

// V2Template is a backlog WhatsApp template (with the exact en/ta body text
// submitted to Meta, see contracts/additions/notifier.md §5).
type V2Template struct {
	Name       string   `json:"name"`
	Category   string   `json:"category"`
	Header     string   `json:"header"`
	BodyParams []string `json:"body_params"`
	Buttons    []string `json:"buttons"`
	Body       I18n     `json:"body"`
	Footer     I18n     `json:"footer"`
}

// V2 is the parsed whatsapp_v2.json.
type V2 struct {
	Version   int                   `json:"version"`
	Buttons   map[string]I18n       `json:"buttons"`
	Rows      map[string]I18n       `json:"rows"`
	Templates map[string]V2Template `json:"templates"`
}

// LoadV2 parses the embedded backlog template catalog.
func LoadV2() (*V2, error) {
	var v V2
	if err := json.Unmarshal(rawV2, &v); err != nil {
		return nil, fmt.Errorf("templates v2: %w", err)
	}
	for k, t := range v.Templates {
		if t.Name == "" || t.Category == "" || t.Body.En == "" || t.Body.Ta == "" {
			return nil, fmt.Errorf("templates v2: %q needs name, category and en/ta body", k)
		}
	}
	for _, k := range []string{"alert_v2", "alert_text_v2", "clip", "clip_link", "incident_update", "report", "duty_check", "duty_missed", "closing_checklist", "confirmation"} {
		if _, ok := v.Templates[k]; !ok {
			return nil, fmt.Errorf("templates v2: %q missing", k)
		}
	}
	return &v, nil
}

// MustLoadV2 panics on invalid embedded data (covered by tests).
func MustLoadV2() *V2 {
	v, err := LoadV2()
	if err != nil {
		panic(err)
	}
	return v
}
