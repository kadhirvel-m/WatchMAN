// Package ports declares the outbound interfaces the application layer needs.
// Adapters (postgres, memory, nats, http clients) implement them.
package ports

import (
	"context"
	"errors"
	"io"
	"time"
)

// ColType is a logical column type used for scanning and parameter casts.
type ColType string

// Column types.
const (
	TUUID    ColType = "uuid"
	TText    ColType = "text"
	TInt     ColType = "int"
	TBigInt  ColType = "bigint"
	TFloat   ColType = "float"
	TBool    ColType = "bool"
	TTime    ColType = "timestamptz"
	TDate    ColType = "date"
	TClock   ColType = "time"
	TJSON    ColType = "jsonb"
	TUUIDArr ColType = "uuid[]"
	TTextArr ColType = "text[]"
	TEnum    ColType = "enum"   // PG enum: Col.PGType names it
	TEnumArr ColType = "enum[]" // PG enum array
	TInet    ColType = "inet"
	TBytes   ColType = "bytea"
)

// Col is a column of a table.
type Col struct {
	Name   string
	Type   ColType
	PGType string // fully-qualified enum type for TEnum/TEnumArr, e.g. public.severity
	// Default mirrors the column default (applied by the memory store only;
	// Postgres applies its own). "now()" means the current time.
	Default any
}

// Table describes a physical table. Identifiers come only from code (never
// from user input), which is what makes the generic SQL builder injection-safe.
type Table struct {
	Name       string // e.g. public.sites
	Cols       []Col
	PK         string // usually "id"
	TenantCol  string // "" = not tenant-scoped (global catalog)
	SiteCol    string // optional site column for site-restricted principals
	SoftDelete bool   // has deleted_at
	AutoID     bool   // gateway generates id when absent
	AppendOnly bool   // no update/delete permitted (audit logs)
	colIndex   map[string]Col
}

// Col returns the column definition.
func (t *Table) Col(name string) (Col, bool) {
	if t.colIndex == nil {
		m := make(map[string]Col, len(t.Cols))
		for _, c := range t.Cols {
			m[c.Name] = c
		}
		t.colIndex = m
	}
	c, ok := t.colIndex[name]
	return c, ok
}

// Has reports whether the table has the column.
func (t *Table) Has(name string) bool { _, ok := t.Col(name); return ok }

// Op is a filter operator.
type Op string

// Filter operators.
const (
	OpEq       Op = "eq"
	OpNeq      Op = "neq"
	OpIn       Op = "in"
	OpGt       Op = "gt"
	OpGte      Op = "gte"
	OpLt       Op = "lt"
	OpLte      Op = "lte"
	OpIsNull   Op = "isnull"
	OpNotNull  Op = "notnull"
	OpContains Op = "contains" // array column contains value
	OpILike    Op = "ilike"    // case-insensitive substring
)

// Filter is one predicate (AND-combined).
type Filter struct {
	Col string
	Op  Op
	Val any
}

// Order is a sort key.
type Order struct {
	Col  string
	Desc bool
}

// Query selects rows. TenantIDs is mandatory for tenant-scoped tables unless
// AllTenants is set (platform staff) — adapters MUST refuse otherwise.
type Query struct {
	TenantIDs      []string
	AllTenants     bool
	SiteIDs        []string // nil = no site restriction; non-nil restricts SiteCol (NULL site rows allowed only when SiteNullOK)
	SiteNullOK     bool
	Filters        []Filter
	OrderBy        []Order
	Limit          int
	After          []any // keyset cursor values matching OrderBy
	IncludeDeleted bool
	ForUpdate      bool
}

// Row is a generic record keyed by column name. Values are normalised to:
// string (uuid/text/enum/date/time/inet), int64, float64, bool, time.Time,
// []string, map[string]any / []any (jsonb), nil.
type Row map[string]any

// InsertOpts controls conflict handling.
type InsertOpts struct {
	OnConflict []string // conflict target columns
	DoNothing  bool     // ON CONFLICT DO NOTHING (idempotent insert, A06)
	Update     []string // ON CONFLICT DO UPDATE SET these columns
}

// Errors returned by stores.
var (
	ErrNotFound        = errors.New("not found")
	ErrConflict        = errors.New("conflict")
	ErrTenantScope     = errors.New("query without tenant scope on tenant table")
	ErrConstraint      = errors.New("constraint violation")
	ErrUnavailable     = errors.New("store unavailable")
	ErrVersionMismatch = errors.New("version mismatch")
)

// ConstraintError carries the DB constraint name for mapping to 409/422.
type ConstraintError struct {
	Constraint string
	Detail     string
	Kind       error // ErrConflict (unique) or ErrConstraint (check/fk)
}

