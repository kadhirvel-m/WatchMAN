// Package ports declares the notifier's outbound interfaces.
package ports

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/watchman/notifier/internal/contracts"
)

// Job kinds.
const (
	KindAlert  = "alert"
	KindDigest = "digest"
	KindChat   = "chat"
)

// DigestItem is one alert held for a digest (N04).
type DigestItem struct {
	AlertID  string    `json:"alert_id"`
	Title    string    `json:"title"`
	Site     string    `json:"site"`
	Severity string    `json:"severity"`
	At       time.Time `json:"at"`
}

// Job is a durable unit of delivery work (a send, an escalation timer, a
// retry or a digest). Jobs live in the JobStore so timers survive restarts.
type Job struct {
	ID         string                  `json:"id"`
	Kind       string                  `json:"kind"`
	TenantID   string                  `json:"tenant_id"`
	AlertID    string                  `json:"alert_id,omitempty"`
	UserID     string                  `json:"user_id,omitempty"`
	Phone      string                  `json:"phone,omitempty"`
	Channel    string                  `json:"channel"`
	Locale     string                  `json:"locale"`
	Level      int                     `json:"level"`
	Attempt    int                     `json:"attempt"`
	DueAt      time.Time               `json:"due_at"`
	Fallback   []string                `json:"fallback,omitempty"`
	Alert      *contracts.AlertRaise   `json:"alert,omitempty"`
	Chat       *contracts.ChatOutbound `json:"chat,omitempty"`
	Digest     []DigestItem            `json:"digest,omitempty"`
	LastError  string                  `json:"last_error,omitempty"`
	IsFallback bool                    `json:"is_fallback,omitempty"`
	// IncidentID groups alerts of one site/time window into one WhatsApp
	// thread (BL-06); Clip is the clip to deliver for KindClip (BL-03).
	IncidentID string   `json:"incident_id,omitempty"`
	Clip       *ClipRef `json:"clip,omitempty"`
}

// ClipRef points at a stored clip (wm.cmd.clip.ready).
type ClipRef struct {
	Bucket    string  `json:"bucket"`
	Key       string  `json:"key"`
	DurationS float64 `json:"duration_s,omitempty"`
	SHA256    string  `json:"sha256,omitempty"`
}

// JobStore persists jobs (JetStream KV in production).
type JobStore interface {
	Put(ctx context.Context, j Job) error
	Get(ctx context.Context, id string) (Job, bool, error)
	Delete(ctx context.Context, id string) error
	List(ctx context.Context) ([]Job, error)
	// Claim takes an exclusive lease on a job so only one replica processes it.
	Claim(ctx context.Context, id, owner string, ttl time.Duration) (bool, error)
}

// StateStore keeps small durable facts: dedupe, acks, 24 h session windows,
// digests and user→phone mapping.
type StateStore interface {
	FirstSeen(ctx context.Context, key string, ttl time.Duration) (bool, error)
	MarkAcked(ctx context.Context, alertID, action string) error
	Acked(ctx context.Context, alertID string) (bool, error)
	TouchSession(ctx context.Context, phone string, at time.Time) error
	LastInbound(ctx context.Context, phone string) (time.Time, bool, error)
	RememberPhone(ctx context.Context, userID, phone string) error
	PhoneOf(ctx context.Context, userID string) (string, bool, error)
	AddDigest(ctx context.Context, userID string, item DigestItem) (int, error)
	TakeDigest(ctx context.Context, userID string) ([]DigestItem, error)
}

// QuietWindow is a weekly window in local time (ISO weekday 1=Mon).
type QuietWindow struct {
	Days  []int  `json:"days"`
	Start string `json:"start"`
	End   string `json:"end"`
}

// NotifyPolicy is the effective notification policy for a recipient (N04).
type NotifyPolicy struct {
	Timezone         string
	QuietHours       []QuietWindow
	PassthroughSev   string // severities >= this are delivered during quiet hours
	DigestEnabled    bool
	DigestTimeLocal  string // HH:MM
	MaxAlertsPerHour int
	OptedOut         bool
	PhoneInvalid     bool
	PushTargets      []PushTarget
	// MinPushSeverity is notification_policies.min_push_severity: push is
	// skipped (status suppressed) for alerts below it. "" = info (all).
	MinPushSeverity string
}

// PushTarget is one active row of public.push_subscriptions.
type PushTarget struct {
	ID       string            `json:"id"`
	Platform string            `json:"platform"` // expo | fcm | apns | webpush
	Token    string            `json:"token"`
	Keys     map[string]string `json:"keys,omitempty"`
}

// PushRevoker marks push subscriptions revoked when a provider reports the
// token unregistered (optional Directory capability).
type PushRevoker interface {
	RevokePush(ctx context.Context, subscriptionID, reason string) error
}

// Directory resolves policies and opt-outs (Postgres, cached).
type Directory interface {
	Policy(ctx context.Context, tenantID, siteID, userID string) (NotifyPolicy, error)
}

// Button is a quick-reply button.
type Button struct {
	ID    string
	Title string
}

// TemplateMessage is a WhatsApp template send.
type TemplateMessage struct {
	To            string
	Name          string
	Language      string
	HeaderType    string // image | video | "" (none)
	HeaderMediaID string
	BodyParams    []string
	Buttons       []Button // quick-reply payloads in order
}

