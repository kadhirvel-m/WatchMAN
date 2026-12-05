// Package contracts holds the NATS payload types and validates inbound
// messages against the JSON Schemas in contracts/schemas (embedded copy kept
// identical by `make sync-contracts`; TestEmbeddedSchemasMatchRepo checks it).
package contracts

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

//go:embed schemas/*.json
var schemaFS embed.FS

var (
	once     sync.Once
	compiled map[string]*jsonschema.Schema
	initErr  error
)

func load() {
	compiled = map[string]*jsonschema.Schema{}
	c := jsonschema.NewCompiler()
	c.AssertFormat()
	entries, err := schemaFS.ReadDir("schemas")
	if err != nil {
		initErr = err
		return
	}
	var names []string
	for _, e := range entries {
		b, err := schemaFS.ReadFile("schemas/" + e.Name())
		if err != nil {
			initErr = err
			return
		}
		doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(b))
		if err != nil {
			initErr = fmt.Errorf("%s: %w", e.Name(), err)
			return
		}
		id := "https://schemas.watchman.in/v1/" + e.Name()
		if err := c.AddResource(id, doc); err != nil {
			initErr = err
			return
		}
		names = append(names, e.Name())
	}
	for _, n := range names {
		s, err := c.Compile("https://schemas.watchman.in/v1/" + n)
		if err != nil {
			initErr = fmt.Errorf("%s: %w", n, err)
			return
		}
		compiled[strings.TrimSuffix(n, ".json")] = s
	}
}

// Names lists the embedded schema names (e.g. "event.detected").
func Names() []string {
	once.Do(load)
	out := make([]string, 0, len(compiled))
	for k := range compiled {
		out = append(out, k)
	}
	return out
}

// Validate checks raw JSON against the named schema.
func Validate(name string, raw []byte) error {
	once.Do(load)
	if initErr != nil {
		return initErr
	}
	s, ok := compiled[name]
	if !ok {
		return fmt.Errorf("unknown schema %q", name)
	}
	v, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("invalid json: %w", err)
	}
	if err := s.Validate(v); err != nil {
		msg := err.Error()
		if len(msg) > 500 {
			msg = msg[:500]
		}
		return fmt.Errorf("%s: schema violation: %s", name, msg)
	}
	return nil
}

// ValidateValue marshals v and validates it (used by tests and before publish).
func ValidateValue(name string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return Validate(name, b)
}

// I18n is {en, ta}.
type I18n struct {
	En string `json:"en"`
	Ta string `json:"ta"`
}

// Get returns the text for a locale (Tamil falls back to English).
func (t I18n) Get(locale string) string {
	if locale == "ta" && t.Ta != "" {
		return t.Ta
	}
	return t.En
}

// Recipient is alert.raise.recipients[].
type Recipient struct {
	UserID          string `json:"user_id"`
	PhoneE164       string `json:"phone_e164,omitempty"`
	Channel         string `json:"channel"`
	Locale          string `json:"locale"`
	EscalationLevel int    `json:"escalation_level"`
	// Support is true for the WatchMAN support desk (v1.2.1).
	Support bool `json:"support,omitempty"`
}

// Level is one escalation level of the inline policy snapshot.
type Level struct {
	Level    int      `json:"level"`
	AfterS   int      `json:"after_s"`
	Channels []string `json:"channels,omitempty"`
}

// Flags are alert.raise.flags.
type Flags struct {
	Unverified     bool `json:"unverified"`
	StormSummary   bool `json:"storm_summary"`
	CollapsedCount int  `json:"collapsed_count"`
	Lockdown       bool `json:"lockdown"`
	Panic          bool `json:"panic"`
	ForceEscalate  bool `json:"force_escalate"`
	ShadowMode     bool `json:"shadow_mode"`
	Resolved       bool `json:"resolved"`
	// Drill marks an emergency drill (v1.2.1, BL-10).
	Drill bool `json:"drill"`
}

