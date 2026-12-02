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

// Verification is event.detected.verification.
type Verification struct {
	Status   string  `json:"status"`
	Provider string  `json:"provider,omitempty"`
	Model    string  `json:"model,omitempty"`
	Score    float64 `json:"score,omitempty"`
	Reason   string  `json:"reason,omitempty"`
}

// EventDetected is wm.event.detected.<tenant>.
type EventDetected struct {
	SchemaVersion int              `json:"schema_version"`
	EventID       string           `json:"event_id"`
	TenantID      string           `json:"tenant_id"`
	SiteID        string           `json:"site_id"`
	CameraID      string           `json:"camera_id"`
	RuleID        string           `json:"rule_id"`
	Pack          string           `json:"pack"`
	Severity      string           `json:"severity"`
	StartedAt     time.Time        `json:"started_at"`
	EndedAt       *time.Time       `json:"ended_at"`
	DetectedAt    time.Time        `json:"detected_at"`
	Confidence    float64          `json:"confidence"`
	Verification  *Verification    `json:"verification,omitempty"`
	ZoneIDs       []string         `json:"zone_ids,omitempty"`
	Objects       []map[string]any `json:"objects,omitempty"`
	Attributes    map[string]any   `json:"attributes,omitempty"`
	SnapshotKey   *string          `json:"snapshot_key,omitempty"`
	ClipRequestID *string          `json:"clip_request_id,omitempty"`
	TraceID       string           `json:"trace_id,omitempty"`
}

// HealthCamera is wm.health.camera.<tenant>.
type HealthCamera struct {
	SchemaVersion       int        `json:"schema_version"`
	TenantID            string     `json:"tenant_id"`
	SiteID              string     `json:"site_id"`
	CameraID            string     `json:"camera_id"`
	Status              string     `json:"status"`
	Reason              *string    `json:"reason,omitempty"`
	FPSIn               float64    `json:"fps_in"`
	BitrateKbps         float64    `json:"bitrate_kbps"`
	LastFrameAt         *time.Time `json:"last_frame_at,omitempty"`
	ConsecutiveFailures int        `json:"consecutive_failures"`
	At                  time.Time  `json:"at"`
	PtsDriftMs          *int64     `json:"pts_drift_ms,omitempty"`
	DegradeLevel        *int       `json:"degrade_level,omitempty"`
	RecorderID          *string    `json:"recorder_id,omitempty"`
}

// AlertDelivery is wm.alert.delivery.<tenant>.
type AlertDelivery struct {
	SchemaVersion     int       `json:"schema_version"`
	TenantID          string    `json:"tenant_id"`
	AlertID           string    `json:"alert_id"`
	RecipientUserID   string    `json:"recipient_user_id"`
	Channel           string    `json:"channel"`
	ProviderMessageID *string   `json:"provider_message_id,omitempty"`
	Status            string    `json:"status"`
	Error             *string   `json:"error,omitempty"`
	EscalationLevel   int       `json:"escalation_level,omitempty"`
	Attempt           int       `json:"attempt,omitempty"`
	At                time.Time `json:"at"`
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
	TraceID       string    `json:"trace_id,omitempty"`
}

// ClipReady is wm.cmd.clip.ready.<tenant>.
type ClipReady struct {
	SchemaVersion int        `json:"schema_version"`
	RequestID     string     `json:"request_id"`
	TenantID      string     `json:"tenant_id"`
	SiteID        string     `json:"site_id,omitempty"`
	CameraID      string     `json:"camera_id"`
	EventID       *string    `json:"event_id,omitempty"`
	Status        string     `json:"status"`
	StorageBucket string     `json:"storage_bucket,omitempty"`
	StorageKey    *string    `json:"storage_key,omitempty"`
	StartedAt     *time.Time `json:"started_at,omitempty"`
	EndedAt       *time.Time `json:"ended_at,omitempty"`
	DurationS     float64    `json:"duration_s,omitempty"`
	SizeBytes     int64      `json:"size_bytes,omitempty"`
	SHA256        *string    `json:"sha256,omitempty"`
	Error         *string    `json:"error,omitempty"`
	QualityServed string     `json:"quality_served,omitempty"`
	CoverageRatio *float64   `json:"coverage_ratio,omitempty"`
	RequestedFrom *time.Time `json:"requested_from,omitempty"`
	RequestedTo   *time.Time `json:"requested_to,omitempty"`
	CreatedAt     *time.Time `json:"created_at,omitempty"`
}

// ChatInbound is wm.chat.inbound.<tenant>.
type ChatInbound struct {
	SchemaVersion      int       `json:"schema_version"`
	MessageID          string    `json:"message_id"`
	TenantID           string    `json:"tenant_id"`
	UserID             *string   `json:"user_id"`
	PhoneE164          string    `json:"phone_e164"`
	WAMessageID        string    `json:"wa_message_id"`
	Type               string    `json:"type"`
	Text               *string   `json:"text,omitempty"`
	AudioMediaID       *string   `json:"audio_media_id,omitempty"`
	ImageMediaID       *string   `json:"image_media_id,omitempty"`
	AudioDurationS     *float64  `json:"audio_duration_s,omitempty"`
	AudioMime          *string   `json:"audio_mime,omitempty"`
	InteractiveID      *string   `json:"interactive_id,omitempty"`
	ButtonPayload      *string   `json:"button_payload,omitempty"`
	LocaleHint         *string   `json:"locale_hint,omitempty"`
	ContextWAMessageID *string   `json:"context_wa_message_id,omitempty"`
	ReceivedAt         time.Time `json:"received_at"`
	TraceID            string    `json:"trace_id,omitempty"`
}