// WhatsApp is the Cloud API port.
type WhatsApp interface {
	SendTemplate(ctx context.Context, m TemplateMessage) (string, error)
	SendText(ctx context.Context, to, text string) (string, error)
	SendButtons(ctx context.Context, to, headerImageID, body, footer string, buttons []Button) (string, error)
	SendMedia(ctx context.Context, to, kind, mediaID, caption string) (string, error)
	UploadMedia(ctx context.Context, data []byte, mime string) (string, error)
}

// SMS sends text messages (DLT-registered templates in India).
type SMS interface {
	Send(ctx context.Context, to, text string) (string, error)
}

// Voice places an automated call reading a message.
type Voice interface {
	Call(ctx context.Context, to, message, locale string) (string, error)
}

// Push sends mobile push notifications (Expo / FCM / APNs / Web Push).
type Push interface {
	Send(ctx context.Context, token, title, body string, data map[string]string) (string, error)
}

// TargetPush is implemented by providers that need the whole subscription
// row (Web Push needs the p256dh/auth keys); the engine prefers it.
type TargetPush interface {
	SendTarget(ctx context.Context, t PushTarget, title, body string, data map[string]string) (string, error)
}

// Media downloads alert snapshots/clips (signed URLs) and signs storage keys.
type Media interface {
	Fetch(ctx context.Context, url string, maxBytes int64) ([]byte, string, error)
	SignedURL(ctx context.Context, bucket, key string, ttl time.Duration) (string, error)
}

// Publisher publishes JSON on NATS JetStream.
type Publisher interface {
	Publish(ctx context.Context, subject, msgID string, payload any) error
}

// ProviderError classifies provider failures for retry/fallback (N01).
type ProviderError struct {
	Provider   string
	Code       string
	Message    string
	Permanent  bool // never retry on this channel (e.g. template rejected, invalid number)
	OptedOut   bool // recipient blocked/opted out (N05)
	Invalid    bool // number invalid / not on WhatsApp
	RetryAfter time.Duration
}

func (e *ProviderError) Error() string {
	return fmt.Sprintf("%s error %s: %s", e.Provider, e.Code, e.Message)
}

// AsProviderError extracts a ProviderError.
func AsProviderError(err error) (*ProviderError, bool) {
	var pe *ProviderError
	ok := errors.As(err, &pe)
	return pe, ok
}

// ---------------------------------------------------------------------------
// Backlog additions (contracts/additions/notifier.md). Optional capabilities
// are separate interfaces so existing adapters and fakes keep compiling; the
// engine type-asserts and degrades gracefully when one is missing.

// Job kinds added for the backlog features.
const (
	KindIncidentUpdate = "incident_update" // BL-06 threaded update for grouped alerts
	KindClip           = "clip"            // BL-03 clip delivery after wm.cmd.clip.ready
	KindDeterrence     = "deterrence"      // BL-13 automatic talk-down / siren after verification
)

// ListRow is one row of an interactive list message.
type ListRow struct {
	ID          string
	Title       string // <= 24 chars
	Description string // <= 72 chars
}

// InteractiveMessage is a session (24 h window) interactive message: reply
// buttons (<= 3) or a list (<= 10 rows), optionally with a media/text header
// and a reply-to context (WhatsApp "context.message_id").
type InteractiveMessage struct {
	To            string
	HeaderType    string // image | video | text | "" (none)
	HeaderMediaID string
	HeaderText    string
	Body          string
	Footer        string
	Buttons       []Button
	ListButton    string // list opener label (list messages only)
	ListRows      []ListRow
	ReplyTo       string // WhatsApp message id to thread under ("" = none)
}

// WhatsAppRich adds interactive lists, media headers and reply context.
type WhatsAppRich interface {
	SendInteractive(ctx context.Context, m InteractiveMessage) (string, error)
	SendTextReply(ctx context.Context, to, text, replyTo string) (string, error)
	SendMediaReply(ctx context.Context, to, kind, mediaID, caption, replyTo string) (string, error)
	SendTemplateReply(ctx context.Context, m TemplateMessage, replyTo string) (string, error)
}

// JSONState stores small JSON documents with optimistic concurrency (incident
// grouping, alert metadata for clips/feedback). Revision 0 means "absent".
type JSONState interface {
	GetJSON(ctx context.Context, key string, v any) (rev uint64, ok bool, err error)
	// PutJSON writes v when the stored revision equals rev (0 = create only).
	// It returns ErrConflict when another writer won.
	PutJSON(ctx context.Context, key string, v any, rev uint64) (uint64, error)
}

// ErrConflict is returned by JSONState.PutJSON on a lost compare-and-set.
var ErrConflict = errors.New("state: revision conflict")

// Transcoder makes a clip WhatsApp-compatible (H.264/AAC mp4 under maxBytes).
type Transcoder interface {
	Transcode(ctx context.Context, data []byte, mime string, maxBytes int64) ([]byte, string, error)
}

// DeterrenceRequest asks the gateway to play a talk-down clip / pulse a DVR
// alarm output or IP speaker for an alert (BL-13).
type DeterrenceRequest struct {
	ActionID   string
	TenantID   string
	SiteID     string
	CameraID   string
	AlertID    string
	OutputIDs  []string
	MessageKey string
	Trigger    string // auto_verified | one_tap
	Reason     string
}

// Commands calls gateway control actions (POST /internal/v1/actions).
type Commands interface {
	TriggerDeterrence(ctx context.Context, r DeterrenceRequest) (status string, err error)
}