// AlertRaise is wm.alert.raise.<tenant>.
type AlertRaise struct {
	SchemaVersion      int         `json:"schema_version"`
	AlertID            string      `json:"alert_id"`
	EventID            *string     `json:"event_id"`
	TenantID           string      `json:"tenant_id"`
	SiteID             string      `json:"site_id"`
	CameraID           *string     `json:"camera_id"`
	RuleID             string      `json:"rule_id"`
	Severity           string      `json:"severity"`
	Title              I18n        `json:"title"`
	Body               I18n        `json:"body"`
	SiteName           string      `json:"site_name,omitempty"`
	CameraName         string      `json:"camera_name,omitempty"`
	SnapshotURL        *string     `json:"snapshot_url,omitempty"`
	ClipURL            *string     `json:"clip_url,omitempty"`
	Recipients         []Recipient `json:"recipients"`
	EscalationPolicyID *string     `json:"escalation_policy_id,omitempty"`
	EscalationPolicy   struct {
		Levels []Level `json:"levels"`
	} `json:"escalation_policy"`
	Flags     Flags     `json:"flags"`
	DedupeKey string    `json:"dedupe_key"`
	CreatedAt time.Time `json:"created_at"`
	TraceID   string    `json:"trace_id,omitempty"`
	// Deterrence (optional addition, BL-13): automatic talk-down / siren once
	// the alert is verified (never for unverified or shadow-mode alerts).
	Deterrence *Deterrence `json:"deterrence,omitempty"`
}

// Deterrence is the optional alert.raise.deterrence object (contracts/additions/notifier.md).
type Deterrence struct {
	Auto       bool     `json:"auto"`
	OutputIDs  []string `json:"output_ids,omitempty"`
	MessageKey string   `json:"message_key,omitempty"`
	CooldownS  int      `json:"cooldown_s,omitempty"`
}

// AlertAck is wm.alert.ack.<tenant>.
type AlertAck struct {
	SchemaVersion int       `json:"schema_version"`
	TenantID      string    `json:"tenant_id"`
	AlertID       string    `json:"alert_id"`
	UserID        string    `json:"user_id"`
	Action        string    `json:"action"`
	Via           string    `json:"via"`
	At            time.Time `json:"at"`
	Note          *string   `json:"note,omitempty"`
}

// Part is one chat.outbound part.
type Part struct {
	Type       string `json:"type"`
	Text       string `json:"text,omitempty"`
	StorageKey string `json:"storage_key,omitempty"`
	Caption    string `json:"caption,omitempty"`
	// StorageBucket defaults per type: image=snapshots, video=clips, audio=assistant (R4).
	StorageBucket string `json:"storage_bucket,omitempty"`
}

// OutButton is a chat.outbound interactive reply button (addition).
type OutButton struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// ChatOutbound is wm.chat.outbound.<tenant>.
type ChatOutbound struct {
	SchemaVersion int     `json:"schema_version"`
	MessageID     string  `json:"message_id,omitempty"`
	ReplyTo       *string `json:"reply_to"`
	TenantID      string  `json:"tenant_id"`
	UserID        *string `json:"user_id,omitempty"`
	PhoneE164     string  `json:"phone_e164"`
	Parts         []Part  `json:"parts"`
	Locale        string  `json:"locale"`
	// Additions (contracts/additions/ai-brain.md §2): reply buttons, the
	// outbound kind (selects the approved template outside the 24 h window,
	// N02), the WhatsApp message to reply to and template body parameters.
	Buttons            []OutButton `json:"buttons,omitempty"`
	Kind               string      `json:"kind,omitempty"`
	ContextWAMessageID string      `json:"context_wa_message_id,omitempty"`
	TemplateParams     []string    `json:"template_params,omitempty"`
}

// ClipReady is wm.cmd.clip.ready.<tenant> (the subset the notifier needs).
type ClipReady struct {
	RequestID  string  `json:"request_id"`
	TenantID   string  `json:"tenant_id"`
	CameraID   *string `json:"camera_id,omitempty"`
	EventID    *string `json:"event_id,omitempty"`
	AlertID    *string `json:"alert_id,omitempty"`
	Status     string  `json:"status"`
	StorageKey *string `json:"storage_key,omitempty"`
	// StorageBucket defaults to "clips".
	StorageBucket string   `json:"storage_bucket,omitempty"`
	SizeBytes     *int64   `json:"size_bytes,omitempty"`
	DurationS     *float64 `json:"duration_s,omitempty"`
	SHA256        *string  `json:"sha256,omitempty"`
}

// ChatInbound is the subset of wm.chat.inbound the notifier needs (24 h window).
type ChatInbound struct {
	TenantID   string    `json:"tenant_id"`
	PhoneE164  string    `json:"phone_e164"`
	ReceivedAt time.Time `json:"received_at"`
}