func (e *ConstraintError) Error() string { return e.Kind.Error() + ": " + e.Constraint }

// Unwrap exposes the kind for errors.Is.
func (e *ConstraintError) Unwrap() error { return e.Kind }

// Store is the generic persistence port.
type Store interface {
	Find(ctx context.Context, t *Table, q Query) ([]Row, error)
	Count(ctx context.Context, t *Table, q Query) (int64, error)
	Insert(ctx context.Context, t *Table, r Row, o InsertOpts) (Row, bool, error)
	Update(ctx context.Context, t *Table, q Query, set Row) ([]Row, error)
	Delete(ctx context.Context, t *Table, q Query, soft bool) (int64, error)
	// Tx runs fn in a transaction; nested calls reuse the outer transaction.
	Tx(ctx context.Context, fn func(ctx context.Context) error) error
	// Lock takes a transaction-scoped advisory lock on key (serialises policy
	// decisions for one dedupe key across gateway replicas).
	Lock(ctx context.Context, key string) error
	Ping(ctx context.Context) error
}

// SecretStore stores secrets (DVR credentials) outside regular columns.
type SecretStore interface {
	PutSecret(ctx context.Context, id, name, secret string) (string, error)
	DeleteSecret(ctx context.Context, id string) error
}

// Actor is set on the context for DB-side attribution (auth.uid() in triggers).
type Actor struct {
	UserID   string
	TenantID string
}

type actorKey struct{}

// WithActor annotates ctx with the acting user.
func WithActor(ctx context.Context, a Actor) context.Context {
	return context.WithValue(ctx, actorKey{}, a)
}

// ActorFrom returns the actor if set.
func ActorFrom(ctx context.Context) (Actor, bool) {
	a, ok := ctx.Value(actorKey{}).(Actor)
	return a, ok
}

// Publisher publishes JSON payloads on NATS JetStream with a dedupe id.
type Publisher interface {
	Publish(ctx context.Context, subject, msgID string, payload any) error
}

// ObjectSigner creates expiring signed URLs for Supabase Storage objects.
type ObjectSigner interface {
	SignedURL(ctx context.Context, bucket, key string, ttl time.Duration) (string, error)
}

// Row helpers ---------------------------------------------------------------

// Str returns a string value or "".
func (r Row) Str(k string) string {
	if v, ok := r[k].(string); ok {
		return v
	}
	return ""
}

// Int returns an int64 value or 0.
func (r Row) Int(k string) int64 {
	switch v := r[k].(type) {
	case int64:
		return v
	case int:
		return int64(v)
	case int32:
		return int64(v)
	case float64:
		return int64(v)
	}
	return 0
}

// Float returns a float64 value or 0.
func (r Row) Float(k string) float64 {
	switch v := r[k].(type) {
	case float64:
		return v
	case int64:
		return float64(v)
	case int:
		return float64(v)
	}
	return 0
}

// Bool returns a bool value.
func (r Row) Bool(k string) bool { b, _ := r[k].(bool); return b }

// Time returns a time pointer (nil when null).
func (r Row) Time(k string) *time.Time {
	if v, ok := r[k].(time.Time); ok {
		return &v
	}
	return nil
}

// Strings returns a []string value.
func (r Row) Strings(k string) []string {
	switch v := r[k].(type) {
	case []string:
		return v
	case []any:
		out := make([]string, 0, len(v))
		for _, x := range v {
			if s, ok := x.(string); ok {
				out = append(out, s)
			}
		}
		return out
	}
	return nil
}

// Map returns a jsonb object value.
func (r Row) Map(k string) map[string]any {
	if v, ok := r[k].(map[string]any); ok {
		return v
	}
	return nil
}

// Clone shallow-copies the row.
func (r Row) Clone() Row {
	out := make(Row, len(r))
	for k, v := range r {
		out[k] = v
	}
	return out
}

// IdentityProvider invites users into Supabase Auth (admin API).
type IdentityProvider interface {
	// InviteUser creates (or finds) an auth user by email or phone and returns its id.
	InviteUser(ctx context.Context, email, phone, fullName, redirectTo string) (string, error)
}

// SecretReader reads a stored secret (integration webhook secrets).
type SecretReader interface {
	GetSecret(ctx context.Context, id string) (string, error)
}

// RPC calls a database function returning JSON (wm.execute_erasure ...).
type RPC interface {
	CallJSON(ctx context.Context, fn string, args ...any) (any, error)
}

// BusHealth reports message-bus health for the admin overview.
type BusHealth interface {
	BusStatus(ctx context.Context) map[string]any
}

// ObjectDeleter removes storage objects (retention / erasure purge queue).
type ObjectDeleter interface {
	DeleteObjects(ctx context.Context, bucket string, keys []string) error
}

// AssistantClient proxies POST /v1/assistant/query to ai-brain (R7).
type AssistantClient interface {
	AssistantQuery(ctx context.Context, req AssistantRequest) (AssistantResponse, error)
}

// AssistantRequest is the ai-brain query body (contracts §3).
type AssistantRequest struct {
	TenantID       string `json:"tenant_id"`
	UserID         string `json:"user_id"`
	Text           string `json:"text,omitempty"`
	Locale         string `json:"locale"`
	ConversationID string `json:"conversation_id,omitempty"`
	SiteID         string `json:"site_id,omitempty"`
	// Voice questions (R4/mobile): audio in the assistant bucket.
	AudioStorageKey string  `json:"audio_storage_key,omitempty"`
	AudioMime       string  `json:"audio_mime,omitempty"`
	AudioDurationS  float64 `json:"audio_duration_s,omitempty"`
}

// AssistantResponse is the ai-brain answer.
type AssistantResponse struct {
	Answer         string           `json:"answer"`
	Parts          []map[string]any `json:"parts"`
	ConversationID string           `json:"conversation_id,omitempty"`
}

// MediaFetcher downloads WhatsApp media by id via the Graph API (R4).
type MediaFetcher interface {
	FetchMedia(ctx context.Context, mediaID string) (body io.ReadCloser, mime string, size int64, err error)
}

// ProbeResult is one recorder reachability probe (R7 /recorders/test|discover).
type ProbeResult struct {
	Host       string `json:"host"`
	Port       int    `json:"port"`
	Reachable  bool   `json:"reachable"`
	LatencyMS  int64  `json:"latency_ms"`
	RTSPStatus int    `json:"rtsp_status,omitempty"`
	Server     string `json:"server,omitempty"`
	AuthScheme string `json:"auth_scheme,omitempty"`
	AuthOK     *bool  `json:"auth_ok,omitempty"`
	VendorHint string `json:"vendor_hint,omitempty"`
	Codec      string `json:"codec,omitempty"`
	Error      string `json:"error,omitempty"`
}

// RecorderProber probes DVR/NVR endpoints (TCP + RTSP OPTIONS/DESCRIBE).
type RecorderProber interface {
	Probe(ctx context.Context, host string, port int, path, username, password string) ProbeResult
}

// DLQReplayResult summarises a dead-letter replay.
type DLQReplayResult struct {
	Scanned    int      `json:"scanned"`
	Replayed   int      `json:"replayed"`
	Skipped    int      `json:"skipped"`
	DryRun     bool     `json:"dry_run"`
	Subjects   []string `json:"subjects"`
	LastSeq    uint64   `json:"last_seq"`
	Errors     []string `json:"errors"`
	FromSeq    uint64   `json:"from_seq"`
	OriginLike string   `json:"origin_prefix,omitempty"`
}

// DLQReplayer re-publishes dead-lettered messages to their origin subject.
type DLQReplayer interface {
	ReplayDLQ(ctx context.Context, originPrefix string, fromSeq uint64, limit int, dryRun bool) (DLQReplayResult, error)
}

// ObjectUploader writes objects into Supabase Storage (service role).
type ObjectUploader interface {
	Upload(ctx context.Context, bucket, key, contentType string, data []byte) error
}

// SnapshotSource fetches a live JPEG from the owning stream-gateway shard.
type SnapshotSource interface {
	// tenantID is sent as X-WM-Tenant-Id: stream-gateway answers 404 for a
	// camera of another tenant (defence in depth on top of the gateway's RBAC).
	Snapshot(ctx context.Context, tenantID, cameraID, quality string) (data []byte, capturedAt time.Time, err error)
}

// ErrObjectExists is returned by ObjectUploader.Upload when the key already
// exists (uploads never overwrite). Generated documents are stored under
// content-addressed keys, so callers may treat it as success.
var ErrObjectExists = errors.New("object already exists")

// CameraController operates camera streams on the owning stream-gateway shard.
type CameraController interface {
	// Reconnect asks the shard to drop and re-open the camera's RTSP session.
	// tenantID is sent as X-WM-Tenant-Id (stream-gateway answers 404 for a
	// camera of another tenant).
	Reconnect(ctx context.Context, tenantID, cameraID string) (ReconnectResult, error)
}

// ReconnectResult is the stream-gateway answer to a reconnect request.
type ReconnectResult struct {
	CameraID string `json:"camera_id"`
	Status   string `json:"status"`
	Shard    int    `json:"shard"`
}

// AIProviderTester proxies ai-brain POST /v1/providers/test.
type AIProviderTester interface {
	TestProvider(ctx context.Context, provider, capability, model string) (map[string]any, error)
}

// MetricSample is one instant-vector element of a PromQL query.
type MetricSample struct {
	Labels map[string]string
	Value  float64
}

// MetricsQuerier runs instant PromQL queries (Prometheus HTTP API).
type MetricsQuerier interface {
	Query(ctx context.Context, promql string) ([]MetricSample, error)
}

// ObjectDownloader reads objects from Supabase Storage (service role).
type ObjectDownloader interface {
	Download(ctx context.Context, bucket, key string, maxBytes int64) ([]byte, error)
}

// MediaGateway is the stream-gateway media/control API (contract v1.2 §4.7):
// live sessions, recordings, playback, site arm state, bandwidth budget,
// recorder health and fleet status. Every call carries the internal bearer
// and X-WM-Tenant-Id (stream-gateway answers 404 for another tenant's camera).
// Bodies and answers are the stream-gateway JSON documents.
type MediaGateway interface {
	CreateLiveSession(ctx context.Context, tenantID, cameraID string, body map[string]any) (map[string]any, error)
	CloseLiveSession(ctx context.Context, tenantID, cameraID, sessionID string) error
	Recordings(ctx context.Context, tenantID, cameraID string, from, to time.Time) (map[string]any, error)
	CreatePlayback(ctx context.Context, tenantID, cameraID string, body map[string]any) (map[string]any, error)
	// SetArmState / SetBandwidthBudget fan out to every shard (site cameras may span shards).
	SetArmState(ctx context.Context, tenantID, siteID string, body map[string]any) (int, error)
	SetBandwidthBudget(ctx context.Context, tenantID, siteID string, body map[string]any) (int, error)
	RecorderHealth(ctx context.Context, tenantID, recorderID string) (map[string]any, error)
	// EscrowHint asks the owning shard for a keyframe trail / clip (BL-01).
	EscrowHint(ctx context.Context, tenantID, cameraID string, body map[string]any) (map[string]any, error)
	Fleet(ctx context.Context) ([]map[string]any, error)
	// MediaUpstream is the base URL of the shard owning cameraID (media proxy).
	MediaUpstream(cameraID string) string
	InternalToken() string
}

// ErrUpstreamNotFound is returned when stream-gateway answers 404.
var ErrUpstreamNotFound = errors.New("upstream: not found")

// AIFeatures are the ai-brain feature endpoints (contracts/additions/ai-brain.md):
// prompt-rule compile (BL-11), evidence narrative / FIR draft, hybrid search.
// status is the upstream HTTP status (422 = rejected with a reason in body).
type AIFeatures interface {
	CompileRule(ctx context.Context, body map[string]any) (status int, out map[string]any, err error)
	EvidenceNarrative(ctx context.Context, body map[string]any) (status int, out map[string]any, err error)
	Search(ctx context.Context, body map[string]any) (status int, out map[string]any, err error)
}

// PaymentLinker creates hosted payment links (Razorpay Payment Links).
type PaymentLinker interface {
	CreatePaymentLink(ctx context.Context, invoiceID, tenantID string, amountPaise int64, description string, expiresAt time.Time) (linkID, url string, err error)
}

// ShipmentProofMessage is a WhatsApp shipment-proof share (template
// shipment_proof: contact, reference, site, link, expiry).
type ShipmentProofMessage struct {
	TenantID, ShareID, Phone, ContactName, Locale, Reference, SiteName, URL string
	ExpiresAt                                                               time.Time
}

// ShareSender sends shipment proofs over WhatsApp (the notifier's
// POST /internal/v1/shares/whatsapp). Returns the provider message id.
type ShareSender interface {
	SendShipmentProof(ctx context.Context, m ShipmentProofMessage) (messageID string, err error)
}

// DLQSample is one redacted dead-lettered message.
type DLQSample struct {
	Seq        uint64
	ReceivedAt time.Time
	Attempts   int64
	Error      string
	TenantID   string
	Preview    string
}

// DLQSubject groups dead letters by origin subject pattern (tenant token wildcarded).
type DLQSubject struct {
	Subject, Origin    string
	Count              int64
	OldestAt, NewestAt *time.Time
	LastError          string
	Samples            []DLQSample
}

// DLQInspector summarises the WM_DLQ stream for the super-admin console.
type DLQInspector interface {
	InspectDLQ(ctx context.Context, samplesPerSubject int) ([]DLQSubject, int64, error)
}
